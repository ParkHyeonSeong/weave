// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { axios } from './_axios';
import './i18n';
import { getUpdateBlockers } from './updateSafety';
import { saveRoomDraft } from './messengerCompose';
import MessengerComposer from '@/components/Messenger/MessengerComposer';
import MessengerNewChat from '@/components/Messenger/MessengerNewChat';
import CreateBranch from '@/components/modal/CreateBranch';
import CreateCanvas from '@/components/modal/CreateCanvas';
import CreateScrumBoard from '@/components/modal/CreateScrumBoard';
import CreateTrack from '@/components/modal/CreateTrack';
import useInlineRename from '@/components/common/useInlineRename';
import EntityAppearancePopover from '@/components/common/EntityAppearancePopover';
import useUpdateTransition from '@/hooks/useUpdateTransition';
import TaskDetailPanel from '@/components/Branch/Tasks/TaskDetailPanel';
import TaskFullPage from '@/components/Branch/Tasks/TaskFullPage';
import TrackDetail from '@/components/Track/TrackDetail';

vi.mock('@/library/_axios', () => ({
  axios: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  getBaseURL: () => '', getWsBaseURL: () => '', refreshAccessToken: async () => null,
}));
vi.mock('next/router', () => ({ useRouter: () => router }));
vi.mock('@/components/Track/SourcePicker/SourcePickerSidebar', () => ({ default: () => null }));
vi.mock('@/components/Track/Flow/TrackFlowCanvas', () => ({
  default: ({ onItemPositionChange, onSourceDrop }) => (
    <>
      <button id="move" onClick={() => onItemPositionChange(4, { x: 30, y: 50 })} />
      <button id="drop" onClick={() => onSourceDrop({ task_id: 5 }, { x: 20, y: 40 })} />
    </>
  ),
}));
vi.mock('@/components/common/RawMarkdownEditor', () => ({
  default: ({ onChange }) => <textarea onChange={event => onChange(event.target.value)} />,
}));

const router = { pathname: '/scrum/[boardId]', isReady: true, query: { id: '3', taskId: '7' } };
const ok = { data: { status: true } };
const rejected = { data: { status: false } };
const reasons = () => getUpdateBlockers().map(item => item.reason);
const find = selector => document.querySelector(selector);
const click = selector => act(async () => { find(selector).click(); });
const enter = element => act(async () => {
  element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
});
const render = element => act(async () => { root.render(element); });
const input = (element, text) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, text);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const attach = () => act(async () => {
  const file = find('input[type=file]');
  Object.defineProperty(file, 'files', { configurable: true, value: [new File(['x'], 'private.txt', { type: 'text/plain' })] });
  file.dispatchEvent(new Event('change', { bubbles: true }));
});

let root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 7 }));
  axios.get.mockImplementation(async url => {
    if (url === '/chat/users') return { data: { status: true, users: [{ user_id: 8, username: 'Jo' }] } };
    if (url === '/tracks/3') return { data: { status: true, track: { track_id: 3, track_name: 'T' } } };
    if (url === '/branches/3/tasks/7') return { data: { status: true, task: {
      task_id: 7, branch_id: 3, title: 'Before', task_type: 'task', status: 'todo', labels: [], assignees: [], subtasks: [],
    } } };
    return rejected;
  });
  axios.patch.mockResolvedValue(ok);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('접힌 메신저의 첨부만 있는 방과 다른 방의 초안을 현재 계정에서만 찾는다', async () => {
  const onSubmit = vi.fn(async () => true);
  const wsRef = { current: { readyState: WebSocket.OPEN, chatReadyUserId: 7 } };
  const composer = <MessengerComposer wsRef={wsRef} roomId={12} members={[]} onSubmit={onSubmit} />;
  const upload = Promise.withResolvers();
  axios.post.mockReturnValueOnce(upload.promise);
  await render(composer);
  await attach();
  expect(reasons()).toContain('upload');
  await act(async () => upload.resolve({ data: { status: true, url: '/a', file_name: 'private.txt' } }));
  await render(null);
  const second = { input: 'private', pendingFiles: [] };
  saveRoomDraft('7:13', second);
  expect(getUpdateBlockers()).toEqual([{ reason: 'chat', roomId: 12 }, { reason: 'chat', roomId: 13 }]);
  expect(onSubmit).not.toHaveBeenCalled();
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 8 }));
  expect(reasons()).toEqual([]);
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 7 }));
  await render(composer);
  await click('.MessengerChatRoom__SendBtn');
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(getUpdateBlockers()).toEqual([{ reason: 'chat', roomId: 13 }]);
  saveRoomDraft('7:13', { input: '', pendingFiles: [] });
  expect(reasons()).toEqual([]);
});

it('새 대화는 첨부만 있어도 보류하고 연결이 끊긴 첫 전송을 성공으로 보지 않는다', async () => {
  const wsRef = { current: { readyState: WebSocket.CLOSED, send: vi.fn() } };
  const onOpenRoom = vi.fn();
  await render(<MessengerNewChat wsRef={wsRef} onOpenRoom={onOpenRoom} />);
  await attach();
  expect(reasons()).toContain('draft');
  await click('.MessengerNewChat__UserItem');
  axios.post.mockResolvedValue({ data: { status: true, room_id: 10, url: '/a' } });
  await click('.MessengerChatRoom__SendBtn');
  expect(wsRef.current.send).not.toHaveBeenCalled();
  expect(onOpenRoom).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
  wsRef.current.readyState = WebSocket.OPEN;
  await click('.MessengerChatRoom__SendBtn');
  expect(axios.post).not.toHaveBeenCalled();
  wsRef.current.chatReadyUserId = 7;
  const create = Promise.withResolvers();
  axios.post.mockReturnValueOnce(create.promise);
  await click('.MessengerChatRoom__SendBtn');
  expect(reasons()).toContain('saving');
  wsRef.current.readyState = WebSocket.CLOSED;
  await act(async () => create.resolve({ data: { status: true, room_id: 10 } }));
  expect(onOpenRoom).not.toHaveBeenCalled();
  expect(find('.MessengerChatRoom__PendingName').textContent).toBe('private.txt');
  expect(reasons()).toContain('draft');
  await render(null);
  expect(reasons()).toEqual([]);
});

it.each(['close', 'confirmed'])('새 대화는 첫 메시지 확인 후에만 방을 연다 (%s)', async result => {
  const socket = Object.assign(new EventTarget(), { readyState: WebSocket.OPEN, chatReadyUserId: 7, send: vi.fn() });
  const onOpenRoom = vi.fn();
  await render(<MessengerNewChat wsRef={{ current: socket }} onOpenRoom={onOpenRoom} />);
  await click('.MessengerNewChat__UserItem');
  await input(find('.MessengerChatRoom__InputField'), '첫 메시지');
  axios.post.mockResolvedValue({ data: { status: true, room_id: 10 } });
  await click('.MessengerChatRoom__SendBtn');
  expect(onOpenRoom).not.toHaveBeenCalled();
  expect(reasons()).toContain('saving');
  if (result === 'close') {
    await act(async () => socket.dispatchEvent(new Event('close')));
    expect(onOpenRoom).not.toHaveBeenCalled();
    expect(find('.MessengerChatRoom__InputField').value).toBe('첫 메시지');
    expect(reasons()).toContain('draft');
  } else {
    const { client_message_id } = JSON.parse(socket.send.mock.calls[0][0]);
    const message = { message_id: 12, room_id: 10, sender_id: 7, content: '첫 메시지', attachments: [], client_message_id };
    await act(async () => window.dispatchEvent(new CustomEvent('chat:ws_message', {
      detail: { type: 'new_message', room_id: 10, message },
    })));
    expect(onOpenRoom).toHaveBeenCalledWith(10);
  }
  expect(socket.send).toHaveBeenCalledOnce();
  expect(reasons()).not.toContain('saving');
});

it('업로드 실패가 빈 초안으로 처리되지 않고 직접 재시도해 보내면 해제된다', async () => {
  axios.post.mockResolvedValueOnce(rejected).mockResolvedValueOnce({ data: { status: true, url: '/a', file_name: 'private.txt' } });
  const wsRef = { current: { readyState: WebSocket.OPEN, chatReadyUserId: 7 } };
  await render(<MessengerComposer wsRef={wsRef} roomId={24} members={[]} onSubmit={async () => true} />);
  await attach();
  expect(reasons()).toContain('failed');
  await attach();
  expect(getUpdateBlockers()).toEqual([{ reason: 'chat', roomId: 24 }]);
  await click('.MessengerChatRoom__SendBtn');
  expect(reasons()).toEqual([]);
});

it.each([
  ['/branches', CreateBranch, '.CreateBranch__CloseBtn'],
  ['/canvases', CreateCanvas, '.CreateCanvas__Backdrop'],
  ['/scrum', CreateScrumBoard, '.CreateTrack__Close'],
  ['/tracks', CreateTrack, '.CreateTrack__Backdrop'],
])('%s 생성 중 모달을 닫아도 응답까지 기다린다', async (url, Modal, close) => {
  const create = Promise.withResolvers();
  axios.post.mockReturnValueOnce(create.promise);
  function Page() {
    const [open, setOpen] = useState(true);
    return open && <Modal onClose={() => setOpen(false)} onCreated={() => setOpen(false)} />;
  }
  await render(<Page />);
  await input(find('input'), 'Name');
  const key = find('input[class*="__Input--key"]');
  if (key) await input(key, 'KEY');
  await click('button[type=submit]');
  expect(axios.post).toHaveBeenCalledWith(url, expect.any(Object));
  await click(close);
  expect(find('form')).toBeNull();
  expect(reasons()).toContain('saving');
  await act(async () => create.resolve(ok));
  expect(reasons()).toEqual([]);
});

it('트랙 모양을 바꾼 뒤 저장이 거절되면 다시 저장하거나 취소할 때까지 기다린다', async () => {
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  const popover = isOpen => <EntityAppearancePopover isOpen={isOpen} entityType="track" entityId={3} />;
  await render(popover(true));
  await click('.EntityAppearancePopover__BtnPrimary');
  expect(reasons()).toContain('saving');
  await act(async () => patch.resolve(rejected));
  expect(reasons()).toContain('failed');
  await render(popover(false));
  expect(reasons()).toEqual([]);
});

it('사이드바 이름 편집을 취소하면 요청 없이 해제하고, 저장할 때는 응답까지 기다린다', async () => {
  const patch = Promise.withResolvers();
  const save = vi.fn(() => patch.promise);
  function Sidebar() {
    const name = useInlineRename(save);
    return name.editingId ? <input {...name.inputProps} /> : <button onClick={() => name.start(1, 'A')} />;
  }
  await render(<Sidebar />);
  await click('button');
  expect(reasons()).toContain('editing');
  await act(async () => { find('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(save).not.toHaveBeenCalled();
  expect(reasons()).toEqual([]);
  await click('button');
  await input(find('input'), 'B');
  await act(async () => { find('input').blur(); });
  expect(reasons()).toContain('saving');
  await act(async () => patch.resolve(ok));
  expect(reasons()).toEqual([]);
});

it.each([['거절', rejected], ['통신 오류', undefined]])('사이드바 이름 저장 %s 시 초안을 유지해 재시도하거나 취소할 수 있다', async (_, response) => {
  const patch = Promise.withResolvers();
  const save = vi.fn().mockReturnValueOnce(patch.promise).mockResolvedValueOnce(ok).mockResolvedValue(response);
  function Sidebar() {
    const name = useInlineRename(save);
    return name.editingId ? <input {...name.inputProps} /> : <button onClick={() => name.start(1, 'A')} />;
  }
  await render(<Sidebar />);
  await click('button');
  await input(find('input'), '새 이름');
  const editor = find('input');
  await enter(editor);
  await act(async () => editor.blur());
  expect(save).toHaveBeenCalledOnce();
  await act(async () => patch.resolve(response));
  expect(find('input')?.value).toBe('새 이름');
  expect(reasons()).toEqual(['editing']);
  await enter(find('input'));
  expect(find('input')).toBeNull();
  expect(reasons()).toEqual([]);
  await click('button');
  await enter(find('input'));
  await act(async () => { find('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(reasons()).toEqual([]);
  expect(save).toHaveBeenCalledTimes(3);
});

it('이전 항목의 이름 저장이 늦게 끝나도 새 편집을 닫지 않는다', async () => {
  const patch = Promise.withResolvers();
  function Sidebar() {
    const name = useInlineRename(() => patch.promise);
    return <><button onClick={() => name.start(1, 'A')} /><button id="other" onClick={() => name.start(2, 'B')} />
      {name.editingId && <input {...name.inputProps} />}</>;
  }
  await render(<Sidebar />);
  await click('button');
  await enter(find('input'));
  await click('#other');
  await act(async () => patch.resolve(ok));
  expect(find('input').value).toBe('B');
  expect(reasons()).toEqual(['editing']);
});

it.each(['TaskDetailPanel', 'TaskFullPage'])('%s 제목 편집을 끝내도 저장 거절을 보류하고 재저장하면 해제한다', async view => {
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  await render(view === 'TaskDetailPanel'
    ? <TaskDetailPanel branchId={3} taskSummary={{ task_id: 7 }} />
    : <TaskFullPage />);
  expect(reasons()).toEqual([]);
  const rename = async () => {
    await click('.' + view + '__Title');
    expect(reasons()).toContain('editing');
    const title = find('.' + view + '__TitleInput');
    await input(title, 'After');
    await act(async () => { title.blur(); });
  };
  await rename();
  expect(reasons()).toContain('saving');
  await act(async () => patch.resolve(rejected));
  expect(reasons()).toContain('failed');
  await rename();
  expect(reasons()).toEqual([]);
});

it.each(['TaskDetailPanel', 'TaskFullPage'])('%s 라벨 생성부터 목록 조회와 태스크 연결까지 기다리고 실패 후 재연결하면 해제한다', async view => {
  const create = Promise.withResolvers();
  const options = Promise.withResolvers();
  const assign = Promise.withResolvers();
  await render(view === 'TaskDetailPanel'
    ? <TaskDetailPanel branchId={3} taskSummary={{ task_id: 7 }} />
    : <TaskFullPage />);
  axios.post.mockReturnValueOnce(create.promise);
  axios.get.mockImplementation(async url => url === '/branches/3/labels' ? options.promise : rejected);
  axios.patch.mockReturnValueOnce(assign.promise);
  const label = find('.LabelTagInput__Input');
  await input(label, 'new-label');
  await enter(label);
  expect(label.value).toBe('');
  expect(axios.post).toHaveBeenCalledWith('/branches/3/labels', expect.objectContaining({ label_name: 'new-label' }));
  expect(reasons()).toContain('saving');
  await act(async () => create.resolve({ data: { status: true, label_id: 99 } }));
  expect(axios.patch).not.toHaveBeenCalled();
  expect(reasons()).toContain('saving');
  await act(async () => options.resolve({ data: { status: true, labels: [{ label_id: 99, label_name: 'new-label' }] } }));
  expect(axios.patch).toHaveBeenCalledWith('/branches/3/tasks/7', { label_ids: [99] });
  expect(reasons()).toContain('saving');
  await act(async () => assign.resolve(rejected));
  expect(reasons()).toContain('failed');
  await input(label, 'new-label');
  await enter(label);
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(axios.patch).toHaveBeenCalledTimes(2);
  expect(reasons()).toEqual([]);
});

it('PR 주소를 입력한 뒤 포커스를 잃어도 보류하고, 패널을 닫아도 연결 응답까지 기다린다', async () => {
  const link = Promise.withResolvers();
  axios.post.mockResolvedValueOnce(rejected).mockReturnValueOnce(link.promise);
  await render(<TaskDetailPanel branchId={3} taskSummary={{ task_id: 7 }} />);
  await click('.TaskGithubRefSection__AddBtn');
  const url = find('.TaskGithubRefSection__Input');
  await input(url, 'https://github.com/org/repo/pull/1');
  await act(async () => { url.blur(); });
  expect(reasons()).toContain('draft');
  expect(axios.post).not.toHaveBeenCalled();
  await click('.TaskGithubRefSection__SubmitBtn');
  expect(reasons()).toContain('failed');
  await click('.TaskGithubRefSection__SubmitBtn');
  await render(null);
  expect(reasons()).toEqual(['saving']);
  await act(async () => link.resolve(ok));
  expect(reasons()).toEqual([]);
});

it('스크럼 위 태스크 패널의 원문 댓글과 닫힌 패널의 PATCH가 각각 보류된다', async () => {
  function Scrum() {
    const [open, setOpen] = useState(true);
    return <main>{open && <TaskDetailPanel branchId={3} taskSummary={{ task_id: 7 }} onClose={() => setOpen(false)} />}</main>;
  }
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  await render(<Scrum />);
  await click('.CommentEditor__RawToggle');
  await input(find('.CommentEditor textarea'), '한글 원문');
  expect(reasons()).toContain('comment');
  expect(axios.post).not.toHaveBeenCalled();
  await click('.TaskDetailPanel__Title');
  await input(find('.TaskDetailPanel__TitleInput'), 'After');
  await act(async () => { find('.TaskDetailPanel__TitleInput').blur(); });
  expect(reasons()).toContain('saving');
  await input(find('.CommentEditor textarea'), '');
  expect(reasons()).not.toContain('comment');
  await click('.TaskDetailPanel__CloseBtn');
  expect(reasons()).toContain('saving');
  await act(async () => patch.resolve(ok));
  expect(reasons()).toEqual([]);
});

it('트랙에 연달아 놓은 카드가 대기열에 들어간 순간부터 마지막 재조회까지 전환을 보류한다', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const refresh = Promise.withResolvers();
  axios.post.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await render(<TrackDetail />);
  act(() => find('#drop').click());
  expect(reasons()).toContain('saving');
  await click('#drop');
  expect(axios.post).toHaveBeenCalledTimes(1);
  await act(async () => first.resolve(ok));
  expect(axios.post).toHaveBeenCalledTimes(2);
  expect(reasons()).toContain('saving');
  axios.get.mockReturnValueOnce(refresh.promise);
  await act(async () => second.resolve(ok));
  expect(reasons()).toContain('saving');
  await act(async () => refresh.resolve({ data: { status: true, items: [] } }));
  expect(reasons()).toEqual([]);
});

it('트랙 위치 변경 500ms 예약과 각 저장 요청이 모두 끝나야 해제한다', async () => {
  vi.useFakeTimers();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await render(<TrackDetail />);
  expect(find('[data-update-screen=track]')).toBeTruthy();
  await click('#move');
  const tick = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(499);
  expect(axios.patch).not.toHaveBeenCalled();
  expect(reasons()).toContain('saving');
  await tick(1);
  expect(axios.patch).toHaveBeenCalledTimes(1);
  expect(reasons()).toContain('saving');
  await click('#move');
  await tick(500);
  await act(async () => second.resolve(rejected));
  expect(reasons()).toContain('failed');
  await act(async () => first.resolve(ok));
  expect(reasons()).toContain('failed');
  await click('#move');
  await tick(500);
  expect(reasons()).toEqual([]);
});

async function renderForUpdate(messenger) {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const reload = vi.fn();
  const recheck = vi.fn(async () => ({ status: 'ready', buildId: 'b' }));
  const route = { ...router, pathname: '/branch/[id]/task/[taskId]', events: { on() {}, off() {} } };
  function Page() {
    useUpdateTransition({ router: route, userId: 7, current: 'a', target: 'b', recheck, reload, mandatory: false });
    return <><TaskFullPage />{messenger}</>;
  }
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(7000); });
  await render(<Page />);
  return { tick, reload };
}

it('메신저에서 Enter로 전송한 뒤 빈 입력칸에 포커스가 남아 있어도 다시 연다', async () => {
  const onSubmit = vi.fn(async () => true);
  const { tick, reload } = await renderForUpdate(<MessengerComposer roomId={42} members={[]} onSubmit={onSubmit} />);
  const message = find('.MessengerChatRoom__InputField');
  await act(async () => { message.focus(); });
  await input(message, '전송');
  await tick();
  expect(reload).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
  await enter(message);
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(message.value).toBe('');
  expect(document.activeElement).toBe(message);
  await tick();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('한글 입력 중, 포커스를 잃은 댓글과 다른 방의 초안을 모두 비우기 전에는 전환·제출이 없다', async () => {
  const { tick, reload } = await renderForUpdate();
  const editor = find('.CommentEditor .ProseMirror').editor;
  await act(async () => { window.dispatchEvent(new Event('compositionstart')); });
  await tick();
  expect(reload).not.toHaveBeenCalled();
  await act(async () => {
    editor.commands.setContent('<p>초안</p>');
    window.dispatchEvent(new Event('compositionend'));
  });
  await tick();
  expect(reload).not.toHaveBeenCalled();
  await act(async () => {
    saveRoomDraft('7:20', { input: '메시지', pendingFiles: [] });
    editor.commands.clearContent();
  });
  await tick();
  expect(reload).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
  await act(async () => saveRoomDraft('7:20', { input: '', pendingFiles: [] }));
  await tick();
  expect(reload).toHaveBeenCalledTimes(1);
});
