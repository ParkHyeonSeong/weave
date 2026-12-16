// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { axios } from './_axios';
import './i18n';
import { getUpdateBlockers } from './updateSafety';
import { buildSendMessage, saveRoomDraft, sendAndConfirmMessage } from './messengerCompose';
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
  axios: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  getBaseURL: () => '', getWsBaseURL: () => '', refreshAccessToken: async () => null,
}));
vi.mock('next/router', () => ({ useRouter: () => router }));
vi.mock('@/components/Track/SourcePicker/SourcePickerSidebar', () => ({
  default: ({ onUnparticipateBranch }) => (
    <button id="remove-branch" onClick={() => onUnparticipateBranch(8, 'Alpha')} />
  ),
}));
vi.mock('@/components/Track/Flow/TrackFlowCanvas', () => ({
  default: ({ onItemPositionChange, onSourceDrop, onItemDelete }) => (
    <>
      <button id="move" onClick={() => onItemPositionChange(4, { x: 30, y: 50 })} />
      <button id="move-next" onClick={() => onItemPositionChange(4, { x: 41, y: 60 })} />
      <button id="move-other" onClick={() => onItemPositionChange(6, { x: 70, y: 90 })} />
      <button id="delete-item" onClick={() => onItemDelete(4)} />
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
const attach = (name = 'private.txt') => act(async () => {
  const file = find('input[type=file]');
  Object.defineProperty(file, 'files', { configurable: true, value: [new File(['x'], name, { type: 'text/plain' })] });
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
    if (url === '/tracks/3/items') return { data: { status: true, items: [{ item_id: 4, title: 'First' }, { item_id: 6, title: 'Second' }] } };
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

it('첨부 거절 시 실패한 파일과 원인을 알리고 빈 작성창은 해제한다. 다시 선택한 첨부는 전송까지 보호한다', async () => {
  axios.post.mockResolvedValueOnce({ data: { status: false, code: 'FILE_TOO_LARGE' } })
    .mockResolvedValueOnce({ data: { status: true, url: '/a', file_name: 'private.txt' } });
  const wsRef = { current: { readyState: WebSocket.OPEN, chatReadyUserId: 7 } };
  const onSubmit = vi.fn(async () => true);
  const toast = vi.fn();
  window.addEventListener('toast', toast, { once: true });
  await render(<MessengerComposer wsRef={wsRef} roomId={24} members={[]} onSubmit={onSubmit} />);
  await attach();
  expect(find('.MessengerChatRoom__PendingFile')).toBeNull();
  expect(reasons()).toEqual([]);
  const { message, type } = toast.mock.calls[0][0].detail;
  expect(type).toBe('error');
  expect(message).toContain('private.txt');
  expect(message).toContain('size limit');
  expect(message).toMatch(/choose|select/i);
  await attach();
  expect(getUpdateBlockers()).toEqual([{ reason: 'chat', roomId: 24 }]);
  expect(onSubmit).not.toHaveBeenCalled();
  await click('.MessengerChatRoom__SendBtn');
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(reasons()).toEqual([]);
});

it.each(['본문', '다른 첨부'])('업로드 통신 실패 뒤 남은 %s만 보호하고 방을 다시 열어도 전송할 수 있다', async mode => {
  const wsRef = { current: { readyState: WebSocket.OPEN, chatReadyUserId: 7 } };
  const onSubmit = vi.fn(async () => true);
  const composer = <MessengerComposer wsRef={wsRef} roomId={25} members={[]} onSubmit={onSubmit} />;
  await render(composer);
  const upload = Promise.withResolvers();
  axios.post.mockReturnValueOnce(upload.promise);
  await attach('failed.txt');
  if (mode === '본문') {
    await input(find('.MessengerChatRoom__InputField'), '남을 문장');
  } else {
    axios.post.mockResolvedValueOnce({ data: { status: true, url: '/b', file_name: 'keep.txt' } });
    await attach('keep.txt');
  }
  expect(reasons()).toContain('upload');
  await act(async () => upload.reject(new Error('offline')));
  expect(getUpdateBlockers()).toEqual([{ reason: 'chat', roomId: 25 }]);
  expect(document.body.textContent).not.toContain('failed.txt');
  await render(null);
  expect(getUpdateBlockers()).toEqual([{ reason: 'chat', roomId: 25 }]);
  await render(composer);
  expect(onSubmit).not.toHaveBeenCalled();
  await click('.MessengerChatRoom__SendBtn');
  expect(onSubmit.mock.calls[0][0]).toMatchObject(mode === '본문'
    ? { content: '남을 문장', attachments: [] }
    : { content: '', attachments: [{ file_name: 'keep.txt' }] });
  expect(reasons()).toEqual([]);
});

it.each(['진행률', '성공', '실패', '실패 후 재전송'])('삭제한 첨부의 늦은 응답이 본문 전송 확인을 무효화하지 않는다 (%s)', async result => {
  vi.useFakeTimers();
  const socket = Object.assign(new EventTarget(), { readyState: WebSocket.OPEN, chatReadyUserId: 7, send: vi.fn() });
  const upload = Promise.withResolvers();
  axios.post.mockReturnValueOnce(upload.promise);
  const send = (payload, attempt) => sendAndConfirmMessage(socket, 7, buildSendMessage(27, payload, payload.attachments), attempt);
  await render(<MessengerComposer wsRef={{ current: socket }} roomId={27} members={[]} onSubmit={send} />);
  const field = find('.MessengerChatRoom__InputField');
  await input(field, '본문만');
  await attach();
  await click('.MessengerChatRoom__PendingRemove');
  await click('.MessengerChatRoom__SendBtn');
  const { client_message_id, attachments } = JSON.parse(socket.send.mock.calls[0][0]);
  expect(attachments).toBeUndefined();
  const toast = vi.fn();
  window.addEventListener('toast', toast);
  if (result === '진행률') {
    await act(async () => axios.post.mock.calls[0][2].onUploadProgress({ loaded: 1, total: 2 }));
  } else {
    await act(async () => upload.resolve(result === '성공' ? ok : rejected));
  }
  if (result === '실패 후 재전송') {
    await act(async () => vi.advanceTimersByTimeAsync(5001));
    await click('.MessengerChatRoom__SendBtn');
    expect(JSON.parse(socket.send.mock.calls[1][0]).client_message_id).toBe(client_message_id);
  }
  const message = { message_id: 1, room_id: 27, sender_id: 7, content: '본문만', client_message_id };
  await act(async () => window.dispatchEvent(new CustomEvent('chat:ws_message', {
    detail: { type: 'new_message', room_id: 27, message },
  })));
  if (result === '진행률') await act(async () => upload.resolve(ok));
  window.removeEventListener('toast', toast);
  expect(field.value).toBe('');
  expect(toast).not.toHaveBeenCalled();
  expect(reasons()).toEqual([]);
});

it.each(['방 닫기', '계정 전환'])('업로드 중 %s 후 이전 첨부 실패 안내를 표시하지 않는다', async action => {
  const upload = Promise.withResolvers();
  axios.post.mockReturnValueOnce(upload.promise);
  const wsRef = { current: { readyState: WebSocket.OPEN, chatReadyUserId: 7 } };
  await render(<MessengerComposer wsRef={wsRef} roomId={26} members={[]} />);
  await attach();
  if (action === '방 닫기') await render(null);
  else sessionStorage.setItem('profile', JSON.stringify({ user_id: 8 }));
  const toast = vi.fn();
  window.addEventListener('toast', toast);
  await act(async () => upload.resolve(rejected));
  window.removeEventListener('toast', toast);
  expect(toast).not.toHaveBeenCalled();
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

const taskViews = [
  ['TaskDetailPanel', <TaskDetailPanel branchId={3} taskSummary={{ task_id: 7 }} />],
  ['TaskFullPage', <TaskFullPage />],
];

it.each(taskViews)('%s 제목이 거절되면 입력을 유지하고 다시 저장한 뒤 편집을 끝낸다', async (view, page) => {
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  await render(page);
  expect(reasons()).toEqual([]);
  await click('.' + view + '__Title');
  expect(reasons()).toContain('editing');
  const title = find('.' + view + '__TitleInput');
  await input(title, 'After');
  await enter(title);
  await act(async () => { title.blur(); });
  expect(axios.patch).toHaveBeenCalledTimes(1);
  expect(reasons()).toContain('saving');
  await act(async () => patch.resolve(rejected));
  expect(find('.' + view + '__TitleInput')?.value).toBe('After');
  expect(reasons()).toContain('failed');
  await click('.TaskSaveRecovery__Retry');
  expect(axios.patch).toHaveBeenCalledTimes(2);
  expect(axios.patch).toHaveBeenLastCalledWith('/branches/3/tasks/7', { title: 'After' });
  expect(find('.' + view + '__TitleInput')).toBeNull();
  expect(reasons()).toEqual([]);
});

it.each(taskViews)('%s 제목 저장 중 새 입력을 유지하고 실패한 변경을 취소할 수 있다', async (view, page) => {
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise).mockResolvedValueOnce(rejected);
  await render(page);
  await click('.' + view + '__Title');
  const title = find('.' + view + '__TitleInput');
  await input(title, 'First');
  await enter(title);
  await act(async () => title.focus());
  await input(title, 'Later');
  await act(async () => patch.resolve(ok));
  expect(find('.' + view + '__TitleInput')?.value).toBe('Later');
  await act(async () => title.blur());
  expect(axios.patch).toHaveBeenLastCalledWith('/branches/3/tasks/7', { title: 'Later' });
  await click('.TaskSaveRecovery__Cancel');
  expect(find('.' + view + '__Title').textContent).toBe('Before');
  expect(reasons()).toEqual([]);
});

it.each(taskViews)('%s 설명을 저장하지 못하면 내용과 편집기를 유지하고 다시 저장한다', async (view, page) => {
  await render(page);
  await click('.' + view + '__DescText');
  const content = find('.TaskDescEditor .tiptap');
  axios.patch.mockResolvedValueOnce(rejected);
  await act(async () => {
    content.editor.view.focus();
    content.editor.commands.setContent('<p>한글 설명</p>');
    content.blur();
  });
  expect(axios.patch).toHaveBeenCalledTimes(1);
  expect(find('.TaskDescEditor .tiptap')).toBe(content);
  expect(content.textContent).toBe('한글 설명');
  expect(reasons()).toContain('failed');
  await click('.TaskSaveRecovery__Retry');
  expect(axios.patch).toHaveBeenCalledTimes(2);
  expect(axios.patch).toHaveBeenLastCalledWith('/branches/3/tasks/7', { description: '<p>한글 설명</p>' });
  expect(find('.TaskDescEditor')).toBeNull();
  expect(reasons()).toEqual([]);
});

it.each(taskViews)('%s 서버 확인도 실패하면 다시 조회만 하고 실패한 제목은 직접 취소할 때까지 유지한다', async (view, page) => {
  await render(page);
  await click('.' + view + '__Title');
  const title = find('.' + view + '__TitleInput');
  await input(title, '확인 필요');
  axios.patch.mockRejectedValueOnce(new Error('offline'));
  axios.get.mockRejectedValueOnce(new Error('offline'));
  await act(async () => title.blur());
  expect(find('.TaskSaveRecovery__Recheck')).toBeTruthy();
  await click('.TaskSaveRecovery__Recheck');
  expect(find('.TaskSaveRecovery__Recheck')).toBeNull();
  expect(axios.patch).toHaveBeenCalledTimes(1);
  expect(find('.' + view + '__TitleInput').value).toEqual('확인 필요');
  expect(reasons()).toContain('failed');
  await click('.TaskSaveRecovery__Cancel');
  expect(reasons()).toEqual([]);
});

it('제목 응답이 끊긴 뒤 직접 확인한 서버 값이 입력과 같으면 쓰기 없이 편집을 마친다', async () => {
  await render(<TaskFullPage />);
  await click('.TaskFullPage__Title');
  const title = find('.TaskFullPage__TitleInput');
  await input(title, '저장된 제목');
  axios.patch.mockRejectedValueOnce(new Error('offline'));
  axios.get.mockRejectedValueOnce(new Error('offline'));
  await act(async () => title.blur());
  axios.get.mockResolvedValueOnce({ data: { status: true, task: {
    task_id: 7, branch_id: 3, title: '저장된 제목', task_type: 'task', status: 'todo', labels: [], subtasks: [],
  } } });
  await click('.TaskSaveRecovery__Recheck');
  expect(axios.patch).toHaveBeenCalledTimes(1);
  expect(find('.TaskFullPage__Title')?.textContent).toBe('저장된 제목');
  expect(reasons()).toEqual([]);
});

it('응답을 기다리다 제목을 여러 번 바꾸면 마지막 입력을 이어 저장한다', async () => {
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  await render(<TaskFullPage />);
  await click('.TaskFullPage__Title');
  const title = find('.TaskFullPage__TitleInput');
  for (const text of ['초안', '수정 중', '마지막 제목']) {
    await act(async () => title.focus());
    await input(title, text);
    await enter(title);
  }
  expect(axios.patch).toHaveBeenCalledTimes(1);
  await act(async () => patch.resolve(ok));
  expect(axios.patch.mock.calls.map(([, body]) => body.title)).toEqual(['초안', '마지막 제목']);
  expect(reasons()).toEqual([]);
});

it.each(['title', 'description', 'custom'])('%s 저장 대기 중 다시 제출하고 패널을 닫아도 마지막 입력까지 저장하고 전환한다', async field => {
  const first = Promise.withResolvers();
  const last = Promise.withResolvers();
  const server = { task_id: 7, title: 'Before', task_type: 'task', status: 'todo', labels: [], subtasks: [] };
  axios.get.mockImplementation(async url => {
    if (url === '/branches/3/tasks/7') return { data: { status: true, task: { ...server } } };
    if (url.endsWith('/task-types')) return { data: { status: true, task_types: [{ type_key: 'task', type_id: 2 }] } };
    if (url.endsWith('/custom-fields')) return { data: { status: true, fields: [{ field_type: 'text', field_name: 'Note', custom_field_id: 42 }] } };
    return rejected;
  });
  axios.patch.mockImplementation(async (url, body) => {
    await (axios.patch.mock.calls.length === 1 ? first.promise : last.promise);
    if (url.endsWith('/custom-fields')) server.custom_fields = { [body.field_id]: body.value };
    else Object.assign(server, body);
    return ok;
  });
  const page = <TaskDetailPanel branchId={3} taskSummary={{ task_id: 7 }} />;
  await render(page);
  if (field !== 'custom') await click(field === 'title' ? '.TaskDetailPanel__Title' : '.TaskDetailPanel__DescText');
  for (const text of ['초안', '최종 입력']) {
    if (field === 'description') {
      const content = find('.TaskDescEditor .tiptap');
      await act(async () => {
        content.editor.view.focus();
        content.editor.commands.setContent('<p>' + text + '</p>');
        content.blur();
      });
    } else {
      const el = find(field === 'title' ? '.TaskDetailPanel__TitleInput' : 'input[placeholder="Note"]');
      await act(async () => el.focus());
      await input(el, text);
      await enter(el);
    }
  }
  await render(null);
  expect(axios.patch).toHaveBeenCalledTimes(1);
  const duringHandoff = [];
  const observe = () => duringHandoff.push(reasons());
  window.addEventListener('weave:update-safety', observe);
  try { await act(async () => first.resolve()); }
  finally { window.removeEventListener('weave:update-safety', observe); }
  expect(axios.patch).toHaveBeenCalledTimes(2);
  expect(duringHandoff.every(snapshot => snapshot.includes('saving'))).toBe(true);
  expect(reasons()).toContain('saving');
  await act(async () => last.resolve());
  expect(reasons()).toEqual([]);
  await render(page);
  const text = field === 'custom' ? find('input[placeholder="Note"]').value
    : find(field === 'title' ? '.TaskDetailPanel__Title' : '.TaskDetailPanel__DescText').textContent;
  expect(text).toBe('최종 입력');
});

it.each(['switch', 'logout'])('대기 중인 저장은 원래 계정과 태스크에만 적용한다 (%s)', async action => {
  const first = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(first.promise);
  await render(<TaskDetailPanel branchId={3} taskSummary={{ task_id: 7 }} />);
  await click('.TaskDetailPanel__Title');
  const el = find('.TaskDetailPanel__TitleInput');
  for (const text of ['초안', '마지막']) {
    await act(async () => el.focus());
    await input(el, text);
    await enter(el);
  }
  if (action === 'logout') {
    await render(null);
    sessionStorage.removeItem('profile');
  } else {
    axios.get.mockImplementation(async url => url === '/branches/3/tasks/8'
      ? { data: { status: true, task: { task_id: 8, title: '다른 태스크', labels: [], subtasks: [] } } }
      : rejected);
    await render(<TaskDetailPanel branchId={3} taskSummary={{ task_id: 8 }} />);
  }
  await act(async () => first.resolve(ok));
  if (action === 'switch') {
    expect(axios.patch).toHaveBeenLastCalledWith('/branches/3/tasks/7', { title: '마지막' });
    expect(find('.TaskDetailPanel__Title').textContent).toBe('다른 태스크');
  } else {
    expect(axios.patch).toHaveBeenCalledTimes(1);
  }
  expect(reasons()).toEqual([]);
});

it('같은 제목으로 돌아온 재입력을 저장 성공으로 오인하지 않는다', async () => {
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  await render(<TaskFullPage />);
  await click('.TaskFullPage__Title');
  const title = find('.TaskFullPage__TitleInput');
  await input(title, '거절될 제목');
  await enter(title);
  await act(async () => title.focus());
  await input(title, '거절될 제목1');
  await input(title, '거절될 제목');
  await enter(title);
  await act(async () => patch.resolve(rejected));
  expect(find('.TaskFullPage__TitleInput')?.value).toBe('거절될 제목');
  expect(reasons()).toContain('failed');
  expect(axios.patch).toHaveBeenCalledTimes(1);
});

it('연속 제출이 모두 거절되고 마지막 조회가 실패해도 취소하면 마지막 서버 확인값으로 돌아간다', async () => {
  const first = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(first.promise).mockResolvedValueOnce(rejected);
  await render(<TaskFullPage />);
  await click('.TaskFullPage__Title');
  const title = find('.TaskFullPage__TitleInput');
  for (const text of ['first', 'second']) {
    await act(async () => title.focus());
    await input(title, text);
    await enter(title);
  }
  axios.get.mockResolvedValueOnce({ data: { status: true, task: {
    task_id: 7, branch_id: 3, title: 'Before', task_type: 'task', status: 'todo', labels: [], subtasks: [],
  } } }).mockRejectedValueOnce(new Error('offline'));
  await act(async () => first.resolve(rejected));
  expect(axios.patch).toHaveBeenCalledTimes(2);
  expect(find('.TaskFullPage__TitleInput').value).toBe('second');
  await click('.TaskSaveRecovery__Cancel');
  expect(find('.TaskFullPage__Title').textContent).toBe('Before');
  expect(reasons()).toEqual([]);
});

it('새 라벨 생성 응답을 놓치면 목록까지 확인한 뒤 이미 만들어진 라벨만 연결한다', async () => {
  await render(<TaskFullPage />);
  const label = find('.LabelTagInput__Input');
  axios.post.mockRejectedValueOnce(new Error('response lost'));
  const get = axios.get.getMockImplementation();
  let listReady = false;
  axios.get.mockImplementation(async url => {
    if (url === '/branches/3/labels') {
      if (!listReady) throw new Error('offline');
      return { data: { status: true, labels: [{ label_id: 99, label_name: 'created' }] } };
    }
    return get(url);
  });
  await input(label, 'created');
  await enter(label);
  expect(find('.TaskSaveRecovery__Recheck')).toBeTruthy();
  await click('.TaskSaveRecovery__Recheck');
  expect(reasons()).toContain('failed');
  listReady = true;
  await click('.TaskSaveRecovery__Recheck');
  expect(reasons()).toEqual([]);
  expect(axios.patch).not.toHaveBeenCalled();
  await input(label, 'created');
  await enter(label);
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(axios.patch).toHaveBeenCalledWith('/branches/3/tasks/7', { label_ids: [99] });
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
  expect(reasons()).toEqual([]);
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

it('다른 카드가 저장돼도 실패한 카드의 최신 좌표만 다시 저장한다', async () => {
  vi.useFakeTimers();
  const retry = Promise.withResolvers();
  axios.patch.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(ok).mockReturnValueOnce(retry.promise);
  await render(<TrackDetail />);
  await click('#move');
  await click('#move-next');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  await click('#move-other');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(reasons()).toContain('failed');
  expect(find('.Track__PositionError')?.textContent).toContain('First');
  await click('.Track__PositionError button');
  expect(axios.patch).toHaveBeenLastCalledWith('/tracks/3/items/positions', {
    positions: [{ item_id: 4, position_x: 41, position_y: 60 }],
  });
  expect(reasons()).toContain('saving');
  await act(async () => retry.resolve(ok));
  expect(reasons()).toEqual([]);
  expect(find('.Track__PositionError')).toBeNull();
});

it('위치 저장 실패 후 카드를 삭제하면 그 좌표를 재전송하지 않는다', async () => {
  vi.useFakeTimers();
  axios.patch.mockResolvedValueOnce(rejected);
  axios.delete.mockResolvedValueOnce(ok);
  await render(<TrackDetail />);
  await click('#move');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(reasons()).toContain('failed');
  await click('#delete-item');
  expect(axios.delete).toHaveBeenCalledWith('/tracks/3/items/4');
  expect(reasons()).toEqual([]);
  expect(find('.Track__PositionError')).toBeNull();
});

it.each([
  ['일반', { item_id: 4, branch_id: 8, title: 'First' }],
  ['접근 제한', { item_id: 4, restricted: true, restricted_hint: 'Alpha' }],
])('트랙에서 브랜치 참여를 해제하면 삭제된 %s 카드의 대기 중인 재시도를 보내지 않는다', async (_, first) => {
  vi.useFakeTimers();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const second = { item_id: 6, branch_id: 9, title: 'Second' };
  let items = [first, second];
  const get = axios.get.getMockImplementation();
  axios.get.mockImplementation(async url => url === '/tracks/3/items' ? { data: { status: true, items } } : get(url));
  const saving = Promise.withResolvers();
  axios.patch.mockResolvedValueOnce(rejected).mockReturnValueOnce(saving.promise);
  axios.delete.mockImplementationOnce(async () => {
    items = [second];
    return ok;
  });
  await render(<TrackDetail />);
  await click('#move');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  await click('#move-other');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  await click('.Track__PositionError button');
  await click('#remove-branch');
  expect(axios.delete).toHaveBeenCalledWith('/tracks/3/branches/8');
  expect(reasons()).toContain('saving');
  await act(async () => saving.resolve(ok));
  expect(axios.patch).toHaveBeenCalledTimes(2);
  expect(reasons()).toEqual([]);
  expect(find('.Track__PositionError')).toBeNull();
});

it('트랙에서 삭제가 거절된 카드의 실패는 다른 카드의 재시도로 해제되지 않는다', async () => {
  vi.useFakeTimers();
  const deletion = Promise.withResolvers();
  axios.patch.mockResolvedValueOnce(rejected);
  axios.delete.mockReturnValueOnce(deletion.promise);
  await render(<TrackDetail />);
  await click('#move');
  await click('#move-other');
  await act(async () => vi.advanceTimersByTimeAsync(500));
  await click('#delete-item');
  await click('.Track__PositionError button');
  expect(axios.patch).toHaveBeenLastCalledWith('/tracks/3/items/positions', {
    positions: [{ item_id: 6, position_x: 70, position_y: 90 }],
  });
  await act(async () => deletion.resolve(rejected));
  expect(find('.Track__PositionError')?.textContent).toContain('First');
  expect(reasons()).toContain('failed');
});

it('트랙 재시도 중 다시 옮긴 좌표는 이전 요청을 기다린 뒤 최신 값만 저장한다', async () => {
  vi.useFakeTimers();
  const retry = Promise.withResolvers();
  const tick = () => act(async () => vi.advanceTimersByTimeAsync(500));
  const saved = [];
  axios.patch.mockResolvedValueOnce(rejected).mockImplementation(async (_, { positions }) => {
    if (positions[0].position_x === 30) await retry.promise;
    saved.push(positions[0].position_x);
    return ok;
  });
  await render(<TrackDetail />);
  await click('#move');
  await tick();
  await click('.Track__PositionError button');
  await click('#move-next');
  await tick();
  expect(reasons()).toContain('saving');
  await act(async () => retry.resolve());
  expect(saved).toEqual([30, 41]);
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
  expect(axios.patch).toHaveBeenCalledTimes(1);
  await act(async () => first.resolve(ok));
  expect(axios.patch).toHaveBeenCalledTimes(2);
  expect(reasons()).toContain('saving');
  await act(async () => second.resolve(rejected));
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
