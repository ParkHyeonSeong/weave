// @vitest-environment jsdom
// 캔버스 페이지·개요 편집 상단 문구와 닫기. 연결됐다는 이유만으로 "Saved"를 보이지 않는다. 바뀐 순간부터 마지막 변경의
// 저장(PATCH)이 끝날 때까지 "Saving…", 연결이 끊겼거나 전송 확인 전이면 저장 상태 대신 연결 안내를 보인다. 서버 적용이
// 확인되지 않은 입력이 있으면 닫기(버튼·⌘S) 전에 묻고, 닫기 저장을 기다리는 사이 상황이 바뀌면 문서를 파기하기 직전에
// 최신 상태로 다시 묻는다. 렌더 하네스는 sanitizeSavePath.dom.test.js와 같다.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// 협업 훅 모의가 읽는 상태 — 테스트가 바꾸면 useSyncExternalStore로 다시 렌더된다(재연결 같은 전환을 흉내 낸다).
// deliveryRef는 훅이 돌려주는 최신값 ref처럼 set 즉시(렌더를 기다리지 않고) 바뀐다.
// provider는 이미 방 동기화를 마친 y-websocket처럼 둔다 — 편집기는 동기화 뒤 다시 읽은 페이지로 열린다(useCollabEditBase).
// 렌더마다 같은 객체여야 한다(편집 세션마다 하나).
const { dynProps, collabStore, SYNCED_PROVIDER } = vi.hoisted(() => {
  let value = {};
  const listeners = new Set();
  const deliveryRef = { current: { connection: 'connected', pending: false } };
  return {
    dynProps: [],
    SYNCED_PROVIDER: { synced: true, on() {}, off() {} },
    collabStore: {
      deliveryRef,
      get: () => value,
      set: (next) => {
        value = next;
        deliveryRef.current = { connection: next.connection ?? 'connected', pending: !!next.pending };
        listeners.forEach((l) => l());
      },
      subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
    },
  };
});
vi.mock('@/library/_axios', () => ({
  axios: {
    get: vi.fn((url) => Promise.resolve({ data: globalThis.__GET(url) })),
    patch: vi.fn(() => Promise.resolve({ data: { status: true } })),
    post: vi.fn(() => Promise.resolve({ data: { status: true } })),
    delete: vi.fn(() => Promise.resolve({ data: { status: true } })),
  },
  getBaseURL: () => '',
  getWsBaseURL: () => '',
  refreshAccessToken: async () => null,
}));
vi.mock('next/router', () => ({ useRouter: () => globalThis.__ROUTER }));
vi.mock('next/dynamic', () => ({ default: () => function DynamicStub(props) { dynProps.push(props); return null; } }));
vi.mock('@/library/useCollabProvider', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    default: (cid, pid) => {
      const collab = useSyncExternalStore(collabStore.subscribe, collabStore.get);
      return { ydoc: cid && pid ? {} : null, provider: cid && pid ? SYNCED_PROVIDER : null, status: 'connected',
               connectedUsers: [], ...collab, deliveryRef: collabStore.deliveryRef };
    },
  };
});
vi.mock('@/library/typstCompiler', () => ({ compileToSvg: async () => '', downloadPdf: async () => {} }));

import { axios } from '@/library/_axios';
import { getUpdateBlockers } from './updateSafety';
import CanvasOverview from '@/components/Canvas/CanvasOverview';
import CanvasPageView from '@/components/Canvas/CanvasPageView';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

let root;
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const btn = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(t));
const statusText = (sel) => document.querySelector(sel)?.textContent ?? null;
const change = (html) => act(async () => { dynProps.filter((p) => p.onHtmlChange).at(-1).onHtmlChange(html); });
const changeTitle = (text) => act(async () => {
  const title = document.querySelector('.CanvasPageView__TitleInput');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(title, text);
  title.dispatchEvent(new Event('input', { bubbles: true }));
});
const saveError = () => document.querySelector('[role="alert"]')?.textContent;
const wait5s = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });
const savedContents = () => axios.patch.mock.calls.map(([, body]) => body.content);
const clickClose = () => click(btn('Close'));
const pressCmdS = () => act(async () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }));
});

const VIEWS = [
  ['CanvasPageView', CanvasPageView, { canvasId: '3', pageId: '9' }, '.CanvasPageView__StatusGroup',
    [['닫기 버튼', clickClose], ['⌘S', pressCmdS]]],
  ['CanvasOverview', CanvasOverview, { canvasId: '3' }, '.CanvasOverview__StatusGroup', [['닫기 버튼', clickClose]]],
];
const DELIVERED = { connection: 'connected', pending: false };

async function enterEdit(View, query, collab = DELIVERED, pageType = 'doc') {
  collabStore.set(collab);
  globalThis.__ROUTER = { query, push() {}, replace() {} };
  const type = query.pageId ? pageType : 'overview';
  globalThis.__GET = (u) => ({
    '/canvases/3': { status: true, canvas: { canvas_name: 'C', my_role: 'admin' } },
    '/canvases/3/pages': { status: true, pages: [{ page_id: 9, type, title: 'P' }] },
    '/canvases/3/pages/9': { status: true, page: { page_id: 9, type, title: 'P', content: '<p>old</p>' } },
  }[u] || { status: false });
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 1, username: 'me' }));
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(<View />); });
  await click(btn('Edit'));
}

beforeEach(() => { vi.clearAllMocks(); dynProps.length = 0; vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks();
  if (root) { act(() => root.unmount()); root = null; }
});

it('제목만 거절되면 본문은 한 번만 저장하고, 입력한 제목을 그대로 재시도한다', async () => {
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' });
  const title = document.querySelector('.CanvasPageView__TitleInput');
  await changeTitle('제목');
  expect(getUpdateBlockers()).toContainEqual({ reason: 'saving' });
  expect(axios.patch).not.toHaveBeenCalled();
  axios.patch.mockResolvedValueOnce({ data: { status: false } });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(axios.patch).toHaveBeenCalledWith('/canvases/3/pages/9', { title: '제목' });
  expect(saveError()).toContain('title');
  await change('<p>새 본문</p>');
  await wait5s();
  axios.patch.mockRejectedValueOnce(new Error('offline'));
  await pressCmdS();
  expect(getUpdateBlockers()).toContainEqual({ reason: 'failed' });
  expect(document.querySelector('.CanvasPageView__TitleInput')).toBe(title);
  expect(title.value).toBe('제목');
  await click(btn('Retry'));
  expect(axios.patch.mock.calls.map(([, body]) => body)).toEqual([
    { title: '제목' }, { content: '<p>새 본문</p>', origin: 'editor' }, { title: '제목' }, { title: '제목' },
  ]);
  expect(getUpdateBlockers()).toEqual([]);
});

it('제목 저장 중 바뀐 최신 제목만 이어서 저장하고 늦은 응답 때문에 덮어쓰지 않는다', async () => {
  const first = Promise.withResolvers();
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' });
  axios.patch.mockReturnValueOnce(first.promise);
  await changeTitle('첫 제목');
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await changeTitle('둘째 제목');
  await pressCmdS();
  await changeTitle('마지막 제목');
  await wait5s();
  expect(axios.patch).toHaveBeenCalledTimes(1);
  await act(async () => first.resolve({ data: { status: true } }));
  expect(axios.patch.mock.calls.map(([, body]) => body.title)).toEqual(['첫 제목', '마지막 제목']);
  expect(getUpdateBlockers()).toEqual([]);
});

it('제목을 원래 값으로 되돌리면 변경되지 않은 제목은 다시 저장하지 않는다', async () => {
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' });
  await changeTitle('초안');
  await changeTitle('P');
  await clickClose();
  await wait5s();
  expect(axios.patch).not.toHaveBeenCalled();
  expect(getUpdateBlockers()).toEqual([]);
});

it('제목을 지워 취소할 때 먼저 보낸 제목의 저장이 끝난 뒤에만 다시 읽고 닫는다', async () => {
  const first = Promise.withResolvers();
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' });
  const reads = axios.get.mock.calls.length;
  axios.patch.mockReturnValueOnce(first.promise);
  await changeTitle('먼저 보낸 제목');
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await changeTitle('');
  await clickClose();
  const pending = {
    reads: axios.get.mock.calls.length,
    title: document.querySelector('.CanvasPageView__TitleInput')?.value,
    saving: getUpdateBlockers().some(item => item.reason === 'saving'),
  };
  const original = globalThis.__GET;
  globalThis.__GET = url => url === '/canvases/3/pages/9'
    ? { status: true, page: { ...original(url).page, title: '먼저 보낸 제목' } }
    : original(url);
  await act(async () => first.resolve({ data: { status: true } }));
  expect(pending).toEqual({ reads, title: '', saving: true });
  expect(axios.get).toHaveBeenCalledTimes(reads + 1);
  expect(axios.patch.mock.calls.map(([, body]) => body.title)).toEqual(['먼저 보낸 제목']);
  expect(document.querySelector('.CanvasPageView__Title')?.textContent).toBe('먼저 보낸 제목');
  expect(getUpdateBlockers()).toEqual([]);
});

it('서버가 거절한 제목을 원래대로 돌리면 재전송 없이 해당 실패만 해제한다', async () => {
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' });
  axios.patch.mockResolvedValueOnce({ data: { status: false } });
  await changeTitle('거절된 제목');
  await clickClose();
  expect(getUpdateBlockers()).toContainEqual({ reason: 'failed' });
  await changeTitle('P');
  await wait5s();
  expect(getUpdateBlockers()).toEqual([{ reason: 'editing' }]);
  await clickClose();
  expect(axios.patch).toHaveBeenCalledTimes(1);
  expect(getUpdateBlockers()).toEqual([]);
});

it.each([
  ['거절', { status: false }, ['A']],
  ['성공', { status: true }, ['A', 'P']],
  ['응답 유실', null, ['A', 'P']],
])('제목 저장 도중 원래 제목으로 돌리면 처리 결과(%s)에 따라 필요한 변경만 보낸다', async (_, result, titles) => {
  const first = Promise.withResolvers();
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' });
  axios.patch.mockReturnValueOnce(first.promise);
  await changeTitle('A');
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await changeTitle('P');
  await pressCmdS();
  expect(axios.patch).toHaveBeenCalledTimes(1);
  await act(async () => {
    if (result) first.resolve({ data: result });
    else first.reject(new Error('offline'));
  });
  expect(axios.patch.mock.calls.map(([, body]) => body.title)).toEqual(titles);
  expect(getUpdateBlockers()).toEqual([]);
});

it('본문과 제목이 모두 실패하면 둘 다 알리고 성공한 제목은 다시 보내지 않는다', async () => {
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' });
  await changeTitle('새 제목');
  await change('<p>수정</p>');
  axios.patch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { status: false } });
  await clickClose();
  expect(saveError()).toContain('title');
  expect(saveError()).toContain('content');
  await changeTitle('수정한 제목');
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(saveError()).toContain('content');
  expect(saveError()).not.toContain('title');
  await click(btn('Retry'));
  const bodies = axios.patch.mock.calls.map(([, body]) => body);
  expect(bodies.filter(body => body.title)).toEqual([{ title: '새 제목' }, { title: '수정한 제목' }]);
  expect(bodies.filter(body => body.content).map(body => body.content)).toEqual(['<p>수정</p>', '<p>수정</p>']);
  expect(getUpdateBlockers()).toEqual([]);
});

it('Typst 원문을 전부 지운 경우에도 닫기 저장 응답까지 기다린다', async () => {
  await enterEdit(CanvasPageView, { canvasId: '3', pageId: '9' }, DELIVERED, 'typst');
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  await act(async () => { dynProps.filter(p => p.onContentChange).at(-1).onContentChange(''); });
  expect(getUpdateBlockers()).toContainEqual({ reason: 'editing' });
  await clickClose();
  expect(axios.patch).toHaveBeenCalledWith('/canvases/3/pages/9', { content: '', origin: 'editor' });
  expect(getUpdateBlockers()).toContainEqual({ reason: 'saving' });
  await act(async () => patch.resolve({ data: { status: false } }));
  expect(saveError()).toContain('content');
  await click(btn('Retry'));
  expect(savedContents()).toEqual(['', '']);
  expect(getUpdateBlockers()).toEqual([]);
});

describe.each(VIEWS)('%s 편집 상단 문구', (_name, View, query, sel, closePaths) => {
  it('편집 중과 닫기 저장이 거절된 뒤에는 업데이트를 보류하고 성공한 재저장 후에 해제한다', async () => {
    const reasons = () => getUpdateBlockers().map(item => item.reason);
    await enterEdit(View, query);
    expect(reasons()).toContain('editing');
    await change('<p>새 본문</p>');
    expect(axios.patch).not.toHaveBeenCalled();
    axios.patch.mockResolvedValueOnce({ data: { status: false } });
    await wait5s();
    expect(statusText(sel)).toContain("Couldn't save");
    axios.patch.mockResolvedValueOnce({ data: { status: false } });
    await clickClose();
    expect(reasons()).toContain('failed');
    expect(reasons()).toContain('editing');
    await change('<p>다시 저장</p>');
    await clickClose();
    expect(savedContents()).toEqual(['<p>새 본문</p>', '<p>새 본문</p>', '<p>다시 저장</p>']);
    expect(reasons()).toEqual([]);
    expect(document.querySelector('[data-update-screen]')?.dataset.updateScreen).toBe(query.pageId ? 'page' : 'canvas');
  });

  it('이미 저장 중이면 닫기를 연달아 눌러도 같은 내용을 다시 쓰지 않고 실패 시 편집을 유지한다', async () => {
    const patch = Promise.withResolvers();
    axios.patch.mockReturnValueOnce(patch.promise);
    await enterEdit(View, query);
    await change('<p>본문</p>');
    await wait5s();
    await clickClose();
    await clickClose();
    expect(axios.patch).toHaveBeenCalledTimes(1);
    expect(getUpdateBlockers()).toContainEqual({ reason: 'saving' });
    await act(async () => patch.resolve({ data: { status: false } }));
    expect(getUpdateBlockers()).toContainEqual({ reason: 'failed' });
    await click(btn('Retry'));
    expect(savedContents()).toEqual(['<p>본문</p>', '<p>본문</p>']);
    expect(getUpdateBlockers()).toEqual([]);
  });

  it('바뀐 순간부터 저장이 끝날 때까지 "Saving…", 끝나면 "Saved"', async () => {
    await enterEdit(View, query);
    await change('<p>a</p>');
    expect(statusText(sel)).toContain('Saving…');
    await wait5s();
    expect(statusText(sel)).toContain('Saved');
  });

  it('앞 저장이 늦게 끝나도 그사이 새 변경이 있으면 "Saved"로 바꾸지 않는다', async () => {
    let finishFirst;
    axios.patch.mockImplementationOnce(() => new Promise((r) => { finishFirst = () => r({ data: { status: true } }); }));
    await enterEdit(View, query);
    await change('<p>a</p>');
    await wait5s();                                   // 첫 PATCH 진행 중
    await change('<p>ab</p>');                        // 새 변경(5초 뒤 저장 예정)
    await act(async () => { finishFirst(); });
    expect(statusText(sel)).toContain('Saving…');
    await wait5s();
    expect(statusText(sel)).toContain('Saved');
  });

  it('다시 연결됐다는 이유로, 끝나지 않은 저장을 "Saved"로 바꾸지 않는다', async () => {
    let finish;
    axios.patch.mockImplementationOnce(() => new Promise((r) => { finish = () => r({ data: { status: true } }); }));
    await enterEdit(View, query, { status: 'disconnected', connection: 'reconnecting', pending: false });
    await change('<p>a</p>');
    await wait5s();                                   // PATCH 진행 중
    await act(async () => { collabStore.set({ status: 'connected', ...DELIVERED }); });   // 재연결
    expect(statusText(sel)).toContain('Saving…');
    await act(async () => { finish(); });
    expect(statusText(sel)).toContain('Saved');
  });

  it('저장이 실패하면 "Offline"이 아니라 "Couldn\'t save"', async () => {
    axios.patch.mockRejectedValueOnce(new Error('500'));
    await enterEdit(View, query);
    await change('<p>a</p>');
    await wait5s();
    expect(statusText(sel)).toContain("Couldn't save");
  });

  it.each([
    [{ connection: 'reconnecting', pending: false }, 'Connection lost · Reconnecting…'],
    [{ connection: 'reconnecting', pending: true }, 'Changes not yet confirmed · Keep this page open until it reconnects'],
    [{ connection: 'connected', pending: true }, 'Confirming your changes…'],
    [{ connection: 'connecting', pending: false }, 'Connecting…'],
  ])('%o이면 저장 상태 대신 연결 안내 — "Saved"를 보이지 않는다', async (collab, text) => {
    await enterEdit(View, query, collab);
    expect(statusText(sel)).toContain(text);
    expect(statusText(sel)).not.toContain('Saved');
  });

  it('서버 적용이 확인되지 않은 입력이 있으면 닫기 전에 묻고, 취소하면 닫지도 저장하지도 않는다(다시 닫을 때 한 번만 묻는다)', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await enterEdit(View, query, { connection: 'reconnecting', pending: true });
    await change('<p>a</p>');
    await click(btn('Close'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(axios.patch).not.toHaveBeenCalled();
    expect(statusText(sel)).not.toBeNull();           // 아직 편집 중
    confirm.mockReturnValue(true);
    await click(btn('Close'));
    expect(statusText(sel)).toBeNull();               // 닫힘
    expect(confirm).toHaveBeenCalledTimes(2);         // 그사이 새 입력이 없으면 파기 직전에 또 묻지 않는다
  });

  it('확인 안 된 입력이 없으면 묻지 않고 닫는다', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    await enterEdit(View, query);
    await click(btn('Close'));
    expect(confirm).not.toHaveBeenCalled();
    expect(statusText(sel)).toBeNull();
  });

  it.each(closePaths)('%s: 닫기 저장을 기다리는 사이 연결이 끊기고 새 입력이 생기면, 문서를 파기하기 직전에 다시 묻고 취소하면 편집기와 새 입력이 남는다', async (_path, close) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    let finishFirst;
    axios.patch.mockImplementationOnce(() => new Promise((r) => { finishFirst = () => r({ data: { status: true } }); }));
    await enterEdit(View, query);                     // 연결됨·확인 안 된 입력 없음
    await change('<p>a</p>');
    await close();                                    // 시작 때는 물을 것이 없다 → 첫 PATCH가 gate에서 멈춘다
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => { collabStore.set({ status: 'disconnected', connection: 'reconnecting', pending: true }); });
    await change('<p>ab</p>');                        // 끊긴 동안 새 입력
    await act(async () => { finishFirst(); });
    await act(async () => {});
    expect(confirm).toHaveBeenCalledTimes(1);         // 파기 직전, 최신 상태로 다시 물었다
    expect(statusText(sel)).not.toBeNull();           // 취소 → 편집기가 남는다
    expect(savedContents()).toEqual(['<p>a</p>', '<p>ab</p>']);   // 기다리는 사이 바뀐 내용도 저장했다
    await wait5s();                                   // 이미 저장한 변경은 예약 시각에 다시 보내지 않는다
    expect(savedContents()).toEqual(['<p>a</p>', '<p>ab</p>']);
  });

  it.each(closePaths)('%s: 닫기 저장 중 생긴 확인 안 된 새 입력을 알고도 닫으면 그 내용까지 저장하고 닫는다', async (_path, close) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    let finishFirst;
    axios.patch.mockImplementationOnce(() => new Promise((r) => { finishFirst = () => r({ data: { status: true } }); }));
    await enterEdit(View, query);
    await change('<p>a</p>');
    await close();
    await act(async () => { collabStore.set({ status: 'disconnected', connection: 'reconnecting', pending: true }); });
    await change('<p>ab</p>');
    await act(async () => { finishFirst(); });
    await act(async () => {});
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(statusText(sel)).toBeNull();               // 닫힘
    expect(savedContents()).toEqual(['<p>a</p>', '<p>ab</p>']);
  });

  it('저장 예약이 끝나기 전에 닫았다가 다시 편집하면 지난 세션의 "Saving…"이 남지 않는다', async () => {
    await enterEdit(View, query);
    await change('<p>a</p>');
    expect(statusText(sel)).toContain('Saving…');
    await clickClose();                               // 5초 전에 닫기 — 닫기 저장 성공
    expect(statusText(sel)).toBeNull();
    await click(btn('Edit'));
    expect(statusText(sel)).toContain('Saved');
  });

  it('앞 저장이 실패했어도 닫기 저장이 성공했으면 다시 편집할 때 "Couldn\'t save"가 남지 않는다', async () => {
    axios.patch.mockRejectedValueOnce(new Error('500'));
    await enterEdit(View, query);
    await change('<p>a</p>');
    await wait5s();
    expect(statusText(sel)).toContain("Couldn't save");
    await clickClose();                               // 닫기 저장 성공
    await click(btn('Edit'));
    expect(statusText(sel)).toContain('Saved');
  });

  it.each(closePaths)('%s: 저장 실패 시 편집기를 열어 둔 채 최신 내용을 재시도한다', async (_path, close) => {
    await enterEdit(View, query);
    const reads = axios.get.mock.calls.length;
    const session = document.querySelector(sel);
    await change('<p>a</p>');
    axios.patch.mockRejectedValueOnce(new Error('500'));
    await close();
    expect(document.querySelector(sel)).toBe(session);
    expect(saveError()).toContain('content');
    await wait5s();
    expect(savedContents()).toEqual(['<p>a</p>']);
    expect(axios.get).toHaveBeenCalledTimes(reads);
    await click(btn('Retry'));
    expect(savedContents()).toEqual(['<p>a</p>', '<p>a</p>']);
    expect(statusText(sel)).toBeNull();
    expect(axios.get.mock.calls.length).toBeGreaterThan(reads);
    expect(getUpdateBlockers()).toEqual([]);
  });

  it('늦게 도착한 첫 닫기 조회가 다음 편집에서 저장한 본문을 덮지 않는다', async () => {
    await enterEdit(View, query);
    const original = globalThis.__GET;
    const first = Promise.withResolvers();
    const pageURL = '/canvases/3/pages/9';
    const page = original(pageURL).page;
    if (!query.pageId) axios.get.mockResolvedValueOnce({ data: original('/canvases/3/pages') });
    axios.get.mockReturnValueOnce(first.promise);
    await change('<p>중간 저장본</p>');
    await clickClose();
    await click(btn('Edit'));
    await change('<p>마지막 저장본</p>');
    globalThis.__GET = url => url === pageURL
      ? { status: true, page: { ...page, content: '<p>마지막 저장본</p>' } }
      : original(url);
    await clickClose();
    const content = () => document.querySelector('.CanvasPageView__Content, .CanvasOverview__OverviewContent')?.textContent;
    expect(content()).toBe('마지막 저장본');
    await act(async () => first.resolve({ data: { status: true, page: { ...page, content: '<p>중간 저장본</p>' } } }));
    expect(content()).toBe('마지막 저장본');
  });

  it('저장하지 않고 나갈 때는 미전송까지 경고하고 확인한 경우에만 닫는다', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await enterEdit(View, query);
    await change('<p>a</p>');
    axios.patch.mockRejectedValueOnce(new Error('500'));
    await clickClose();
    await act(async () => { collabStore.set({ connection: 'reconnecting', pending: true }); });
    await click(btn('Leave without saving'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain('server');
    expect(getUpdateBlockers()).toContainEqual({ reason: 'editing' });
    confirm.mockReturnValue(true);
    await click(btn('Leave without saving'));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(statusText(sel)).toBeNull();
    expect(savedContents()).toEqual(['<p>a</p>']);
    expect(getUpdateBlockers()).toEqual([]);
    await act(async () => { collabStore.set(DELIVERED); });
    await click(btn('Edit'));
    expect(statusText(sel)).toContain('Saved');
  });

  it('닫기 직전 두 차례 모두 후속 입력이 있으면 새 글을 버리지 않고 그 상태로 편집을 계속한다', async () => {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    axios.patch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await enterEdit(View, query);
    await change('<p>a</p>');
    await clickClose();
    await change('<p>ab</p>');
    await act(async () => first.resolve({ data: { status: true } }));
    await change('<p>abc</p>');
    await act(async () => second.resolve({ data: { status: true } }));
    expect(statusText(sel)).toContain('Saving…');
    await clickClose();
    expect(savedContents()).toEqual(['<p>a</p>', '<p>ab</p>', '<p>abc</p>']);
    expect(getUpdateBlockers()).toEqual([]);
  });

  it('파기 직전 취소할 때도 미전송 중에는 저장 완료 문구를 표시하지 않는다', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    let finishFirst;
    axios.patch.mockImplementationOnce(() => new Promise((r) => { finishFirst = () => r({ data: { status: true } }); }));
    await enterEdit(View, query);
    await change('<p>a</p>');
    await clickClose();
    await act(async () => { collabStore.set({ status: 'disconnected', connection: 'reconnecting', pending: true }); });
    await change('<p>ab</p>');
    await act(async () => { finishFirst(); });
    await act(async () => {});
    expect(confirm).toHaveBeenCalledTimes(1);         // 파기 직전에 물었고 취소했다
    expect(statusText(sel)).not.toContain('Saved');
    await act(async () => { collabStore.set({ status: 'connected', ...DELIVERED }); });
    expect(statusText(sel)).toContain('Saved');
  });
});
