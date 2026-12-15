// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { axios } from '@/library/_axios';
import { getUpdateBlockers } from './updateSafety';
import i18n from '@/library/i18n';
import IssuePage from '@/pages/branch/[id]/task/[taskId]/issue/[issueId]';

vi.mock('@/library/_axios', () => ({
  axios: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  getBaseURL: () => '', getWsBaseURL: () => '', refreshAccessToken: async () => null,
}));
vi.mock('next/router', () => ({ useRouter: () => router }));

const router = { query: {} };
const url = '/branches/7/tasks/42/issues/5';
const formula = '<p><span data-type="inline-math" data-latex="x^2"></span></p>'
  + '<div data-type="block-math" data-latex="a+b"></div>';
const author = { created_at: '2026-01-01T00:00:00Z', author_name: 'QA' };
const issue = { ...author, issue_id: 5, created_by: 1, title: 'First', body: formula, status: 'open' };
const comment = { ...author, comment_id: 10, author_id: 1, content: formula };
const detail = (fields = {}, comments = [comment]) => ({
  data: {
    status: true, issue: { ...issue, ...fields }, comments,
    timeline: comments.map((c) => ({ kind: 'comment', ...c })),
  },
});

let root;
let refresh;
const find = (selector) => document.querySelector(selector);
const click = (selector) => act(async () => { find(selector).click(); });
const type = (selector, text) => act(async () => { find(selector).editor.commands.insertContent(text); });
const reply = '.IssueDetail__ReplyForm .ProseMirror';
const draft = '.IssueDetail__CardEditBody .ProseMirror';
const submit = '.IssueDetail__ReplySubmit';
const toggle = '.IssueDetail__StatusToggle';
const bodyCard = '.IssueDetail__Card--op';
const commentCard = '.IssueDetail__Card:not(.IssueDetail__Card--op)';

async function openIssue(fields = {}) {
  router.query = { id: '7', taskId: '42', issueId: String(fields.issue_id ?? issue.issue_id) };
  axios.get.mockResolvedValueOnce(detail(fields));
  await act(async () => root.render(<IssuePage />));
}

async function editCard(card) {
  await click(`${card} .IssueDetail__MenuBtn`);
  const edit = [...document.querySelectorAll('.IssueDetail__MenuItem')]
    .find((button) => button.textContent === i18n.t('common.actions.edit'));
  await act(async () => edit.click());
  await type(draft, 'unsaved');
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.setItem('profile', JSON.stringify({ user_id: 1, username: 'QA' }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
  // POST와 GET이 한 번에 끝나면 로딩 중 편집기가 사라지는 순간을 놓친다.
  refresh = Promise.withResolvers();
  axios.get.mockReturnValue(refresh.promise);
  axios.post.mockResolvedValue({ data: { status: true, comment_id: 11 } });
  axios.patch.mockResolvedValue({ data: { status: true } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function expectMath() {
  const bodies = document.querySelectorAll('.TaskDescReadonly');
  expect(bodies).toHaveLength(2);
  for (const body of bodies) {
    expect(body.querySelector('[data-latex="x^2"] .katex')).toBeTruthy();
    expect(body.querySelector('[data-latex="a+b"] .katex-display')).toBeTruthy();
  }
}

it('편집·답글 저장 거절 시 각각의 초안을 유지하고 명시적으로 취소·등록할 때까지 전환하지 않는다', async () => {
  const reasons = () => getUpdateBlockers().map(item => item.reason);
  await openIssue();
  expect(reasons()).toEqual([]);
  await editCard(bodyCard);
  expect(reasons()).toContain('editing');
  axios.patch.mockResolvedValueOnce({ data: { status: false } });
  await click('.IssueDetail__SaveBtn');
  expect(find(draft)?.textContent).toContain('unsaved');
  expect(reasons()).toContain('editing');
  await type(reply, 'posted');
  await click('.IssueDetail__CancelBtn');
  expect(reasons()).toContain('comment');
  expect(axios.post).not.toHaveBeenCalled();
  axios.post.mockResolvedValueOnce({ data: { status: false } });
  await click(submit);
  expect(reasons()).toContain('comment');
  await click(submit);
  await act(async () => refresh.resolve(detail()));
  expect(reasons()).toEqual([]);
  expect(find('[data-update-screen=issue]')).toBeTruthy();
});

it.each(['close', 'reopen', 'comments'])('%s 저장 성공 후 재조회 실패에도 본문·댓글 수식이 남는다', async (action) => {
  await openIssue({ status: action === 'reopen' ? 'closed' : 'open' });
  expectMath();
  if (action === 'comments') await type(reply, 'posted');
  await click(action === 'comments' ? submit : toggle);
  expect(axios.post).toHaveBeenCalledWith(`${url}/${action}`, action === 'comments' ? { content: '<p>posted</p>' } : {});
  expect(axios.get).toHaveBeenNthCalledWith(2, url);
  expectMath();
  expect(find(toggle).disabled).toBe(true);
  await type(reply, 'next draft');
  expect(find(submit).disabled).toBe(true);

  await act(async () => {
    if (action === 'close') refresh.resolve({ data: { status: false } });
    else refresh.reject(new Error('offline'));
  });
  expectMath();
  expect(find('[role="alert"]').textContent).toBe(i18n.t('branchTasks.issue.refreshFailed'));
  expect(find(action === 'close' ? '.IssueDetail__StatusBadge--closed' : '.IssueDetail__StatusBadge--open')).toBeTruthy();
  expect(find(toggle).disabled).toBe(false);
  expect(find(submit).disabled).toBe(false);
  expect(find(reply).textContent).toBe('next draft');
  expect(axios.post).toHaveBeenCalledTimes(1);
});

it.each([
  ['본문', '성공'], ['기존 댓글', '성공'], ['본문', '실패'], ['기존 댓글', '실패'],
])('%s 수정 중 다른 댓글을 등록해도 재조회 %s 후 초안을 그대로 저장할 수 있다', async (target, outcome) => {
  await openIssue();
  const isBody = target === '본문';
  const card = isBody ? bodyCard : commentCard;
  await editCard(card);
  await type(reply, 'posted');
  await click(submit);
  expect(find(draft)).toBeTruthy();
  expect(find(draft).textContent).toContain('unsaved');
  expect(find(reply).textContent).toBe('');
  await type(draft, ' continued');
  expect(find('.IssueDetail__SaveBtn').disabled).toBe(true);
  await click('.IssueDetail__SaveBtn');
  expect(axios.patch).not.toHaveBeenCalled();

  const added = { ...comment, comment_id: 11, content: '<p>posted</p>' };
  await act(async () => {
    if (outcome === '성공') refresh.resolve(detail({}, [comment, added]));
    else refresh.reject(new Error('offline'));
  });
  if (outcome === '성공') {
    expect(find('.IssueDetail__Timeline').textContent).toContain('posted');
    expect(find('[role="alert"]')).toBeNull();
  }
  expect(find(draft).textContent).toContain('unsaved continued');
  await click('.IssueDetail__SaveBtn');
  expect(axios.patch).toHaveBeenCalledWith(isBody ? url : `${url}/comments/10`, {
    [isBody ? 'body' : 'content']: expect.stringContaining('unsaved continued'),
  });
  expect(find(card).textContent).toContain('unsaved continued');
});

it('이미 수정 요청이 진행 중이면 완료된 뒤에만 댓글을 등록하고 재조회한다', async () => {
  const patch = Promise.withResolvers();
  axios.patch.mockReturnValueOnce(patch.promise);
  await openIssue();
  await editCard(bodyCard);
  await type(reply, 'posted');
  await click('.IssueDetail__SaveBtn');
  expect(axios.patch).toHaveBeenCalledTimes(1);
  expect(find(toggle).disabled).toBe(true);
  await click(submit);
  expect(axios.post).not.toHaveBeenCalled();
  await act(async () => patch.resolve({ data: { status: true } }));
  await click(submit);
  expect(axios.post).toHaveBeenCalledTimes(1);
  const { body } = axios.patch.mock.calls[0][1];
  await act(async () => refresh.resolve(detail({ body })));
  expect(find(bodyCard).textContent).toContain('unsaved');
});

it('댓글 저장 자체가 실패하면 재조회하지 않고 작성 중인 댓글을 유지한다', async () => {
  axios.post.mockRejectedValueOnce(new Error('offline'));
  await openIssue();
  await type(reply, 'not posted');
  await click(submit);
  expect(axios.get).toHaveBeenCalledTimes(1);
  expect(find('[role="alert"]')).toBeNull();
  expect(find(reply).textContent).toBe('not posted');
  expect(find(submit).disabled).toBe(false);
  expectMath();
});

it('다른 이슈로 이동하면 이전 이슈의 늦은 재조회 결과가 새 이슈를 덮지 않는다', async () => {
  await openIssue();
  await click(toggle);
  await openIssue({ issue_id: 6, title: 'Second' });
  expect(find('.IssueDetail__Title').textContent).toContain('Second');
  await act(async () => refresh.resolve(detail({ status: 'closed' })));
  expect(find('.IssueDetail__Title').textContent).toContain('Second');
  expect(find(toggle).disabled).toBe(false);
});
