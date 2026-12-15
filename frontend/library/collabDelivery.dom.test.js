// @vitest-environment jsdom
// 협업 문서의 연결·전달 상태 추적(collabDelivery)을 실제 y-websocket 3.0.0과, 서버(backend ws_collab_manager
// ._handle_sync)와 같은 순서로 답하는 가짜 소켓으로 확인한다. 핵심 사실: 'sync'(true)는 서버 문서를 받았다는 뜻일
// 뿐이다. 끊긴 동안의 편집은 그 뒤 서버 step 1에 대한 답으로 전송되고, 확인용 step 1의 답을 받아야 서버 적용이 확인된다.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { attachCollabDelivery, collabStatusKey, encodeSyncStep1 } from '@/library/collabDelivery';
import * as scrum from '@/library/scrumUpdate';
import { refreshAccessToken } from '@/library/_axios';
import useScrumWeekCollab from './useScrumWeekCollab';
import useScrumRetroCollab from './useScrumRetroCollab';
import useCollabSynced from './useCollabSynced';
import ServiceUpdate from '@/components/Layout/ServiceUpdate';
import ScrumBoardView from '@/components/Scrum/ScrumBoardView';
import { scrumSchemaVersion } from './scrumSchema.json';

const update = vi.hoisted(() => ({ result: null, recheck: async () => update.result }));
vi.mock('@/hooks/useServiceUpdate', () => ({ default: () => update }));
vi.mock('@/library/updateVersion', () => ({ readTabVersion: () => ({ buildId: 'a', scrumSchemaVersion: 1 }) }));
vi.mock('@/library/_axios', () => ({
  refreshAccessToken: vi.fn(), getBaseURL: () => '', getWsBaseURL: () => 'ws://test',
  axios: { get: async url => ({ data: {
    status: true,
    board: { name: 'Board', members: [{ user_id: 7, username: 'Me' }] },
    week: { week_id: Number(url.split('/').at(-1)) },
    retro: { retro_id: 1, period_start: '2026-11-09', period_end: '2026-11-13' },
  } }) },
}));
vi.mock('next/router', () => ({ useRouter: () => ({ isReady: true, query: { boardId: '1' } }) }));
vi.mock('react-i18next', async importOriginal => {
  const t = key => key;
  return { ...await importOriginal(), useTranslation: () => ({ t }) };
});
vi.mock('@/library/workspaceSettings', () => ({ useWorkspaceSettings: () => ({ status: 'success' }) }));
vi.mock('@/hooks/useDateFormat', () => ({ useWorkspaceDateFormat: () => ({
  today: () => '2026-11-10', formatDateOnly: d => d, formatDateOnlyRange: (a, b) => a + b,
}) }));
vi.mock('@/components/Scrum/ScrumDayView', () => ({ default: () => null }));
vi.mock('@/components/Scrum/ScrumWeekGrid', () => ({ default: () => null }));
vi.mock('@/components/Scrum/ScrumMembersModal', () => ({ default: () => null }));
vi.mock('@/components/Scrum/ScrumPresence', () => ({ default: () => null }));
vi.mock('@/components/shared/RefPanelHost', () => ({ default: () => null, useRefPreview: () => [null, () => {}] }));
vi.mock('@/components/common/DatePicker', () => ({ default: ({ trigger }) => trigger }));
vi.mock('@/components/common/NavLink', () => ({ default: ({ children }) => <span>{children}</span> }));
vi.mock('@/components/Scrum/ScrumCell', () => ({
  default: ({ ydoc }) => <button data-edit onClick={() => ydoc.getText('t').insert(0, '회고')} />,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function readVarUint(b, o) {
  let r = 0; let s = 0;
  for (;;) { const x = b[o++]; r |= (x & 0x7f) << s; if (x < 0x80) return [r, o]; s += 7; }
}
function frame(type, payload) {             // [0=sync, type, varuint(길이), 본문]
  const head = [0, type]; let n = payload.length;
  while (n > 0x7f) { head.push((n & 0x7f) | 0x80); n >>>= 7; }
  head.push(n);
  const out = new Uint8Array(head.length + payload.length); out.set(head); out.set(payload, head.length);
  return out;
}
const syncBody = (b) => { const [len, off] = readVarUint(b, 2); return b.subarray(off, off + len); };

let sockets = [];
// 브라우저 WebSocket처럼 onmessage(y-websocket이 설정) 뒤에 addEventListener 리스너가 돈다.
class FakeSocket extends EventTarget {
  constructor() { super(); this.readyState = 0; this.OPEN = 1; this.sent = []; sockets.push(this); }
  send(data) { this.sent.push(new Uint8Array(data)); }
  close() {}
  fire(type, props = {}) { const ev = Object.assign(new Event(type), props); this[`on${type}`]?.(ev); this.dispatchEvent(ev); }
  open() { this.readyState = 1; this.fire('open'); }
  receive(bytes) { this.fire('message', { data: bytes.slice().buffer }); }
  drop(code = 1006) { this.readyState = 3; this.fire('close', { code }); }
  takeSync() { const out = this.sent.filter((b) => b[0] === 0); this.sent = []; return out; }   // awareness(1)는 버린다
}
// 서버가 그 소켓에서 받은 메시지를 순서대로 처리: step 1 → step 2 다음 step 1로 답, step 2·update → 적용
function serverProcess(serverDoc, sock, { commit = true } = {}) {
  const frames = sock.sent.splice(0);
  for (const b of frames) {
    if (b[0] === 4 && commit) sock.receive(Uint8Array.of(4, 1, ...b.slice(2)));
    if (b[0] !== 0) continue;
    if (b[1] === 0) {
      sock.receive(frame(1, Y.encodeStateAsUpdate(serverDoc, syncBody(b))));
      sock.receive(frame(0, Y.encodeStateVector(serverDoc)));
    } else Y.applyUpdate(serverDoc, syncBody(b));
  }
  return frames.filter(b => b[0] === 4);
}
const unloadBlocked = () => { const ev = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(ev); return ev.defaultPrevented; };

let cleanups = [];
afterEach(() => {
  cleanups.forEach((f) => f()); cleanups = []; sockets = [];
  scrum.unblockScrum();
  refreshAccessToken.mockReset();
  vi.useRealTimers();
});

function setup({ connect = false, isScrum = false } = {}) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider('ws://test', 'room', doc, { WebSocketPolyfill: FakeSocket, disableBc: true, connect });
  const states = [];
  const onChange = (s) => states.push(s);
  const detach = isScrum ? scrum.connectScrum(provider, { onChange }) : attachCollabDelivery(provider, doc, onChange);
  cleanups.push(() => { detach(); provider.destroy(); doc.destroy(); });
  return { doc, provider, detach, states, last: () => states[states.length - 1], sock: () => sockets[sockets.length - 1] };
}

function openScrum() {
  const snapshot = setup({ isScrum: true });
  const server = new Y.Doc();
  const socket = snapshot.provider.ws;
  socket.open();
  serverProcess(server, socket);
  serverProcess(server, socket);
  cleanups.push(() => server.destroy());
  return { ...snapshot, server, socket, content: snapshot.doc.getText('t') };
}

describe('스크럼 자동 업데이트 전 확인', () => {
  it('저장에 실패한 숨은 회고가 주차 이동으로 사라져 자동 전환되지 않는다', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.stubGlobal('WebSocket', FakeSocket);
    sessionStorage.setItem('profile', JSON.stringify({ user_id: 7 }));
    const host = document.createElement('div');
    const root = createRoot(host);
    const router = { isReady: true, query: { boardId: '1' }, pathname: '/scrum/[boardId]',
      events: { on: vi.fn(), off: vi.fn() } };
    const reload = vi.fn();
    const render = status => act(async () => {
      update.result = { status, buildId: 'b' };
      root.render(<><ServiceUpdate enabled router={router} reload={reload} /><ScrumBoardView /></>);
    });
    const server = new Y.Doc();
    cleanups.push(() => {
      act(() => root.unmount()); server.destroy(); sessionStorage.clear();
      vi.restoreAllMocks(); vi.unstubAllGlobals();
    });
    const connect = sock => act(() => { sock.open(); serverProcess(server, sock); serverProcess(server, sock); });
    await render('ready');
    connect(sockets[0]);
    await act(async () => host.querySelector('.ScrumBoard__Tabs button:last-child').click());
    const retro = sockets[1];
    connect(retro);
    act(() => host.querySelector('[data-edit]').click());
    act(() => host.querySelector('.ScrumBoard__Tabs button:first-child').click());
    await act(async () => vi.advanceTimersByTimeAsync(5500));
    let flush;
    act(() => { flush = serverProcess(server, retro, { commit: false }).find(b => b[1] === 1); });
    await act(async () => retro.receive(Uint8Array.of(4, 0, ...flush.slice(2))));
    expect(host.textContent).toContain('serviceUpdate.unconfirmed');
    const nextWeek = host.querySelector('[aria-label="scrum.board.nextWeek"]');
    await act(async () => nextWeek.click());
    expect(sockets).toHaveLength(2);
    await render('waiting');
    expect(host.textContent).toContain('serviceUpdate.waiting');
    await act(async () => nextWeek.click());
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(reload).not.toHaveBeenCalled();
    await render('ready');
    await act(async () => vi.advanceTimersByTimeAsync(5500));
    expect(reload).not.toHaveBeenCalled();
    await act(async () => serverProcess(server, retro));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(scrum.hasUnconfirmedScrum()).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
  });
  it('표시만 마지막 입력 뒤 2초 기다리고 이탈 경고는 즉시 건다. 끊기면 바로 알린다', async () => {
    vi.useFakeTimers();
    const week = openScrum();
    week.content.insert(0, '가');
    expect(unloadBlocked()).toBe(true);
    expect(week.last().showPending).toBe(false);
    await vi.advanceTimersByTimeAsync(1500);
    week.content.insert(1, '나');
    await vi.advanceTimersByTimeAsync(1999);
    expect(week.last().showPending).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(week.last().showPending).toBe(true);
    const retro = openScrum();
    retro.content.insert(0, '회고');
    retro.socket.drop();
    expect(retro.last().showPending).toBe(true);
  });

  it('전달이 끝나도 저장 전에는 전환하지 않고, 재시도 때 이전 요청의 답은 무시한다', async () => {
    vi.useFakeTimers();
    const { content, server, socket, last } = openScrum();
    content.insert(0, '가');
    await vi.advanceTimersByTimeAsync(500);
    const [regular] = serverProcess(server, socket, { commit: false });
    expect(unloadBlocked()).toBe(false);
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    expect(last().showPending).toBe(false);
    expect(regular[1]).toBe(0);
    const checking = scrum.confirmScrumForUpdate();
    const [first] = serverProcess(server, socket, { commit: false });
    expect(first[1]).toBe(1);
    socket.receive(Uint8Array.of(4, 0, ...first.slice(2)));
    expect(await checking).toBe(false);
    const retry = scrum.confirmScrumForUpdate();
    const [second] = serverProcess(server, socket, { commit: false });
    socket.receive(Uint8Array.of(4, 1, ...first.slice(2)));
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    socket.receive(Uint8Array.of(4, 1, ...second.slice(2)));
    expect(await retry).toBe(true);
  });

  it.each(['입력', '전체 삭제'])('전달 확인한 %s도 재기동 시 새 서버가 밀린 내용을 저장할 때까지 유지한다', async action => {
    vi.useFakeTimers();
    const { content, server, socket, provider } = openScrum();
    const restarted = new Y.Doc();
    cleanups.push(() => restarted.destroy());
    if (action === '전체 삭제') {
      content.insert(0, 'old');
      await vi.advanceTimersByTimeAsync(500);
      serverProcess(server, socket);
      Y.applyUpdate(restarted, Y.encodeStateAsUpdate(server));
      content.delete(0, 3);
    } else content.insert(0, '새 입력');
    await vi.advanceTimersByTimeAsync(500);
    serverProcess(server, socket, { commit: false });
    socket.drop(1012);
    expect(await scrum.confirmScrumForUpdate()).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    const next = provider.ws;
    next.open();
    const checking = scrum.confirmScrumForUpdate();
    serverProcess(restarted, next);
    expect(provider.synced).toBe(true);
    expect(restarted.getText('t').toString()).not.toBe(content.toString());
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    expect(next.sent.map(b => b[0])).toEqual([0, 4]);
    serverProcess(restarted, next);
    expect(await checking).toBe(true);
    expect(restarted.getText('t').toString()).toBe(content.toString());
  });

  it('미지원 서버가 저장 확인에 답하지 않으면 실패하고, 4409에도 복사 대상이 남는다', async () => {
    vi.useFakeTimers();
    const { content, server, socket } = openScrum();
    content.insert(0, '회고');
    const checking = scrum.confirmScrumForUpdate();
    serverProcess(server, socket, { commit: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await checking).toBe(false);
    expect(unloadBlocked()).toBe(false);
    socket.drop(4409);
    expect(scrum.isScrumBlocked()).toBe(true);
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
  });

  it('주간·회고 실제 훅은 탭 간 채널을 쓰지 않고, 문서를 바꾸면 첫 동기화부터 다시 확인한다', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const root = createRoot(document.createElement('div'));
    const user = { user_id: 3, username: '테스트' };
    const server = new Y.Doc();
    cleanups.push(() => { act(() => root.unmount()); server.destroy(); vi.unstubAllGlobals(); });
    let week, retro, synced;
    function Probe({ id }) {
      week = useScrumWeekCollab(7, id, user);
      retro = useScrumRetroCollab(7, id, user);
      synced = [useCollabSynced(week.provider), useCollabSynced(retro.provider)];
      return null;
    }
    act(() => root.render(<Probe id={1} />));
    expect(synced).toEqual([false, false]);
    for (const [document, kind] of [[week, 'weeks'], [retro, 'retros']]) {
      const { provider } = document;
      expect(provider.url).toBe(`ws://test/api/ws/scrum/7/${kind}/1?scrumSchemaVersion=${scrumSchemaVersion}`);
      expect(provider.disableBc).toBe(true);
      expect(provider.bcconnected).toBe(false);
      act(() => {
        provider.ws.open();
        serverProcess(server, provider.ws);
      });
    }
    expect(synced).toEqual([true, true]);
    const original = week.ydoc;
    act(() => {
      week.ydoc.getText('t').insert(0, '원문');
      scrum.blockScrum();
    });
    expect(week.provider.ws).toBeNull();
    expect(retro.provider.ws).toBeNull();
    expect(week.ydoc).toBe(original);
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    act(() => scrum.unblockScrum());
    expect(week.ydoc).toBe(original);
    act(() => {
      week.provider.ws.open();
      serverProcess(server, week.provider.ws);
      serverProcess(server, week.provider.ws);
    });
    expect(server.getText('t').toString()).toBe('원문');
    expect(scrum.hasUnconfirmedScrum()).toBe(false);
    act(() => root.render(<Probe id={2} />));
    expect(synced).toEqual([false, false]);
    expect(week.ydoc).not.toBe(original);
  });

  it.each(['입력', '삭제'])('열린 소켓에서 마지막 %s 직후 끊기면 보류하고 재연결한 소켓의 확인을 기다린다', async (action) => {
    vi.useFakeTimers();
    const { content, server, socket, provider } = openScrum();
    content.insert(0, '가');
    if (action === '삭제') {
      const initial = scrum.confirmScrumForUpdate();
      serverProcess(server, socket);
      expect(await initial).toBe(true);
      content.delete(0, 1);
    }
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    const confirming = scrum.confirmScrumForUpdate();
    socket.drop();
    expect(await confirming).toBe(false);
    expect(unloadBlocked()).toBe(true);
    expect(await scrum.confirmScrumForUpdate()).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    const next = provider.ws;
    next.open();
    serverProcess(server, next);
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    const retry = scrum.confirmScrumForUpdate();
    socket.receive(frame(0, Y.encodeStateVector(server)));
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    serverProcess(server, next);
    expect(await retry).toBe(true);
    expect(server.getText('t').toString()).toBe(action === '삭제' ? '' : '가');
    expect(unloadBlocked()).toBe(false);
  });

  it('입력 묶음당 한 번만 확인하고, 답을 기다리던 중 새로 쓴 글자는 다음 확인까지 남는다', async () => {
    vi.useFakeTimers();
    const { content, server, socket } = openScrum();
    expect(await scrum.confirmScrumForUpdate()).toBe(true);
    expect(socket.takeSync()).toEqual([]);
    content.insert(0, '가');
    content.insert(1, '나');
    await vi.advanceTimersByTimeAsync(600);
    const confirming = scrum.confirmScrumForUpdate();
    expect(socket.sent.filter(b => b[0] === 0).map(b => b[1])).toEqual([2, 2, 0]);
    content.insert(2, '다');
    expect(await confirming).toBe(false);
    serverProcess(server, socket);
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    const retry = scrum.confirmScrumForUpdate();
    expect(socket.sent.filter(b => b[0] === 0 && b[1] === 0)).toHaveLength(1);
    serverProcess(server, socket);
    expect(await retry).toBe(true);
    expect(server.getText('t').toString()).toBe('가나다');
  });

  it('주간과 회고를 모두 확인한다. 한쪽 응답이 5초 넘게 늦으면 자동 전환을 멈춘다', async () => {
    vi.useFakeTimers();
    const week = openScrum();
    const retro = openScrum();
    const changed = vi.fn();
    window.addEventListener('weave:update-safety', changed);
    cleanups.push(() => window.removeEventListener('weave:update-safety', changed));
    week.content.insert(0, '주간');
    retro.content.insert(0, '회고');
    expect(changed).toHaveBeenCalled();
    const done = vi.fn();
    const confirming = scrum.confirmScrumForUpdate().then(done);
    serverProcess(week.server, week.socket);
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await confirming;
    expect(done).toHaveBeenCalledWith(false);
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    expect(unloadBlocked()).toBe(true);
    serverProcess(retro.server, retro.socket);
    expect(await scrum.confirmScrumForUpdate()).toBe(true);
    expect(unloadBlocked()).toBe(false);
  });

  it('다른 문서의 확인을 기다리던 중 이미 확인된 문서에 다시 쓰면 이번 전환을 멈춘다', async () => {
    vi.useFakeTimers();
    const week = openScrum();
    const retro = openScrum();
    week.content.insert(0, '주간');
    retro.content.insert(0, '회고');
    const confirming = scrum.confirmScrumForUpdate();
    serverProcess(week.server, week.socket);
    week.content.insert(2, ' 추가');
    await vi.advanceTimersByTimeAsync(600);
    serverProcess(week.server, week.socket);
    serverProcess(retro.server, retro.socket);
    expect(await confirming).toBe(false);
    expect(await scrum.confirmScrumForUpdate()).toBe(true);
  });

  it('4409는 모든 연결과 대기 중 재시도를 끊고 현재 문서를 보존한다. 보관 후 동의는 한 번만 유효하다', async () => {
    vi.useFakeTimers();
    const week = openScrum();
    const retro = openScrum();
    const retrying = openScrum();
    const denied = vi.fn();
    window.addEventListener('weave:scrum-incompatible', denied);
    cleanups.push(() => window.removeEventListener('weave:scrum-incompatible', denied));
    retrying.socket.drop(4002);
    await vi.advanceTimersByTimeAsync(1);
    week.content.insert(0, '남은 글');
    retro.content.insert(0, '회고');
    const confirming = scrum.confirmScrumForUpdate();
    retro.socket.drop(4409);
    expect(scrum.isScrumBlocked()).toBe(true);
    expect(await confirming).toBe(false);
    expect(await scrum.confirmScrumForUpdate()).toBe(false);
    expect(week.provider.ws).toBeNull();
    expect(retro.provider.ws).toBeNull();
    scrum.blockScrum();
    expect(denied).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(sockets).toHaveLength(3);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    const remote = new Y.Doc();
    remote.getText('t').insert(0, '차단 뒤 도착');
    week.socket.receive(frame(2, Y.encodeStateAsUpdate(remote)));
    remote.destroy();
    expect(week.content.toString()).toBe('남은 글');
    expect(unloadBlocked()).toBe(true);
    scrum.allowScrumReloadOnce();
    expect(unloadBlocked()).toBe(false);
    expect(unloadBlocked()).toBe(true);
    expect(scrum.hasUnconfirmedScrum()).toBe(true);
    scrum.unblockScrum();
    expect(sockets).toHaveLength(6);
    expect(week.content.toString()).toBe('남은 글');
  });
});

describe('y-websocket·서버 순서(추적기의 전제)', () => {
  it("재연결 뒤 'sync'(true)가 켜지는 순간 끊긴 동안의 편집은 아직 서버에 없다", () => {
    const doc = new Y.Doc();
    const provider = new WebsocketProvider('ws://test', 'room', doc, { WebSocketPolyfill: FakeSocket, disableBc: true, connect: false });
    cleanups.push(() => { provider.destroy(); doc.destroy(); });
    const server = new Y.Doc(); server.getText('t').insert(0, 'server;');
    doc.getText('t').insert(0, 'OFFLINE;');
    let serverAtSync = null;
    provider.on('sync', (v) => { if (v) serverAtSync = server.getText('t').toString(); });
    provider.connect(); sockets[sockets.length - 1].open();
    serverProcess(server, sockets[sockets.length - 1]);      // step 1 → (step 2 → sync) → step 1 → y-websocket이 step 2로 답
    expect(serverAtSync).toBe('server;');
    serverProcess(server, sockets[sockets.length - 1]);      // 그 step 2를 서버가 적용
    expect(server.getText('t').toString()).toContain('OFFLINE;');
  });
});

describe('attachCollabDelivery', () => {
  it('끊긴 동안(연결 전)의 편집은 pending이고 탭 닫기·새로고침을 막는다', () => {
    const t = setup();
    expect(t.last()).toEqual({ connection: 'connecting', pending: false });
    expect(unloadBlocked()).toBe(false);
    t.doc.getText('t').insert(0, 'OFFLINE;');
    expect(t.last()).toEqual({ connection: 'connecting', pending: true });
    expect(unloadBlocked()).toBe(true);
  });

  it('연결돼 있다가 끊긴 직후(새 소켓을 만들기 전)의 편집도 pending이다', () => {
    const t = setup();
    const server = new Y.Doc();
    t.provider.connect(); const s = t.sock(); s.open();
    serverProcess(server, s);                           // 서버 step 1까지 받은 연결
    s.drop();                                           // 끊김 — y-websocket은 0.1초 뒤에 새 소켓을 만든다
    t.doc.getText('t').insert(0, 'after-drop');
    expect(t.last()).toEqual({ connection: 'reconnecting', pending: true });
    expect(unloadBlocked()).toBe(true);
  });

  it('재연결 뒤 sync가 켜져도, 밀린 편집을 보낸 뒤에도 pending — 확인용 step 1의 답을 받아야 풀린다', () => {
    const t = setup();
    const server = new Y.Doc(); server.getText('t').insert(0, 'server;');
    t.doc.getText('t').insert(0, 'OFFLINE;');
    t.provider.connect();
    const s = t.sock(); s.open();
    expect(t.last()).toEqual({ connection: 'connected', pending: true });

    const [clientStep1] = s.takeSync();
    s.receive(frame(1, Y.encodeStateAsUpdate(server, syncBody(clientStep1))));   // 서버 step 2 → sync(true)
    expect(t.provider.synced).toBe(true);
    expect(t.last().pending).toBe(true);

    s.receive(frame(0, Y.encodeStateVector(server)));   // 서버 step 1 → y-websocket의 step 2 답, 이어서 확인 요청
    const [reply, probe] = s.takeSync();
    expect([reply[1], probe[1]]).toEqual([1, 0]);
    expect(Array.from(syncBody(probe))).toEqual(Array.from(Y.encodeStateVector(t.doc)));
    expect(t.last().pending).toBe(true);                // 보냈지만 서버 적용은 아직 모른다
    expect(unloadBlocked()).toBe(true);

    Y.applyUpdate(server, syncBody(reply));             // 서버는 연결마다 순서대로: 편집 적용 → 확인 요청에 답
    s.receive(frame(1, Y.encodeStateAsUpdate(server, syncBody(probe))));
    s.receive(frame(0, Y.encodeStateVector(server)));
    expect(t.last()).toEqual({ connection: 'connected', pending: false });
    expect(unloadBlocked()).toBe(false);
    expect(server.getText('t').toString()).toContain('OFFLINE;');
  });

  it('서버 step 1까지 받은 연결에서의 편집은 즉시 전송되고 pending·확인 요청이 없다', () => {
    const t = setup();
    const server = new Y.Doc();
    t.provider.connect(); const s = t.sock(); s.open();
    serverProcess(server, s);
    s.takeSync();                                       // y-websocket의 step 2 답(보낼 편집 없음)
    t.doc.getText('t').insert(0, 'live');
    expect(s.takeSync().map((b) => b[1])).toEqual([2]); // update 한 건뿐
    expect(t.last()).toEqual({ connection: 'connected', pending: false });
    expect(unloadBlocked()).toBe(false);
  });

  it('확인 요청의 답을 받기 전에 끊기면 pending이 남고, 다시 연결해 확인해야 풀린다', async () => {
    vi.useFakeTimers();
    const t = setup();
    const server = new Y.Doc();
    t.doc.getText('t').insert(0, 'OFFLINE;');
    t.provider.connect(); let s = t.sock(); s.open();
    const [clientStep1] = s.takeSync();
    s.receive(frame(1, Y.encodeStateAsUpdate(server, syncBody(clientStep1))));
    s.receive(frame(0, Y.encodeStateVector(server)));   // 밀린 편집 + 확인 요청을 보냈다
    s.drop();                                           // 서버가 처리하기 전에 끊김(1009·네트워크 단절 등)
    expect(t.last()).toEqual({ connection: 'reconnecting', pending: true });
    expect(unloadBlocked()).toBe(true);

    await vi.advanceTimersByTimeAsync(200);             // y-websocket backoff(0.1초) 뒤 새 소켓
    s = t.sock(); s.open();
    serverProcess(server, s);                           // step 1 → 답 → 밀린 편집 + 확인 요청
    serverProcess(server, s);                           // 편집 적용 → 확인 요청에 답
    expect(t.last()).toEqual({ connection: 'connected', pending: false });
    expect(server.getText('t').toString()).toBe('OFFLINE;');
  });

  it('서버 step 1까지 받은 연결이어도 소켓이 닫히는 중(CLOSING, close 이벤트 전)의 편집은 pending — close 뒤·재연결 전에도 탭 닫기를 막고, 재연결해 확인받으면 풀린다', async () => {
    vi.useFakeTimers();
    const t = setup();
    const server = new Y.Doc();
    t.provider.connect(); let s = t.sock(); s.open();
    serverProcess(server, s);                           // 정상 연결·동기화(서버 step 1까지)
    s.takeSync();                                       // y-websocket의 step 2 답(보낼 편집 없음)
    s.readyState = 2;                                   // 서버 close 프레임을 받았다 — close 이벤트는 아직이다
    t.doc.getText('t').insert(0, 'closing;');
    expect(s.takeSync()).toEqual([]);                   // y-websocket은 OPEN이 아니면 보내지 않고 버린다
    expect(t.last()).toEqual({ connection: 'connected', pending: true });
    expect(unloadBlocked()).toBe(true);

    s.drop();                                           // close 이벤트
    expect(t.last()).toEqual({ connection: 'reconnecting', pending: true });
    expect(unloadBlocked()).toBe(true);                 // 재연결 전에 탭을 닫으려 해도 막는다

    await vi.advanceTimersByTimeAsync(200);             // y-websocket backoff(0.1초) 뒤 새 소켓
    s = t.sock(); s.open();
    serverProcess(server, s);                           // step 1 → 답 → 버려졌던 편집 + 확인 요청
    serverProcess(server, s);                           // 편집 적용 → 확인 요청에 답
    expect(t.last()).toEqual({ connection: 'connected', pending: false });
    expect(unloadBlocked()).toBe(false);
    expect(server.getText('t').toString()).toBe('closing;');
  });

  it('닫히는 중(CLOSING)에 온 서버·다른 탭 갱신(origin=provider)도 pending을 만들지 않는다', () => {
    const t = setup();
    const server = new Y.Doc();
    t.provider.connect(); const s = t.sock(); s.open();
    serverProcess(server, s);
    s.readyState = 2;
    const other = new Y.Doc(); other.getText('t').insert(0, 'remote');
    Y.applyUpdate(t.doc, Y.encodeStateAsUpdate(other), t.provider);
    expect(t.last()).toEqual({ connection: 'connected', pending: false });
    expect(unloadBlocked()).toBe(false);
  });

  it('서버·다른 탭에서 온 갱신(origin=provider)은 pending을 만들지 않는다', () => {
    const t = setup();
    const other = new Y.Doc(); other.getText('t').insert(0, 'remote');
    Y.applyUpdate(t.doc, Y.encodeStateAsUpdate(other), t.provider);
    expect(t.last().pending).toBe(false);
  });

  it('처음은 connecting, 한 번 연결된 뒤 끊기면 reconnecting', () => {
    const t = setup();
    t.provider.connect(); t.sock().open();
    expect(t.last().connection).toBe('connected');
    t.sock().drop();
    expect(t.last().connection).toBe('reconnecting');
  });

  it('생성자가 이미 연결을 시작한 provider(훅의 connect: true)에 붙여도 그 소켓을 추적한다', () => {
    const t = setup({ connect: true });
    t.doc.getText('t').insert(0, 'x');
    expect(t.last().pending).toBe(true);
    const server = new Y.Doc(); const s = t.sock(); s.open();
    serverProcess(server, s);
    serverProcess(server, s);
    expect(t.last()).toEqual({ connection: 'connected', pending: false });
  });

  it('추적기가 둘일 때(주간 보드 + 회고) 깨끗한 쪽을 정리해도 다른 쪽의 탭 닫기 경고는 남는다', () => {
    const week = setup(); const retro = setup();
    week.doc.getText('t').insert(0, 'WEEK-OFFLINE');     // 주간 보드에만 확인 안 된 입력
    expect(unloadBlocked()).toBe(true);
    retro.detach();                                       // 회고 탭을 떠나 회고 추적기를 정리
    expect(unloadBlocked()).toBe(true);
    week.detach();
    expect(unloadBlocked()).toBe(false);
  });

  it('추적기가 둘일 때 한쪽의 확인 완료가 다른 쪽의 탭 닫기 경고를 지우지 않는다', () => {
    const week = setup(); const retro = setup();
    week.doc.getText('t').insert(0, 'WEEK-OFFLINE');
    retro.doc.getText('t').insert(0, 'RETRO-OFFLINE');
    const server = new Y.Doc();
    retro.provider.connect(); const s = retro.sock(); s.open();
    serverProcess(server, s);                             // 밀린 입력 + 확인 요청
    serverProcess(server, s);                             // 확인 → 회고만 풀린다
    expect(retro.last().pending).toBe(false);
    expect(week.last().pending).toBe(true);
    expect(unloadBlocked()).toBe(true);                   // 주간 보드 경고는 남아야 한다
  });

  it('detach하면 탭 닫기 차단을 거두고 더 알리지 않는다', () => {
    const t = setup();
    t.doc.getText('t').insert(0, 'x');
    expect(unloadBlocked()).toBe(true);
    t.detach();
    const n = t.states.length;
    t.doc.getText('t').insert(0, 'y');
    expect(unloadBlocked()).toBe(false);
    expect(t.states.length).toBe(n);
  });
});

describe('collabStatusKey — 안내 문구 키', () => {
  it.each([
    ['connected', false, null],
    ['connecting', false, 'collab.status.connecting'],
    ['reconnecting', false, 'collab.status.reconnecting'],
    ['connecting', true, 'collab.status.unconfirmed'],
    ['reconnecting', true, 'collab.status.unconfirmed'],
    ['connected', true, 'collab.status.confirming'],
  ])('%s, pending=%s → %s', (connection, pending, key) => {
    expect(collabStatusKey(connection, pending)).toBe(key);
  });
});

it('encodeSyncStep1은 [sync, step1, 길이, 상태 벡터]다', () => {
  const doc = new Y.Doc(); doc.getText('t').insert(0, 'abc');
  const msg = encodeSyncStep1(doc);
  expect([msg[0], msg[1]]).toEqual([0, 0]);
  expect(Array.from(syncBody(msg))).toEqual(Array.from(Y.encodeStateVector(doc)));
});
