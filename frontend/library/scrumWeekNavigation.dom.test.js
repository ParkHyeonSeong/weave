// @vitest-environment jsdom
// 실제 보드의 이전/다음 버튼과 요일 선택을 누른다. 서버·협업 연결과 본문 편집기만 대체한다.
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as Y from 'yjs';

const env = vi.hoisted(() => ({ today: '2026-11-10', get: vi.fn(), patch: vi.fn(), collab: vi.fn() }));
vi.mock('next/router', () => ({ useRouter: () => ({ pathname: '/scrum/[boardId]', isReady: true, query: { boardId: env.boardId } }) }));
vi.mock('react-i18next', async (original) => {
  const t = (key, vars) => key === 'scrum.board.title' ? vars.name : key;
  return { ...(await original()), useTranslation: () => ({ t }) };
});
vi.mock('@/library/_axios', () => ({ axios: { get: env.get, patch: env.patch } }));
vi.mock('@/library/workspaceSettings', () => ({ useWorkspaceSettings: () => ({ status: 'success' }) }));
vi.mock('@/hooks/useDateFormat', () => {
  const value = { today: () => env.today, formatDateOnly: (d) => d, formatDateOnlyRange: (a, b) => `${a} – ${b}` };
  return { useWorkspaceDateFormat: () => value };
});
vi.mock('@/library/useScrumWeekCollab', () => ({ default: env.collab }));
vi.mock('@/library/useCollabSynced', () => ({ default: () => true }));
vi.mock('@/components/Scrum/ScrumDayView', () => ({
  default: () => env.loadingCell ? <div className="ScrumCell--loading" /> : null,
}));
vi.mock('@/components/Scrum/ScrumWeekGrid', () => ({ default: () => null }));
vi.mock('@/components/Scrum/RetroView', () => ({
  default: ({ onSynced }) => <button data-synced onClick={() => onSynced(true)}>sync</button>,
}));
vi.mock('@/components/Scrum/ScrumMembersModal', () => ({
  default: ({ onChanged, onClose }) => <button id="change-member" onClick={() => {
    env.afterMemberChange = onChanged;
    onClose();
  }} />,
}));
vi.mock('@/components/Scrum/ScrumPresence', () => ({ default: () => null }));
vi.mock('@/components/shared/CollabStatusBadge', () => ({ default: () => null }));
vi.mock('@/components/shared/RefPanelHost', () => {
  const set = () => {};
  return { default: () => null, useRefPreview: () => [null, set] };
});
vi.mock('@/components/common/DatePicker', () => ({ default: ({ trigger }) => trigger }));
vi.mock('@/components/common/NavLink', () => ({ default: ({ children }) => <span>{children}</span> }));
import ScrumBoardView from '@/components/Scrum/ScrumBoardView';
import SidebarScrums from '@/components/Layout/SidebarScrums';
import { saveUpdateResume } from './updateResume';
import { getScrumPosition } from './scrumPosition';
vi.mock('./updateVersion', () => ({ readTabVersion: () => ({ buildId: 'b' }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, node, doc;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const click = async (label) => {
  act(() => node.querySelector(`[aria-label="${label}"]`).click());
  await settle();
};
const selectedDate = () => node.querySelector('.ScrumDaySelector__Day[aria-pressed="true"] .ScrumDaySelector__Date')?.textContent;
beforeEach(() => {
  env.boardId = '1';
  env.patch.mockReset();
  env.today = '2026-11-10';
  env.loadingCell = false;
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 7, username: 'Me' }));
  doc = new Y.Doc();
  env.collab.mockReset().mockReturnValue({ ydoc: doc, connectedUsers: [] });
  env.get.mockReset().mockImplementation(async (url) => ({ data: url === '/scrum/1'
    ? { status: true, board: { name: 'Test', members: [{ user_id: 7, username: 'Me' }] } }
    : { status: true, week: { week_id: Number(url.split('/').at(-1)) } } }));
  node = document.createElement('div');
  document.body.appendChild(node);
  root = createRoot(node);
});
afterEach(() => { act(() => root.unmount()); doc.destroy(); node.remove(); sessionStorage.clear(); });

const title = () => node.querySelector('.ScrumBoard__Name')?.textContent;
const rename = (boardId, name) => act(() => {
  window.dispatchEvent(new CustomEvent('scrum:updated', { detail: { boardId, name } }));
});

const submitName = async (key, name = '  플랫폼팀  ') => {
  act(() => node.querySelector('.Sidebar__BranchRow').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
  act(() => [...document.querySelectorAll('.ContextMenu__Item')].find(b => b.textContent === 'spaceMenu.rename').click());
  const input = node.querySelector('.Sidebar__RenameInput');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
};

it('이름 변경 응답을 기다리다가 같은 보드를 다시 바꾸면 제출한 순서대로 저장한다', async () => {
  const get = env.get.getMockImplementation();
  let stored = 'Test';
  const first = Promise.withResolvers();
  env.get.mockImplementation(url => url === '/scrum'
    ? { data: { status: true, boards: [{ board_id: 1, name: stored, my_role: 'admin' }] } } : get(url));
  env.patch.mockImplementation(async (_, { name }) => {
    if (name === '첫 변경') await first.promise;
    stored = name;
    return { data: { status: true } };
  });
  await act(async () => root.render(<><SidebarScrums /><ScrumBoardView /></>));
  await submitName('Enter', '첫 변경');
  act(() => node.querySelector('.Sidebar__RenameInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await submitName('Enter', '마지막 변경');
  await act(async () => first.resolve());
  expect(stored).toBe('마지막 변경');
  expect(title()).toBe(stored);
  expect(node.querySelector('.Sidebar__BranchName').textContent).toBe(stored);
});

it('다른 보드로 이동한 뒤 끝난 이전 멤버 변경은 열린 보드를 교체하지 않는다', async () => {
  const get = env.get.getMockImplementation();
  env.get.mockImplementation(url => url === '/scrum/2'
    ? { data: { status: true, board: { name: '새 보드', members: [] } } } : get(url));
  await act(async () => root.render(<ScrumBoardView />));
  act(() => node.querySelector('.ScrumBoard__MembersBtn').click());
  act(() => node.querySelector('#change-member').click());
  env.boardId = '2';
  await act(async () => root.render(<ScrumBoardView />));
  await act(async () => env.afterMemberChange());
  expect(title()).toBe('새 보드');
});

it('사이드바의 이름 저장이 성공할 때만 제목을 바꾸고 주차와 열려 있는 문서를 유지한다', async () => {
  const get = env.get.getMockImplementation();
  const list = { data: { status: true, boards: [{ board_id: 1, name: 'Test', my_role: 'owner' }] } };
  const refresh = Promise.withResolvers();
  let fetches = 0;
  env.get.mockImplementation(url => url === '/scrum' ? (++fetches === 1 ? list : refresh.promise) : get(url));
  env.patch.mockResolvedValueOnce({ data: { status: false } }).mockResolvedValueOnce({ data: { status: true } });
  await act(async () => root.render(<><SidebarScrums /><ScrumBoardView /></>));
  await click('scrum.board.prevWeek');
  const date = selectedDate();
  const scroller = node.querySelector('.ScrumBoard__BodyMain');
  scroller.scrollTop = 76;
  const before = env.get.mock.calls.length;
  await submitName('Escape');
  expect(env.patch).not.toHaveBeenCalled();
  await submitName('Enter');
  expect(title()).toBe('Test');
  expect(fetches).toBe(1);
  await act(async () => node.querySelector('.Sidebar__RenameInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(env.patch).toHaveBeenLastCalledWith('/scrum/1', { name: '플랫폼팀' });
  expect(title()).toBe('플랫폼팀');
  expect(node.querySelector('.Sidebar__BranchName').textContent).toBe('플랫폼팀');
  expect(env.get.mock.calls.slice(before)).toEqual([['/scrum']]);
  expect(selectedDate()).toBe(date);
  expect(node.querySelector('.ScrumBoard__BodyMain')).toBe(scroller);
  expect(scroller.scrollTop).toBe(76);
  await act(async () => refresh.reject(Error('offline')));
  expect(title()).toBe('플랫폼팀');
});

it('첫 보드 조회 도중 바꾼 마지막 이름을 보존하고 다른 보드·일반 이벤트는 무시한다', async () => {
  const first = Promise.withResolvers();
  env.get.mockReturnValueOnce(first.promise);
  await act(async () => root.render(<ScrumBoardView />));
  rename(1, '첫 이름');
  rename(1, '새 이름');
  expect(title()).toBeUndefined();
  await act(async () => first.resolve({ data: { status: true, board: { name: '이전 이름', members: [] } } }));
  rename(2, '다른 이름');
  act(() => window.dispatchEvent(new Event('scrum:updated')));
  expect(title()).toBe('새 이름');
});

it('보드를 이동한 뒤 도착한 이전 보드의 오류를 무시한다', async () => {
  const first = Promise.withResolvers();
  const get = env.get.getMockImplementation();
  env.get.mockImplementation(url => url === '/scrum/1' ? first.promise : url === '/scrum/2'
    ? { data: { status: true, board: { name: '보드 2', members: [] } } } : get(url));
  await act(async () => root.render(<ScrumBoardView />));
  env.boardId = '2';
  await act(async () => root.render(<ScrumBoardView />));
  await act(async () => first.reject(Error('offline')));
  expect(title()).toBe('보드 2');
});

it('업데이트 뒤 현재 주를 생성하지 않고 지난주 수요일과 스크롤 위치를 복원한다', async () => {
  const position = { boardId: 1, date: '2026-11-04', day: 2, tab: 'board', view: 'day', retroView: 'topic', top: 186, left: 8 };
  saveUpdateResume('a', 'b', 7, position);
  act(() => root.render(<ScrumBoardView />));
  await settle();
  expect(env.get.mock.calls.map(([url]) => url)).not.toContain('/scrum/1/weeks/2026/46');
  expect(selectedDate()).toBe('2026-11-04');
  expect(getScrumPosition()).toMatchObject({ ...position, ready: true });
  const scroller = node.querySelector('.ScrumBoard__BodyMain');
  scroller.scrollTop = 311;
  expect(getScrumPosition().top).toBe(311);
  await click('scrum.board.nextWeek');
  expect(selectedDate()).toBe('2026-11-09');
});

it('팀원 본문 로딩이 끝난 뒤에만 스크롤을 복원한다', async () => {
  env.loadingCell = true;
  saveUpdateResume('a', 'b', 7, { boardId: 1, date: '2026-11-04', day: 2, tab: 'board', view: 'day', retroView: 'topic', top: 920, left: 0 });
  act(() => root.render(<ScrumBoardView />));
  await settle();
  expect(getScrumPosition()).toMatchObject({ ready: false, top: 0 });
  node.querySelector('.ScrumCell--loading').className = 'ScrumCell';
  await settle();
  expect(getScrumPosition()).toMatchObject({ ready: true, top: 920 });
});

it('회고 보기와 조회 날짜를 업데이트 이전 상태로 연다', async () => {
  const get = env.get.getMockImplementation();
  env.get.mockImplementation(async url => url.includes('/retros/period')
    ? { data: { status: true, retro: { retro_id: 2, period_start: '2026-11-02', period_end: '2026-11-06' } } }
    : get(url));
  saveUpdateResume('a', 'b', 7, { boardId: 1, date: '2026-11-04', day: 2, tab: 'retro', view: 'week', retroView: 'person', top: 0, left: 0 });
  act(() => root.render(<ScrumBoardView />));
  await settle();
  expect(env.get.mock.calls.map(([url]) => url)).toContain('/scrum/1/retros/period?date=2026-11-04');
  expect(getScrumPosition()).toMatchObject({ tab: 'retro', retroView: 'person', view: 'week', ready: false });
  act(() => node.querySelector('[data-synced]').click());
  expect(getScrumPosition().ready).toBe(true);
});

it('일요일에 열어 둔 기본 주가 월요일에 다시 렌더돼도 화면에서 보던 주를 저장한다', async () => {
  env.today = '2026-12-13';
  act(() => root.render(<ScrumBoardView />));
  await settle();
  act(() => node.querySelectorAll('.ScrumDaySelector__Day')[2].click());
  env.today = '2026-12-14';
  act(() => root.render(<ScrumBoardView />));
  expect(selectedDate()).toBe('2026-12-09');
  const position = getScrumPosition();
  expect(saveUpdateResume('a', 'b', 7, position)).toBe(true);
  act(() => root.unmount());
  root = createRoot(node);
  act(() => root.render(<ScrumBoardView />));
  await settle();
  expect(selectedDate()).toBe('2026-12-09');
});

it('월요일에서 이전 주는 금요일, 다음 주로 돌아오면 월요일을 고른다', async () => {
  act(() => root.render(<ScrumBoardView />));
  await settle();
  expect(selectedDate()).toBe('2026-11-10');
  act(() => node.querySelectorAll('.ScrumDaySelector__Day')[0].click());
  await click('scrum.board.prevWeek');
  expect(selectedDate()).toBe('2026-11-06');
  await click('scrum.board.nextWeek');
  expect(selectedDate()).toBe('2026-11-09');
});

it('연도를 넘는 이전/다음 이동과 오늘로가 각각 올바른 날짜를 고른다', async () => {
  env.today = '2027-01-04';
  act(() => root.render(<ScrumBoardView />));
  await settle();
  await click('scrum.board.prevWeek');
  expect(selectedDate()).toBe('2027-01-01');
  await click('scrum.board.nextWeek');
  expect(selectedDate()).toBe('2027-01-04');
  await click('scrum.board.nextWeek');
  expect(selectedDate()).toBe('2027-01-11');
  act(() => node.querySelector('.ScrumBoard__TodayBtn').click());
  await settle();
  expect(selectedDate()).toBe('2027-01-04');
});

it('빠르게 주를 왕복해도 늦게 도착한 이전 주 응답으로 문서가 바뀌지 않는다', async () => {
  const get = env.get.getMockImplementation();
  let resolvePrevious;
  env.get.mockImplementation((url) => url.endsWith('/2026/45')
    ? new Promise((resolve) => { resolvePrevious = resolve; }) : get(url));
  act(() => root.render(<ScrumBoardView />));
  await settle();
  await click('scrum.board.prevWeek');
  await click('scrum.board.nextWeek');
  expect(selectedDate()).toBe('2026-11-09');
  expect(env.collab.mock.lastCall[1]).toBe(46);
  await act(async () => resolvePrevious({ data: { status: true, week: { week_id: 45 } } }));
  expect(env.collab.mock.lastCall[1]).toBe(46);
});
