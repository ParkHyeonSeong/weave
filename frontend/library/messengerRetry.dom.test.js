// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { axios } from './_axios';
import './i18n';
import { getUpdateBlockers } from './updateSafety';
import Layout from '@/components/Layout/Layout';

vi.mock('next/router', () => ({ useRouter: () => ({ pathname: '/', asPath: '/', query: {}, push() {} }) }));
vi.mock('@/library/_axios', () => ({
  axios: { get: vi.fn(), post: vi.fn() },
  getWsBaseURL: () => 'ws://weave.test', getBaseURL: () => '', refreshAccessToken: async () => {},
}));
vi.mock('@/library/pushSubscription', () => ({ subscribeToPush() {} }));
vi.mock('@/components/Layout/Header', () => ({ default: () => null }));
vi.mock('@/components/Layout/Sidebar', () => ({ default: () => null }));
vi.mock('@/components/Layout/Footer', () => ({ default: () => null }));
vi.mock('@/components/modal/CreateBranch', () => ({ default: () => null }));
vi.mock('@/components/modal/CreateCanvas', () => ({ default: () => null }));
vi.mock('@/components/modal/CreateTrack', () => ({ default: () => null }));
vi.mock('@/components/modal/CreateScrumBoard', () => ({ default: () => null }));
vi.mock('@/components/modal/CommandPalette', () => ({ default: () => null }));

let root, socket, sent, mobile;
class ChatSocket extends EventTarget {
  static OPEN = 1;
  constructor(url) { super(); this.url = url; this.readyState = 1; socket = this; }
  send(raw) {
    const data = JSON.parse(raw);
    if (data.action === 'send_message') sent.push(data);
  }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); this.onclose?.(); }
  receive(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const find = selector => document.querySelector(selector);
const click = selector => act(async () => { find(selector).click(); });
const send = () => click('.MessengerChatRoom__SendBtn');
const back = () => click('.MessengerChatRoom__BackBtn');
const ready = () => act(async () => socket.receive({ type: 'chat_ready', user_id: 7 }));
const field = () => find('.MessengerChatRoom__InputField');
const resizeViewport = width => act(async () => {
  vi.stubGlobal('innerWidth', width);
  const matches = width <= 767;
  if (mobile.matches !== matches) {
    mobile.matches = matches;
    mobile.dispatchEvent(Object.assign(new Event('change'), { matches }));
  }
  window.dispatchEvent(new Event('resize'));
});
const type = text => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field(), text);
  field().dispatchEvent(new Event('input', { bubbles: true }));
});
const attach = (...names) => act(async () => {
  const input = find('input[type=file]');
  const files = names.map(name => new File(['x'], name, { type: 'text/plain' }));
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  input.dispatchEvent(new Event('change', { bubbles: true }));
});
const expire = () => act(async () => { await vi.advanceTimersByTimeAsync(5001); });
const open = roomId => act(async () => {
  window.dispatchEvent(new CustomEvent('layout:open-chat-room', { detail: roomId }));
});
const confirm = (request, messageId = 1) => act(async () => {
  const { room_id, content, client_message_id, attachments = [] } = request;
  socket.receive({ type: 'new_message', room_id, message: {
    message_id: messageId, room_id, sender_id: 7, content, client_message_id, created_at: '2026-12-15T02:10:20Z',
    attachments: attachments.map(({ url, ...file }) => ({ ...file, file_url: url })),
  } });
});
const createGroup = async () => {
  await click('.MessengerChatList__NewChatBtn');
  await click('.MessengerNewChat__UserItem');
  await click('.MessengerNewChat__UserItem');
};
const uploaded = (roomId, name) => {
  const suffix = crypto.randomUUID().slice(-12);
  return { data: {
    status: true, url: `/api/uploads/chat/chat_${roomId}_${suffix}.txt`, file_name: name, file_type: 'text/plain', file_size: 1,
  } };
};
const roomCreates = () => axios.post.mock.calls.filter(([url]) => url === '/chat').map(([, body]) => body);
const uploads = () => axios.post.mock.calls.filter(([url]) => url.startsWith('/chat/upload'))
  .map(([url, form]) => [url, form.get('file').name]);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('WebSocket', ChatSocket);
  mobile = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', query => query === '(max-width: 767px)' ? mobile : { matches: false });
  Element.prototype.scrollIntoView = vi.fn();
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 7 }));
  sessionStorage.setItem('messenger_open', 'true');
  sent = [];
  axios.get.mockImplementation(async url => {
    if (url === '/chat/users') return { data: { status: true, users: [
      { user_id: 8, username: 'Jo' }, { user_id: 9, username: 'Kim' },
    ] } };
    if (url.endsWith('/messages')) return { data: { status: true, room_name: '대화', messages: [], members: [] } };
    if (url === '/chat') return { data: { status: true, rooms: [] } };
    return { data: { status: false } };
  });
  axios.post.mockImplementation(async (url, body) => {
    if (url === '/chat') return { data: { status: true, room_id: body.room_type === 'dm' ? 11 : 12 } };
    return uploaded(url.split('=')[1], body.get('file').name);
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Layout />));
  await act(async () => socket.onopen());
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.removeItem('messenger_width');
});

it('구 서버와 연결되면 DM 생성·파일 업로드·전송을 보류하고 지원이 확인된 뒤 직접 보낼 수 있다', async () => {
  await click('.Messenger__Tab:nth-child(2)');
  await click('.MessengerUserList__Item');
  expect(axios.post).not.toHaveBeenCalled();
  await open(101);
  await attach('offline.txt');
  await send();
  expect(axios.post).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  expect(find('.MessengerChatRoom__PendingName').textContent).toBe('offline.txt');
  expect(new URL(socket.url).searchParams.get('chat_retry')).toBe('1');
  await ready();
  expect(sent).toHaveLength(0);
  await send();
  expect(sent[0].attachments[0].file_name).toBe('offline.txt');
  await confirm(sent[0]);
  await back();
  await click('.MessengerUserList__Item');
  expect(roomCreates()[0]).toMatchObject({ room_type: 'dm', member_ids: [8] });
  expect(sessionStorage.getItem('chat_active_room')).toBe('11');
});

it.each([{}, { user_id: 8 }, { user_id: '7' }])('서버에서 확인한 계정이 현재 로그인과 일치하지 않으면 전송을 보류한다 (%j)', async auth => {
  await act(async () => socket.receive({ type: 'chat_ready', ...auth }));
  await createGroup();
  await type('새 그룹');
  await send();
  expect(roomCreates()).toHaveLength(0);
  expect(field().value).toBe('새 그룹');
  await click('.MessengerNewChat__BackBtn');
  await click('.Messenger__Tab:nth-child(2)');
  await click('.MessengerUserList__Item');
  expect(roomCreates()).toHaveLength(0);
  await open(110);
  await type('기존 방');
  await attach('proof.txt');
  await send();
  expect(uploads()).toHaveLength(0);
  expect(sent).toHaveLength(0);
  expect(field().value).toBe('기존 방');
  await ready();
  await send();
  await confirm(sent[0]);
  expect(field().value).toBe('');
});

it('같은 방으로 돌아와 미확인 건을 재전송하면 같은 번호를 쓰고, 확인 뒤 다시 쓴 문장은 별도 전송한다', async () => {
  await ready();
  await open(102);
  await type('반복');
  await send();
  await expire();
  expect(field().readOnly).toBe(false);
  expect(sent).toHaveLength(1);
  await back();
  await open(102);
  await send();
  expect(sent[0].client_message_id).toMatch(uuid);
  expect(sent[1]).toEqual(sent[0]);
  await confirm(sent[0]);
  await confirm(sent[1]);
  expect(field().value).toBe('');
  expect(document.querySelectorAll('.MessengerChatRoom__Msg')).toHaveLength(1);
  await type('반복');
  await send();
  expect(sent[2].client_message_id).toMatch(uuid);
  expect(sent[2].client_message_id).not.toBe(sent[0].client_message_id);
  await confirm(sent[2], 2);
  expect(document.querySelectorAll('.MessengerChatRoom__Msg')).toHaveLength(2);
});

it('접힌 방의 첨부만 있는 초안도 늦은 응답까지 보류한다. 다른 방을 닫거나 몰래 읽지 않는다', async () => {
  await ready();
  await open(103);
  await attach('a.txt');
  await send();
  await open(104);
  await expire();
  expect(getUpdateBlockers()).toContainEqual({ reason: 'chat', roomId: 103 });
  await confirm(sent[0]);
  expect(getUpdateBlockers()).not.toContainEqual({ reason: 'chat', roomId: 103 });
  expect(sessionStorage.getItem('chat_active_room')).toBe('104');
  expect(axios.get.mock.calls.filter(([url]) => url === '/chat/103/messages')).toHaveLength(1);
  await open(103);
  expect(find('.MessengerChatRoom__PendingName')).toBeNull();
});

it('전송 후 글을 고쳤다 원상복구해도 이전 확인으로 지우지 않고 새 전송임을 안내한다', async () => {
  await ready();
  await open(105);
  await type('원문');
  await send();
  await expire();
  const warn = vi.fn();
  window.addEventListener('toast', warn, { once: true });
  await type('원문 수정');
  await type('원문');
  await confirm(sent[0]);
  expect(field().value).toBe('원문');
  expect(warn).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.objectContaining({ type: 'warning' }) }));
  await send();
  expect(sent[1].client_message_id).not.toBe(sent[0].client_message_id);
  await confirm(sent[0]);
  expect(field().readOnly).toBe(true);
  await confirm(sent[1], 2);
  expect(field().value).toBe('');
});

it('다른 계정으로 전환한 뒤에는 원래 계정으로 온 늦은 응답을 적용하지 않는다', async () => {
  await ready();
  await open(106);
  await type('로그아웃');
  await send();
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 8 }));
  await confirm(sent[0]);
  await expire();
  expect(field().value).toBe('로그아웃');
  await send();
  expect(sent).toHaveLength(1);
});

it('방을 다시 열 때 시작한 조회가 재전송 응답보다 늦어도 확인된 메시지를 화면에서 지우지 않는다', async () => {
  await ready();
  await open(107);
  await type('최신 메시지');
  await send();
  await expire();
  await back();
  const page = Promise.withResolvers();
  axios.get.mockReturnValueOnce(page.promise);
  await open(107);
  await send();
  await confirm(sent[1], 2);
  expect(field().value).toBe('');
  expect(find('.MessengerChatRoom__MsgBubble').textContent).toBe('최신 메시지');
  const earlier = { room_id: 107, message_id: 1, sender_id: 7, content: '이전 메시지', created_at: '2026-12-14T10:00:00Z' };
  await act(async () => page.resolve({ data: { status: true, messages: [earlier], members: [] } }));
  expect([...document.querySelectorAll('.MessengerChatRoom__MsgBubble')].map(el => el.textContent))
    .toEqual(['이전 메시지', '최신 메시지']);
});

it.each(['좁은', '분할'])('%s 화면에서 다른 방을 연 뒤 늦게 도착한 DM 생성 응답은 그 방을 닫지 않는다', async mode => {
  if (mode === '분할') {
    vi.stubGlobal('innerWidth', 1600);
    localStorage.setItem('messenger_width', '720');
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(find('.Messenger--split')).toBeTruthy();
  }
  await ready();
  await click('.Messenger__Tab:nth-child(2)');
  const creating = Promise.withResolvers();
  axios.post.mockReturnValueOnce(creating.promise);
  await click('.MessengerUserList__Item');
  await open(108);
  await type('수정 중');
  await act(async () => creating.resolve({ data: { status: true, room_id: 11 } }));
  expect(sessionStorage.getItem('chat_active_room')).toBe('108');
  expect(field().value).toBe('수정 중');
});

it('늦게 재전송된 글은 그 뒤에 이미 받은 답글 앞으로 들어간다', async () => {
  await ready();
  await open(109);
  await type('질문');
  await send();
  await expire();
  await confirm({ room_id: 109, content: '답변', client_message_id: crypto.randomUUID() }, 2);
  await send();
  await confirm(sent[1], 1);
  expect([...document.querySelectorAll('.MessengerChatRoom__MsgBubble')].map(el => el.textContent))
    .toEqual(['질문', '답변']);
});

it('그룹 생성 응답 유실과 둘째 파일 실패 후 재시도하면 방 한 개와 성공한 첨부를 재사용한다', async () => {
  await ready();
  await createGroup();
  await attach('first.txt', 'second.txt');
  axios.post.mockRejectedValueOnce(new Error('response lost'))
    .mockResolvedValueOnce({ data: { status: true, room_id: 12 } })
    .mockResolvedValueOnce(uploaded(12, 'first.txt'))
    .mockResolvedValueOnce({ data: { status: false } });
  await send();
  await send();
  expect(sent).toHaveLength(0);
  await send();
  await expire();
  expect(sent).toHaveLength(1);
  await send();
  expect(roomCreates()).toHaveLength(2);
  expect(roomCreates()[0].client_room_id).toMatch(uuid);
  expect(roomCreates()[1]).toEqual(roomCreates()[0]);
  expect(uploads()).toEqual([
    ['/chat/upload?room_id=12', 'first.txt'], ['/chat/upload?room_id=12', 'second.txt'],
    ['/chat/upload?room_id=12', 'second.txt'],
  ]);
  expect(sent[0].attachments.map(file => file.file_name)).toEqual(['first.txt', 'second.txt']);
  expect(sent[1]).toEqual(sent[0]);
  await confirm(sent[1]);
  expect(sessionStorage.getItem('chat_active_room')).toBe('12');
});

it('수신자를 바꾸면 이전 방·파일 URL·전송 번호를 재사용하지 않는다', async () => {
  await ready();
  await createGroup();
  await attach('doc.txt');
  await send();
  await expire();
  await click('.MessengerNewChat__ChipRemove');
  await confirm(sent[0]);
  expect(find('.MessengerNewChat')).toBeTruthy();
  await send();
  expect(roomCreates()[0].client_room_id).not.toBe(roomCreates()[1].client_room_id);
  expect(sent[0].client_message_id).not.toBe(sent[1].client_message_id);
  expect(sent[1].attachments[0].url).toMatch(/^\/api\/uploads\/chat\/chat_11_[a-f0-9]{12}\.txt$/);
  await confirm(sent[1], 2);
  expect(sessionStorage.getItem('chat_active_room')).toBe('11');
});

it('업로드 중 소켓을 교체하면 새 소켓 지원 확인까지 전송하지 않는다', async () => {
  await ready();
  await createGroup();
  await attach('one.txt');
  const upload = Promise.withResolvers();
  axios.post.mockResolvedValueOnce({ data: { status: true, room_id: 12 } }).mockReturnValueOnce(upload.promise);
  await send();
  const old = socket;
  await act(async () => { old.close(); await vi.advanceTimersByTimeAsync(3000); });
  expect(socket).not.toBe(old);
  await act(async () => {
    socket.onopen();
    old.receive({ type: 'chat_ready', user_id: 7 });
    upload.resolve(uploaded(12, 'one.txt'));
  });
  expect(sent).toHaveLength(0);
  await ready();
  await send();
  expect(uploads()).toHaveLength(1);
  await expire();
  await confirm(sent[0]);
  expect(sessionStorage.getItem('chat_active_room')).toBe('12');
});

it('소켓이 끊긴 뒤 작성창 폭을 바꿔도 새 그룹 초안과 보류를 유지하고 같은 전송을 재시도한다', async () => {
  vi.stubGlobal('innerWidth', 1600);
  const resize = async width => {
    localStorage.setItem('messenger_width', String(width));
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(!!find('.Messenger--split')).toBe(width === 640);
  };
  await resize(400);
  await ready();
  await createGroup();
  await type('보류 중인 첫 메시지');
  await attach('proof.txt');
  await send();
  const originalField = field();
  await act(async () => socket.close());
  for (const width of [640, 400]) {
    await resize(width);
    expect([...document.querySelectorAll('.MessengerNewChat__Chip')].map(el => el.textContent)).toEqual(['Jo', 'Kim']);
    expect(field()).toBe(originalField);
    expect(field().value).toBe('보류 중인 첫 메시지');
    expect(find('.MessengerChatRoom__PendingName').textContent).toBe('proof.txt');
    expect(getUpdateBlockers()).toContainEqual({ reason: 'draft' });
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); socket.onopen(); });
  await ready();
  expect(sent).toHaveLength(1);
  await send();
  expect(roomCreates()).toHaveLength(1);
  expect(uploads()).toHaveLength(1);
  expect(sent[1]).toEqual(sent[0]);
  await confirm(sent[1]);
  expect(sessionStorage.getItem('chat_active_room')).toBe('12');
  expect(getUpdateBlockers()).not.toContainEqual({ reason: 'draft' });
});

it('모바일 왕복 중 수신자와 검색어, 본문, 멘션, 첨부를 보존하고 전송은 사용자가 시작한다', async () => {
  await resizeViewport(768);
  await ready();
  await createGroup();
  const search = find('.MessengerNewChat__SearchInput');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'Lee');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await type('확인 부탁해요 @J');
  await click('.MentionSearchPopup__Item');
  await attach('draft.txt');
  const original = field();
  for (const width of [767, 320, 768]) {
    await resizeViewport(width);
    expect(field()).toBe(original);
    expect(!!find('.Messenger--mobile')).toBe(width < 768);
    expect([...document.querySelectorAll('.MessengerNewChat__Chip')].map(el => el.textContent)).toEqual(['Jo', 'Kim']);
    expect(find('.MessengerNewChat__SearchInput').value).toBe('Lee');
    expect(field().value).toBe('확인 부탁해요 @Jo ');
    expect(find('.MessengerChatRoom__PendingName').textContent).toBe('draft.txt');
    expect(getUpdateBlockers()).toContainEqual({ reason: 'draft' });
  }
  expect(axios.post).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  await send();
  expect(roomCreates()[0].member_ids).toEqual([8, 9]);
  expect(sent[0].mentioned_user_ids).toEqual([8]);
  await confirm(sent[0]);
});

it.each(['빈 창', '수신자', '첨부'])('새 대화는 모바일에서도 열어 두고 입력이 있을 때만 업데이트를 보류한다 (%s)', async mode => {
  await click('.MessengerChatList__NewChatBtn');
  if (mode === '수신자') await click('.MessengerNewChat__UserItem');
  if (mode === '첨부') await attach('only.txt');
  await resizeViewport(767);
  expect(find('.MessengerNewChat')).toBeTruthy();
  expect(getUpdateBlockers().some(item => item.reason === 'draft')).toBe(mode !== '빈 창');
  await click('.MessengerNewChat__BackBtn');
  expect(find('.MessengerChatList')).toBeTruthy();
  expect(getUpdateBlockers()).not.toContainEqual({ reason: 'draft' });
});

it.each(['늦은 확인', '직접 재시도'])('방 생성·업로드·전송 확인 도중 모바일로 전환해도 요청을 이어 간다 (%s)', async mode => {
  await ready();
  await createGroup();
  await attach('report.txt');
  const creating = Promise.withResolvers();
  const uploading = Promise.withResolvers();
  axios.post.mockReturnValueOnce(creating.promise).mockReturnValueOnce(uploading.promise);
  await send();
  await resizeViewport(767);
  expect(getUpdateBlockers()).toContainEqual({ reason: 'draft' });
  await act(async () => creating.resolve({ data: { status: true, room_id: 12 } }));
  await resizeViewport(768);
  await resizeViewport(767);
  await act(async () => uploading.resolve(uploaded(12, 'report.txt')));
  await resizeViewport(768);
  await resizeViewport(767);
  await expire();
  expect(getUpdateBlockers()).toContainEqual({ reason: 'draft' });
  expect(sent).toHaveLength(1);
  if (mode === '직접 재시도') {
    await send();
    expect(sent[1]).toEqual(sent[0]);
  }
  await confirm(sent[0]);
  expect(sessionStorage.getItem('chat_active_room')).toBe('12');
  expect(getUpdateBlockers()).not.toContainEqual({ reason: 'draft' });
  expect(roomCreates()).toHaveLength(1);
  expect(uploads()).toHaveLength(1);
});

it('목록과 기존 방은 모바일에서 자동으로 접고 기존 방의 초안은 다시 열어 복원한다', async () => {
  await resizeViewport(767);
  expect(find('.Messenger')).toBeNull();
  await resizeViewport(768);
  await open(115);
  await type('기존 대화');
  await resizeViewport(767);
  expect(find('.Messenger')).toBeNull();
  expect(getUpdateBlockers()).toContainEqual({ reason: 'chat', roomId: 115 });
  await open(115);
  expect(field().value).toBe('기존 대화');
  await type('');
});

it('새 대화에서 취소하면 늦은 성공이 도착해도 방을 강제로 열지 않는다', async () => {
  await ready();
  await createGroup();
  await type('취소');
  await send();
  await expire();
  await click('.MessengerNewChat__BackBtn');
  await confirm(sent[0]);
  expect(find('.MessengerChatList')).toBeTruthy();
  expect(sessionStorage.getItem('chat_active_room')).toBeNull();
});

it('HTTP 개발 환경에서 randomUUID가 없어도 새 대화와 메시지 번호를 생성한다', async () => {
  const random = crypto.getRandomValues.bind(crypto);
  vi.stubGlobal('crypto', { getRandomValues: random });
  await ready();
  await createGroup();
  await type('전송');
  await send();
  expect(roomCreates()[0].client_room_id).toMatch(uuid);
  expect(sent[0].client_message_id).toMatch(uuid);
  await confirm(sent[0]);
});
