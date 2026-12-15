// @vitest-environment jsdom
// 실제 보드의 이전/다음 버튼과 요일 선택을 누른다. 서버·협업 연결과 본문 편집기만 대체한다.
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as Y from 'yjs';

const env = vi.hoisted(() => ({ today: '2026-11-10', get: vi.fn(), collab: vi.fn() }));
vi.mock('next/router', () => ({ useRouter: () => ({ isReady: true, query: { boardId: '1' } }) }));
vi.mock('react-i18next', async (original) => {
  const t = (key) => key;
  return { ...(await original()), useTranslation: () => ({ t }) };
});
vi.mock('@/library/_axios', () => ({ axios: { get: env.get } }));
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
vi.mock('@/components/Scrum/ScrumMembersModal', () => ({ default: () => null }));
vi.mock('@/components/Scrum/ScrumPresence', () => ({ default: () => null }));
vi.mock('@/components/shared/CollabStatusBadge', () => ({ default: () => null }));
vi.mock('@/components/shared/RefPanelHost', () => {
  const set = () => {};
  return { default: () => null, useRefPreview: () => [null, set] };
});
vi.mock('@/components/common/DatePicker', () => ({ default: ({ trigger }) => trigger }));
vi.mock('@/components/common/NavLink', () => ({ default: ({ children }) => <span>{children}</span> }));
import ScrumBoardView from '@/components/Scrum/ScrumBoardView';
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
