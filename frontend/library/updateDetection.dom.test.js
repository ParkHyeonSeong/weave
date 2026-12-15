// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import useServiceUpdate from '@/hooks/useServiceUpdate';
import { readTabVersion } from './updateVersion';
import { scrumSchemaVersion } from './scrumSchema.json';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const tab = { buildId: 'current', scrumSchemaVersion };
const health = (schema = scrumSchemaVersion) => ({ status: 'ok', service: 'weave-api', scrumSchemaVersion: schema });
const json = (value) => ({ ok: true, json: async () => value });
const calls = () => fetch.mock.calls.map(([url]) => url);
const pair = ['/version.json', '/api/health'];
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const fire = (...events) => act(async () => events.forEach((name) => window.dispatchEvent(new Event(name))));
let root, update, version, backend;

function Probe({ enabled, blocked }) {
  update = useServiceUpdate(enabled, blocked);
  return null;
}
const render = (enabled = true, blocked = false) => act(async () => {
  root.render(<Probe enabled={enabled} blocked={blocked} />);
});
const visibility = (visibilityState) => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibilityState });
  document.dispatchEvent(new Event('visibilitychange'));
});

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement('div'));
  version = { ...tab };
  backend = health();
  window.__NEXT_DATA__ = { buildId: tab.buildId };
  vi.stubGlobal('fetch', vi.fn(async (url) => json(url === '/version.json' ? version : backend)));
});
afterEach(() => {
  act(() => root.unmount());
  delete document.visibilityState;
  delete window.__NEXT_DATA__;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the running tab', () => {
  it('pins the page build and bundled schema even after another build is served', async () => {
    expect(readTabVersion()).toEqual(tab);
    window.__NEXT_DATA__.buildId = 'changed';
    version = { buildId: 'next', scrumSchemaVersion: scrumSchemaVersion + 1 };
    backend = health(version.scrumSchemaVersion);
    await render();
    expect(readTabVersion()).toEqual(tab);
    expect(update.result).toEqual({ status: 'ready', ...version, serverSchemaVersion: version.scrumSchemaVersion });
  });

  it('does not poll while disabled or in development', async () => {
    await render(false);
    await fire('focus', 'online');
    vi.stubEnv('NODE_ENV', 'development');
    await render();
    await advance(60000);
    expect(update.result).toBeNull();
    expect(await update.recheck()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves an unchanged tab alone even after a reconnect', async () => {
    await render();
    expect(update.result).toEqual({ status: 'same', ...tab });
    await fire('chat:reconnected');
    await fire('online');
    await fire('pageshow');
    await fire('focus');
    await advance(59999);
    expect(calls()).toEqual(Array(5).fill('/version.json'));
    await advance(1);
    expect(calls()).toHaveLength(6);
    expect(fetch.mock.calls.every(([, options]) => options.cache === 'no-store')).toBe(true);
  });

  it('compares opaque IDs, including a rollback, and gets both responses again before reload', async () => {
    version.buildId = 'z-99';
    await render();
    expect(update.result).toEqual({ status: 'ready', ...version, serverSchemaVersion: scrumSchemaVersion });
    const { recheck } = update;
    for (const buildId of ['0-older', tab.buildId]) {
      version.buildId = buildId;
      let fresh;
      await act(async () => { fresh = await recheck(); });
      expect(fresh).toEqual({ status: buildId === tab.buildId ? 'same' : 'ready', ...version, serverSchemaVersion: scrumSchemaVersion });
      expect(update.result).toEqual(fresh);
      expect(update.recheck).toBe(recheck);
    }
    expect(calls()).toEqual([...pair, ...pair, ...pair]);
  });
});

describe('replacement and recovery', () => {
  it('merges simultaneous events and stops a stale request before a final check', async () => {
    let finish;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await render();
    await fire('focus', 'online', 'pageshow', 'chat:reconnected');
    expect(calls()).toEqual(['/version.json']);
    version.buildId = 'newest';
    await act(async () => { await update.recheck(); });
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { finish(json(tab)); });
    expect(calls()).toEqual(['/version.json', ...pair]);
    expect(update.result).toMatchObject({ status: 'ready', buildId: 'newest' });
  });

  it('ignores results from a hidden tab, checks on return and cancels on disable', async () => {
    fetch.mockImplementation(() => new Promise(() => {}));
    await render();
    await visibility('hidden');
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    await advance(60000);
    await fire('chat:reconnected');
    expect(await update.recheck()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    await visibility('visible');
    expect(fetch).toHaveBeenCalledTimes(2);
    await render(false);
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await advance(60000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('times out a hanging request after 5 seconds, then waits for the regular poll', async () => {
    fetch.mockImplementationOnce((_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }));
    await render();
    await advance(4999);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
    await advance(1);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(update.result).toEqual({ status: 'waiting' });
    await advance(54999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(update.result.status).toBe('same');
  });

  it.each([
    ['502', { ok: false, status: 502 }],
    ['401', { ok: false, status: 401 }],
    ['HTML', { ok: true, json: async () => JSON.parse('<html>') }],
    ['bad JSON', { ok: true, json: async () => JSON.parse('{') }],
    ['blank ID', json({ ...tab, buildId: ' ' })],
    ['invalid schema', json({ ...tab, scrumSchemaVersion: '2' })],
  ])('ignores an invalid %s response without expiring the session', async (_, response) => {
    const expired = vi.fn();
    window.addEventListener('auth:expired', expired);
    fetch.mockResolvedValueOnce(response);
    await render();
    await advance(15000);
    window.removeEventListener('auth:expired', expired);
    expect(expired).not.toHaveBeenCalled();
    expect(update.result).toEqual({ status: 'waiting' });
    expect(fetch).toHaveBeenCalledTimes(1);
    await fire('online');
    expect(update.result.status).toBe('same');
  });

  it('waits for the backend to match the new frontend and retries at most three times', async () => {
    version = { buildId: 'newer', scrumSchemaVersion: scrumSchemaVersion + 1 };
    await render();
    expect(update.result).toEqual({ status: 'waiting', ...version, serverSchemaVersion: scrumSchemaVersion });
    await advance(4999);
    expect(calls()).toEqual(pair);
    await advance(1);
    expect(calls()).toEqual([...pair, ...pair]);
    await advance(54000);
    expect(calls()).toEqual([...pair, ...pair, ...pair, ...pair]);
    backend = health(version.scrumSchemaVersion);
    await advance(1000);
    expect(update.result.status).toBe('ready');
  });

  it('keeps checking a known replacement through a transient version error', async () => {
    version.buildId = 'pending';
    await render();
    expect(update.result.status).toBe('ready');
    fetch.mockResolvedValueOnce({ ok: false, status: 502 });
    await fire('online');
    expect(update.result.status).toBe('waiting');
    await advance(5000);
    expect(update.result.status).toBe('ready');
    expect(calls()).toEqual([...pair, ...pair, ...pair]);
  });

  it('discards stale health when a socket rejection arrives while it is in flight', async () => {
    let finish;
    version.buildId = 'candidate';
    fetch.mockResolvedValueOnce(json(version)).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await render();
    backend = health(scrumSchemaVersion + 1);
    await act(async () => {
      window.dispatchEvent(new Event('weave:scrum-incompatible'));
      root.render(<Probe enabled blocked />);
    });
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => { finish(json(health())); });
    expect(calls()).toEqual([...pair, ...pair]);
    expect(update.result).toEqual({ status: 'waiting', ...version, serverSchemaVersion: backend.scrumSchemaVersion });
  });

  it('checks health after rejection even with the same frontend, including a failed retry', async () => {
    await render();
    backend = health(scrumSchemaVersion + 1);
    await fire('weave:scrum-incompatible');
    expect(calls()).toEqual(['/version.json', ...pair]);
    expect(update.result).toEqual({ status: 'waiting', ...tab, serverSchemaVersion: backend.scrumSchemaVersion });
    backend = { ...health(), status: 'error' };
    await advance(5000);
    expect(update.result).toEqual({ status: 'waiting', ...tab });
    backend = health();
    await advance(5000);
    expect(update.result).toEqual({ status: 'same', ...tab, serverSchemaVersion: scrumSchemaVersion });
  });

  it('checks a rejection that happened before mount, even when version.json is unavailable', async () => {
    fetch.mockRejectedValueOnce(new Error('offline'));
    backend = health(scrumSchemaVersion + 1);
    await render(true, true);
    expect(calls()).toEqual(pair);
    expect(update.result).toEqual({ status: 'waiting', serverSchemaVersion: backend.scrumSchemaVersion });
    version = { buildId: 'new', scrumSchemaVersion: backend.scrumSchemaVersion };
    await advance(5000);
    expect(update.result.status).toBe('ready');
  });

  it('treats conflicting metadata for the very same ID as unreliable', async () => {
    version.scrumSchemaVersion += 1;
    backend = health(version.scrumSchemaVersion);
    await render();
    expect(update.result.status).toBe('waiting');
  });
});
