// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { compile } from 'sass';
import { beginUpdateBlock } from './updateSafety';
import { saveUpdateResume } from './updateResume';
import ServiceUpdate from '@/components/Layout/ServiceUpdate';

const env = vi.hoisted(() => ({
  check: vi.fn(), blocked: false, pending: false, confirm: vi.fn(), allow: vi.fn(), toast: vi.fn(),
}));
vi.mock('@/hooks/useServiceUpdate', () => ({ default: () => ({ result: env.result, recheck: env.check }) }));
vi.mock('@/library/updateVersion', () => ({ readTabVersion: () => ({ buildId: 'a', scrumSchemaVersion: 1 }) }));
vi.mock('@/library/scrumUpdate', () => ({
  protectScrumPeriod: () => () => {},
  useScrumBlocked: () => env.blocked, isScrumBlocked: () => env.blocked,
  blockScrum: () => { env.blocked = true; }, unblockScrum: () => { env.blocked = false; },
  hasUnconfirmedScrum: () => env.pending, confirmScrumForUpdate: env.confirm, allowScrumReloadOnce: env.allow,
}));
vi.mock('@/components/Layout/Toast', () => ({ showToast: env.toast }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const ready = { status: 'ready', buildId: 'b', scrumSchemaVersion: 1, serverSchemaVersion: 1 };
const reload = vi.fn();
const tick = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let root, router;
function render() {
  act(() => root.render(<ServiceUpdate enabled router={router} reload={reload} />));
}
function fire(name) {
  act(() => window.dispatchEvent(new Event(name)));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => setTimeout(() => callback(performance.now()), 16));
  vi.clearAllMocks();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 42 }));
  document.body.innerHTML = '<div data-update-screen="home"></div><div id="root"></div>';
  root = createRoot(document.querySelector('#root'));
  const events = new EventTarget();
  router = { isReady: true, pathname: '/', asPath: '/', query: {}, events: {
    on: events.addEventListener.bind(events), off: events.removeEventListener.bind(events),
    emit: name => events.dispatchEvent(new Event(name)),
  }};
  env.result = ready;
  env.pending = env.blocked = false;
  env.check.mockResolvedValue(ready);
  env.confirm.mockResolvedValue(true);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('allows reading while visible, then checks fresh metadata and reloads exactly once', async () => {
  render();
  expect(document.querySelector('[role=status]')).toBeTruthy();
  await tick(2900);
  expect(reload).not.toHaveBeenCalled();
  await tick(1500);
  expect(env.check).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
  expect(JSON.parse(sessionStorage.getItem('weave:update-resume'))).toMatchObject({ from: 'a', to: 'b', userId: 42 });
  await tick(10000);
  expect(reload).toHaveBeenCalledOnce();
  expect(env.toast).not.toHaveBeenCalled();
});

it('waits for composition, gestures, modal, route and the last editor save', async () => {
  render();
  fire('compositionstart');
  await tick(6000);
  expect(reload).not.toHaveBeenCalled();
  fire('compositionend');
  await tick(4300);
  expect(reload).not.toHaveBeenCalled();
  fire('pointerdown');
  await tick(6000);
  expect(reload).not.toHaveBeenCalled();
  fire('pointerup');
  const dialog = document.createElement('div');
  dialog.className = 'CreateTrack__Backdrop';
  document.body.appendChild(dialog);
  await tick(6000);
  expect(reload).not.toHaveBeenCalled();
  router.events.emit('routeChangeStart');
  dialog.remove();
  await tick(6000);
  expect(reload).not.toHaveBeenCalled();
  const finish = beginUpdateBlock('saving');
  router.events.emit('routeChangeComplete');
  await tick(6000);
  expect(reload).not.toHaveBeenCalled();
  finish();
  await tick(1200);
  expect(reload).toHaveBeenCalledOnce();
});

it.each(['hidden', 'account', 'upload', 'target', 'storage', 'input', 'pending'])(
  'cancels when %s changes during final check', async change => {
    let finish;
    let resolve;
    env.check.mockReturnValue(new Promise(r => { resolve = r; }));
    render();
    await tick(4000);
    expect(env.check).toHaveBeenCalledOnce();
    if (change === 'hidden') vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    if (change === 'account') sessionStorage.setItem('profile', '{"user_id":43}');
    if (change === 'upload') act(() => { finish = beginUpdateBlock('upload'); });
    if (change === 'input') fire('keydown');
    if (change === 'storage') vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error(); });
    if (change === 'pending') env.pending = true;
    resolve(change === 'target' ? { ...ready, buildId: 'other' } : ready);
    await tick(650);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => { finish?.(); });
  },
);

it('keeps drafts including hidden rooms even when a version change is mandatory', async () => {
  const finish = beginUpdateBlock('chat', 13);
  const open = vi.fn();
  window.addEventListener('layout:open-chat-room', open, { once: true });
  env.blocked = true;
  env.result = { ...ready, scrumSchemaVersion: 2, serverSchemaVersion: 2 };
  render();
  await tick(15000);
  expect(reload).not.toHaveBeenCalled();
  act(() => document.querySelector('.ServiceUpdate button').click());
  expect(open.mock.calls[0][0].detail).toBe(13);
  await act(async () => { finish(); });
  await tick(600);
  expect(reload).toHaveBeenCalledOnce();
});

it('never discards an incompatible edit or reloads an unchecked form', async () => {
  router.pathname = '/admin';
  env.blocked = env.pending = true;
  env.result = { ...ready, scrumSchemaVersion: 2, serverSchemaVersion: 2 };
  render();
  await tick(30000);
  expect(reload).not.toHaveBeenCalled();
  expect(env.allow).not.toHaveBeenCalled();
  expect(document.querySelector('.ServiceUpdate')).toBeTruthy();
});

it('keeps a retry action on temporary version errors after seeing a new build', async () => {
  env.result = { status: 'waiting' };
  render();
  expect(document.querySelector('.ServiceUpdate')).toBeNull();
  env.result = ready;
  render();
  env.result = { status: 'waiting' };
  render();
  expect(document.querySelector('.ServiceUpdate button')).toBeTruthy();
  await tick(10000);
  expect(reload).not.toHaveBeenCalled();
});

it('shows a temporary wait for a different build during the cooldown, then reopens automatically', async () => {
  saveUpdateResume('before', 'a', 42);
  render();
  await tick(59000);
  expect(document.querySelector('.ServiceUpdate p').textContent).toBe('serviceUpdate.cooldown');
  expect(reload).not.toHaveBeenCalled();
  await tick(1600);
  expect(reload).toHaveBeenCalledOnce();
});

it('offers retry after an unconfirmed edit and resumes automatically when confirmed', async () => {
  env.pending = true;
  env.confirm.mockResolvedValue(false);
  render();
  await tick(6400);
  expect(env.confirm).toHaveBeenCalledOnce();
  expect(document.querySelector('.ServiceUpdate button')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  env.pending = false;
  env.confirm.mockResolvedValue(true);
  fire('weave:update-safety');
  await tick(800);
  expect(reload).toHaveBeenCalledOnce();
});

it('stops a stalled navigation before unlocking, retaining only the loop guard', async () => {
  const stop = vi.spyOn(window, 'stop').mockImplementation(() => {
    expect(document.querySelector('dialog')).toBeTruthy();
  });
  render();
  await tick(4600);
  expect(reload).toHaveBeenCalledOnce();
  await tick(15000);
  expect(stop).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('weave:update-resume')).toBeNull();
  expect(sessionStorage.getItem('weave:update-attempt')).toBeTruthy();
  expect(document.querySelector('dialog')).toBeNull();
  expect(document.querySelector('.ServiceUpdate h2').textContent).toBe('serviceUpdate.refreshTitle');
  expect(document.querySelector('.ServiceUpdate button').textContent).toBe('serviceUpdate.refresh');
  await tick(61000);
  expect(reload).toHaveBeenCalledOnce();
});

it('prioritizes edits, then rechecks before a single manual refresh and handles another failure', async () => {
  saveUpdateResume('a', 'b', 42);
  render();
  let finish;
  act(() => { finish = beginUpdateBlock('draft'); });
  expect(document.querySelector('.ServiceUpdate p').textContent).toBe('serviceUpdate.draft');
  expect(document.querySelector('.ServiceUpdate button:not([aria-label])')).toBeNull();
  act(() => finish());
  const click = () => act(() => document.querySelector('.ServiceUpdate button').click());
  const check = Promise.withResolvers();
  env.check.mockReturnValueOnce(check.promise);
  click();
  fire('input');
  check.resolve(ready);
  await tick(600);
  expect(reload).not.toHaveBeenCalled();
  expect(document.querySelector('.ServiceUpdate button').textContent).toBe('serviceUpdate.refresh');
  reload.mockImplementationOnce(() => { throw Error('navigation'); });
  click();
  click();
  await tick(5000);
  expect(reload).toHaveBeenCalledOnce();
  expect(document.querySelector('.ServiceUpdate button').textContent).toBe('serviceUpdate.refresh');
  click();
  await tick(600);
  expect(reload).toHaveBeenCalledTimes(2);
  fire('pagehide');
});

it('keeps browser instructions without a looping action when the resume mark cannot be written', async () => {
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('storage'); });
  render();
  await tick(4000);
  expect(document.querySelector('.ServiceUpdate p').textContent).toBe('serviceUpdate.browserRefresh');
  expect(document.querySelector('.ServiceUpdate button:not([aria-label])')).toBeNull();
  storage.mockRestore();
  env.result = { status: 'waiting' };
  render();
  router.asPath = '/?new-route';
  env.result = ready;
  render();
  await tick(65000);
  expect(reload).not.toHaveBeenCalled();
  expect(document.querySelector('.ServiceUpdate p').textContent).toBe('serviceUpdate.browserRefresh');
  env.result = { status: 'same', buildId: 'a' };
  render();
  expect(document.querySelector('.ServiceUpdate')).toBeNull();
  env.result = ready;
  render();
  await tick(4500);
  expect(reload).toHaveBeenCalledOnce();
  fire('pagehide');
});

it('keeps the copy warning without a broken reopen action when storage fails on an incompatible edit', async () => {
  env.result = { ...ready, scrumSchemaVersion: 2, serverSchemaVersion: 2 };
  env.blocked = env.pending = true;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('storage'); });
  render();
  expect(document.querySelector('.ServiceUpdate button').textContent).toBe('serviceUpdate.copied');
  act(() => document.querySelector('.ServiceUpdate button').click());
  await tick(1200);
  expect(document.querySelector('.ServiceUpdate p').textContent).toBe('serviceUpdate.copyBrowser');
  expect(document.querySelector('.ServiceUpdate button:not([aria-label])')).toBeNull();
  expect(env.allow).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

it('checks new Scrum edits before offering a manual refresh again', async () => {
  saveUpdateResume('a', 'b', 42);
  env.pending = true;
  render();
  expect(document.querySelector('.ServiceUpdate p').textContent).toBe('serviceUpdate.unconfirmed');
  env.confirm.mockImplementationOnce(async () => { env.pending = false; return true; });
  act(() => document.querySelector('.ServiceUpdate button').click());
  await tick(1000);
  expect(reload).not.toHaveBeenCalled();
  expect(document.querySelector('.ServiceUpdate button').textContent).toBe('serviceUpdate.refresh');
});

it('does not reinterpret a stale save-check button as consent to refresh', async () => {
  saveUpdateResume('a', 'b', 42);
  env.pending = true;
  render();
  const check = document.querySelector('.ServiceUpdate button');
  expect(check.textContent).toBe('common.actions.retry');
  env.pending = false;
  act(() => check.click());
  await tick(1500);
  expect(reload).not.toHaveBeenCalled();
  expect(document.querySelector('.ServiceUpdate button').textContent).toBe('serviceUpdate.refresh');
});

it.each(['poll', 'hidden'])('cancels a pending reload on %s without stopping future navigation', async change => {
  const stop = vi.spyOn(window, 'stop').mockImplementation(() => {});
  render();
  await tick(4600);
  expect(reload).toHaveBeenCalledOnce();
  if (change === 'poll') {
    env.result = { status: 'waiting' };
    render();
  } else {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
  }
  expect(stop).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('weave:update-resume')).toBeNull();
  await tick(15000);
  expect(stop).toHaveBeenCalledOnce();
});

it('preserves the resume mark after pagehide for the newly loaded document', async () => {
  const stop = vi.spyOn(window, 'stop').mockImplementation(() => {});
  render();
  await tick(4600);
  fire('pagehide');
  await tick(15000);
  expect(stop).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('weave:update-resume')).toBeTruthy();
});

it('keeps toasts on the opposite edge when moving the update banner', async () => {
  const style = document.body.appendChild(document.createElement('style'));
  style.textContent = ['toast', 'serviceUpdate'].map(name =>
    compile(`${__dirname}/../styles/components/layout/${name}.scss`).css
  ).join('\n');
  const toast = document.body.appendChild(document.createElement('div'));
  toast.className = 'Toast__Container';
  const bottom = getComputedStyle(toast).bottom;
  const release = beginUpdateBlock('draft');
  try {
    render();
    expect(getComputedStyle(toast).bottom).toBe(bottom);
    act(() => document.querySelector('.ServiceUpdate__Move').click());
    expect(getComputedStyle(toast).bottom).toBe('auto');
  } finally {
    act(() => release());
  }
});

it('shows success only after landing on the expected build and mounting the screen, once', async () => {
  saveUpdateResume('z', 'a', 42);
  env.result = null;
  const screen = document.querySelector('[data-update-screen]');
  screen.remove();
  render();
  await tick(600);
  expect(env.toast).not.toHaveBeenCalled();
  document.body.appendChild(screen);
  await tick(600);
  render();
  await tick(600);
  expect(env.toast).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem('weave:update-resume')).toBeNull();
});
