// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { axios } from '@/library/_axios';
import TaskDetailPanel from '@/components/Branch/Tasks/TaskDetailPanel';
import TaskFullPage from '@/components/Branch/Tasks/TaskFullPage';
import TaskIssueDetail from '@/components/Branch/Tasks/TaskIssueDetail';
import CommentItem from '@/components/Branch/Tasks/CommentItem';
import CanvasOverview from '@/components/Canvas/CanvasOverview';
import RefPreviewPanel from '@/components/Canvas/RefPreviewPanel';
import TrackItemDetail from '@/components/Track/Detail/TrackItemDetail';

vi.mock('@/library/_axios', () => ({
  axios: { get: vi.fn(), post: async () => ({ data: { status: false } }) },
  getBaseURL: () => '', getWsBaseURL: () => '', refreshAccessToken: async () => null,
}));
vi.mock('next/router', () => ({ useRouter: () => router }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/library/useCollabProvider', () => ({ default: () => ({}) }));
vi.mock('@/components/Branch/Tasks/CommentEditor', () => ({ default: () => null }));
vi.mock('@/components/Branch/Tasks/IssueEditor', () => ({ default: () => null }));

const router = { query: { id: '7', taskId: '42', issueId: '5', canvasId: '3' }, push: vi.fn() };
const html = '<p><span data-type="inline-math" data-latex="x^2"></span></p>'
  + '<div data-type="block-math" data-latex="a+b"></div>';
const author = { user_id: 1, username: 'QA' };
const task = {
  task_id: 42, branch_id: 7, title: 'Task', status: 'todo', assignees: [], subtasks: [], labels: [],
  description: html + '<p><span class="task-ref" data-task-ref="true" data-branch-id="8" data-task-id="21">QA-21</span></p>',
};
const comment = { comment_id: 1, author, created_by: 1, content: html, created_at: '2026-01-01T00:00:00Z' };
const routes = {
  '/branches/7': { branch: { branch_id: 7, branch_name: 'QA' } },
  '/branches/7/tasks/42': { task },
  '/branches/7/tasks/42/issues/5': {
    issue: { issue_id: 5, title: 'Issue', body: html, status: 'open', created_by: 1, created_at: comment.created_at },
    comments: [comment], timeline: [{ kind: 'comment', ...comment }],
  },
  '/canvases/3': { canvas: { canvas_name: 'QA', my_role: 'admin' } },
  '/canvases/3/pages': { pages: [{ page_id: 9, type: 'overview' }] },
  '/canvases/3/pages/9': { page: { page_id: 9, title: 'Doc', content: html } },
};

let root;
const render = (element) => act(async () => { root.render(element); });
const click = (selector) => act(async () => { document.querySelector(selector).click(); });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  sessionStorage.setItem('profile', JSON.stringify(author));
  axios.get.mockImplementation(async (url) => ({ data: { status: !!routes[url], ...routes[url] } }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function expectMath(selector, count = 1) {
  const bodies = document.querySelectorAll(selector);
  expect(bodies).toHaveLength(count);
  for (const body of bodies) {
    expect(body.querySelector('[data-type="inline-math"] .katex')).toBeTruthy();
    expect(body.querySelector('[data-type="block-math"] .katex-display')).toBeTruthy();
  }
}

it.each([
  ['TaskDetailPanel', <TaskDetailPanel branchId={7} taskSummary={task} />],
  ['TaskFullPage', <TaskFullPage />],
])('%s에서 처음 열 때와 제목을 편집할 때 설명 수식이 보인다', async (view, element) => {
  await render(element);
  expectMath('.TaskDescReadonly');
  await click(`.${view}__Title`);
  expect(document.querySelector(`.${view}__TitleInput`)).toBeTruthy();
  expectMath('.TaskDescReadonly');
});

it('패널의 이동 대상이 바뀌어도 같은 설명에서 최신 핸들러로 타 브랜치 칩을 연다', async () => {
  const select = vi.fn();
  await render(<TaskDetailPanel branchId={7} taskSummary={task} onSelectTask={vi.fn()} />);
  await render(<TaskDetailPanel branchId={7} taskSummary={task} onSelectTask={select} />);
  await click('.TaskDescReadonly .task-ref');
  expect(select).toHaveBeenCalledWith({ branch_id: 8, task_id: 21 });
  expectMath('.TaskDescReadonly');
});

it('답글 입력을 열어도 원 댓글의 수식이 남는다', async () => {
  await render(<CommentItem comment={comment} currentUserId={1} branchId={7} members={[]} />);
  await click('.CommentItem__ActionBtn');
  expect(document.querySelector('.CommentItem__ReplyComposer')).toBeTruthy();
  expectMath('.CommentItem__Content');
});

it('이슈 메뉴를 열어도 본문과 댓글 양쪽의 수식이 남는다', async () => {
  await render(<TaskIssueDetail />);
  await click('.IssueDetail__MenuBtn');
  expect(document.querySelector('.IssueDetail__MenuDropdown')).toBeTruthy();
  expectMath('.TaskDescReadonly', 2);
});

it('캔버스 아이콘 선택창을 열어도 개요 수식이 남는다', async () => {
  await render(<CanvasOverview />);
  await click('.EntityIcon--clickable');
  expectMath('.CanvasOverview__OverviewContent');
});

it('개요가 캔버스 정보보다 먼저 도착해도 처음 표시될 때 수식과 칩 이동이 동작한다', async () => {
  let finishCanvas;
  const canvas = new Promise((resolve) => { finishCanvas = resolve; });
  axios.get.mockImplementation(async (url) => {
    if (url === '/canvases/3') return canvas;
    if (url === '/canvases/3/pages/9') return { data: { status: true, page: { content: task.description } } };
    return { data: { status: !!routes[url], ...routes[url] } };
  });
  await render(<CanvasOverview />);
  expect(document.querySelector('.CanvasOverview__OverviewContent')).toBeNull();
  await act(async () => finishCanvas({ data: { status: true, ...routes['/canvases/3'] } }));
  expectMath('.CanvasOverview__OverviewContent');
  await click('.CanvasOverview__OverviewContent [data-task-ref]');
  expect(router.push).toHaveBeenCalledWith('/branch/8/task/21');
});

it.each([
  ['doc', { canvasId: 3, pageId: 9 }],
  ['issue', { branchId: 7, taskId: 42, issueId: 5 }],
])('같은 %s 칩을 다시 열어도 미리보기 수식이 남는다', async (refType, refData) => {
  await render(<RefPreviewPanel refType={refType} refData={refData} />);
  await render(<RefPreviewPanel refType={refType} refData={{ ...refData }} />);
  expectMath('.RefPreviewPanel__HtmlContent');
});

it('Track의 제목 변경은 수식을 유지하고 설명 변경은 새 수식으로 갱신한다', async () => {
  const show = (props) => render(<TrackItemDetail branch={{ name: 'QA' }} item={{ ...task, ...props }} />);
  await show({});
  await show({ title: 'Updated' });
  expectMath('.TrackDetail__Description');
  await show({ description: html.replace('x^2', 'y^3') });
  expect(document.querySelector('.TrackDetail__Description [data-latex="y^3"] .katex')).toBeTruthy();
  expect(document.querySelector('[data-latex="x^2"]')).toBeNull();
});
