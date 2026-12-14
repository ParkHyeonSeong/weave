// @vitest-environment jsdom
// 문서 댓글 알림 링크 /canvas/{c}/{p}?comment={스레드ID}(backend canvas_annotation.py)를 열면 문서와 함께 댓글 패널이
// 그 스레드를 띄운다 — 예전엔 문서만 열리고 패널은 닫혀 있어 스레드를 직접 찾아야 했다. 쿼리는 처리한 뒤 URL에서 지워,
// 그 문서를 보고 있다가 같은 알림을 다시 눌러도 다시 동작한다. 답글 수정은 실제 useAnnotations 훅(PATCH → 목록 재조회)을
// 거친다. 렌더 하네스는 canvasCollabStatus.dom.test.js와 같다.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('@/library/_axios', () => ({
  axios: {
    get: vi.fn((url) => Promise.resolve({ data: globalThis.__GET(url) })),
    patch: vi.fn(() => Promise.resolve({ data: { status: true } })),
    post: vi.fn(() => Promise.resolve({ data: { status: false } })),
    delete: vi.fn(() => Promise.resolve({ data: { status: true } })),
  },
  getBaseURL: () => '',
  getWsBaseURL: () => '',
  refreshAccessToken: async () => null,
}));
vi.mock('next/router', () => ({ useRouter: () => globalThis.__ROUTER }));
vi.mock('next/dynamic', async () => {
  const { lazy, Suspense } = await import('react');
  return {
    default: (load) => {
      const Component = lazy(load);
      return (props) => <Suspense fallback={null}><Component {...props} /></Suspense>;
    },
  };
});
vi.mock('@/library/useCollabProvider', () => ({
  default: () => ({
    ydoc: null, provider: null, status: 'connected', connectedUsers: [], connection: 'connected', pending: false,
    deliveryRef: { current: { connection: 'connected', pending: false } },
  }),
}));
vi.mock('@/library/typstCompiler', () => ({ compileToSvg: async () => '', downloadPdf: async () => {} }));

import i18next from '@/library/i18n';
import { axios } from '@/library/_axios';
import { errorText } from '@/library/errorText';
import CanvasPageView from '@/components/Canvas/CanvasPageView';
import CanvasPageRoute from '@/pages/canvas/[canvasId]/[pageId]';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const ME = 1;
const reply = (id, author, content) => ({
  reply_id: id, author_id: author, author_name: author === ME ? 'me' : 'kim', content,
  created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
});
const OPEN_MINE = { annotation_id: 41, status: 'open', created_by: ME, quoted_text: 'q41', replies: [reply(501, ME, '<p>typo</p>')] };
const RESOLVED = { annotation_id: 42, status: 'resolved', created_by: 2, quoted_text: 'q42', replies: [reply(502, 2, '<p>done</p>')] };

let root;
let router;
let threads;
let pageContent;

async function mount(query) {
  router = { query, push: vi.fn(), replace: vi.fn() };
  globalThis.__ROUTER = router;
  await act(async () => { root.render(<CanvasPageView />); });
}

// Next는 같은 동적 경로에서 문서 ID나 쿼리가 바뀌어도 페이지 컴포넌트를 유지한다.
async function navigate(query) {
  router = { ...router, query };
  globalThis.__ROUTER = router;
  await act(async () => { root.render(<CanvasPageView />); });
}

const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const btn = (text, scope = document) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const sidebar = () => document.querySelector('.AnnotationSidebar');
const activeCard = () => document.querySelector('.AnnotationSidebar__Card--active')?.dataset.annotationId ?? null;
const editReplyEditor = () => document.querySelector('.AnnotationSidebar__Reply .ProseMirror')?.editor;

async function editMyReply(html) {
  const menuBtn = document.querySelector('.AnnotationSidebar__MenuBtn');   // ⋯는 내 답글에만 있다
  await click(menuBtn);
  await click(btn('Edit', menuBtn.closest('.AnnotationSidebar__Reply')));
  await act(async () => { editReplyEditor().commands.setContent(html); });
  await click(btn('Save', sidebar()));
}

beforeEach(() => {
  vi.clearAllMocks();
  threads = [OPEN_MINE, RESOLVED];
  pageContent = '<p>body</p>';
  globalThis.__GET = (u) => ({
    '/canvases/3/pages/9': { status: true, page: { page_id: 9, type: 'document', title: 'P', content: pageContent } },
    '/canvases/3/pages/9/annotations': { status: true, annotations: threads },
    '/canvases/3/pages/10': { status: true, page: { page_id: 10, type: 'document', title: 'Q', content: pageContent } },
    '/canvases/3/pages/10/annotations': { status: true, annotations: [] },
    '/canvases/5/pages/77': { status: true, page: { title: '문서 원본', content: '<p>설계</p>' } },
    '/branches/5/tasks/11/issues/31': { status: true, issue: { title: '이슈 원본', status: 'closed', body: '<p>로그인 오류</p>' } },
  }[u] || { status: false });
  Element.prototype.scrollIntoView = () => {};
  sessionStorage.setItem('profile', JSON.stringify({ user_id: ME, username: 'me' }));
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

it('본문이 같아도 문서·이슈 배지·태스크 클릭은 최신 패널 핸들러에 전달한다', async () => {
  pageContent = '<p>review <span data-doc-ref="true" data-canvas-id="5" data-page-id="77">설계</span> '
    + '<span data-task-ref="true" data-branch-id="5" data-task-id="11">로그인</span> '
    + '<span data-issue-ref="true" data-branch-id="5" data-task-id="11" data-issue-id="31" data-status="closed">'
    + '로그인 오류<span class="ref-chip__badge" data-ref-badge="true">Closed</span></span></p>';
  await mount({ canvasId: '3', pageId: '9', comment: '41' });
  await click(sidebar().querySelector('.AnnotationSidebar__ActionBtn'));
  const docChip = document.querySelector('.CanvasPageView__Content [data-doc-ref]');
  const onRefClick = vi.fn();
  await act(async () => root.render(<CanvasPageView onRefClick={onRefClick} />));
  const body = document.querySelector('.CanvasPageView__Content');
  expect(body.querySelector('[data-doc-ref]')).toBe(docChip);
  await click(docChip);
  await click(body.querySelector('[data-issue-ref] .ref-chip__badge'));
  await click(body.querySelector('[data-task-ref]'));
  expect(onRefClick.mock.calls).toEqual([
    [{ type: 'doc', data: { canvasId: '5', pageId: '77' } }],
    [{ type: 'issue', data: { branchId: '5', taskId: '11', issueId: '31' } }],
    [{ type: 'task', data: { branchId: '5', taskId: '11' } }],
  ]);
  expect(router.push).not.toHaveBeenCalled();
});

it.each([
  ['문서', '[data-doc-ref]', '문서 원본'],
  ['이슈', '[data-issue-ref] [data-ref-badge]', '이슈 원본'],
])('주석의 %s 미리보기에서 상단 댓글 버튼을 누르면 패널이 닫히고 원래 스레드와 답글 초안이 남는다', async (_, chip, title) => {
  const content = '<p><span data-doc-ref="true" data-canvas-id="5" data-page-id="77">설계</span> '
    + '<span class="issue-ref" data-issue-ref="true" data-branch-id="5" data-task-id="11" data-issue-id="31" data-status="closed">'
    + '로그인 오류<span class="ref-chip__badge ref-chip__badge--closed" data-ref-badge="true">Closed</span></span></p>';
  threads = [{ ...OPEN_MINE, replies: [reply(501, ME, content)] }];
  globalThis.__ROUTER = { query: { canvasId: '3', pageId: '9', comment: '41' }, push: vi.fn(), replace: vi.fn() };
  await act(async () => root.render(<CanvasPageRoute />));
  await click(sidebar().querySelector('.AnnotationSidebar__ActionBtn'));
  const draft = () => document.querySelector('.AnnotationSidebar__ReplyEditor .ProseMirror');
  act(() => { draft().editor.commands.insertContent('답글 초안'); });
  await click(sidebar().querySelector(chip));
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(document.querySelector('.RefPreviewPanel .RefPreviewPanel__Title')?.textContent).toBe(title);
  const toggle = document.querySelector('.CanvasPageView__Badge').closest('button');
  await click(toggle);
  expect(document.querySelector('.RefPreviewPanel')).toBeNull();
  expect(draft()?.textContent).toBe('답글 초안');
  expect(activeCard()).toBe('41');
  await click(toggle);
  expect(sidebar()).toBeNull();
});

it('댓글 패널을 열어도 코드 강조·수식·북마크를 유지하고 실제 본문 변경은 다시 반영한다', async () => {
  const open = vi.spyOn(window, 'open').mockImplementation(() => null);
  threads = [{ ...OPEN_MINE, quoted_text: 'const', anchor_node_path: 'pre:0>code:0>span:0', anchor_offset: 0, anchor_length: 5 }];
  const content = (value) => `<pre><code class="language-javascript">const n = ${value}</code></pre>`
    + `<p><span data-type="inline-math" data-latex="x^${value}"></span></p>`
    + `<div data-bookmark="true" data-url="https://example.com/${value}"><b>Bookmark</b></div>`;
  pageContent = content(2);
  await mount({ canvasId: '3', pageId: '9' });
  await navigate({ canvasId: '3', pageId: '9', comment: '41' });
  expect(sidebar()).not.toBeNull();
  expect.soft(document.querySelector('code .hljs-keyword')?.textContent).toBe('const');
  expect.soft(document.querySelector('code .annotation-anchor')?.textContent).toBe('const');
  expect.soft(document.querySelector('[data-latex="x^2"] .katex')).not.toBeNull();
  await click(document.querySelector('[data-bookmark] b'));
  expect.soft(open.mock.calls).toEqual([['https://example.com/2', '_blank', 'noopener,noreferrer']]);

  pageContent = content(3);
  await act(async () => { window.dispatchEvent(new CustomEvent('canvas:page_updated')); });
  expect(document.querySelector('code .hljs-number')?.textContent).toBe('3');
  expect(document.querySelector('code .annotation-anchor')?.textContent).toBe('const');
  expect(document.querySelector('[data-latex="x^3"] .katex')).not.toBeNull();
  await click(document.querySelector('[data-bookmark] b'));
  expect(open).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenLastCalledWith('https://example.com/3', '_blank', 'noopener,noreferrer');
});

it('주석을 다시 읽으면 문단 중간의 같은 글을 강조하고 마지막 주석을 지우면 강조도 사라진다', async () => {
  pageContent = '<p>앞에 q41 뒤에</p>';
  threads = [{ ...OPEN_MINE, anchor_node_path: 'p:0', anchor_offset: 3, anchor_length: 3 }];
  await mount({ canvasId: '3', pageId: '9', comment: '41' });
  const anchor = () => document.querySelector('.annotation-anchor[data-annotation-id="41"]');
  await navigate({ canvasId: '3', pageId: '9' });
  expect(anchor()?.textContent).toBe('q41');

  threads = [{ ...threads[0], replies: [reply(501, ME, '<p>fixed</p>')] }];
  await act(async () => {
    window.dispatchEvent(new CustomEvent('chat:ws_message', { detail: { type: 'canvas_annotation', page_id: 9 } }));
  });
  expect(sidebar().querySelector('.AnnotationSidebar__ReplyContent').textContent).toBe('fixed');
  expect(anchor()?.textContent).toBe('q41');
  const scroll = vi.spyOn(anchor(), 'scrollIntoView');
  await click(sidebar().querySelector('.AnnotationSidebar__Card'));
  expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

  await click(sidebar().querySelector('.AnnotationSidebar__ActionBtn--danger'));
  await click(document.querySelector('.ConfirmModal__ConfirmBtn'));
  expect(axios.delete).toHaveBeenCalledWith('/canvases/3/pages/9/annotations/41');
  expect(anchor()).toBeNull();
  expect(document.querySelector('.CanvasPageView__Content p').textContent).toBe('앞에 q41 뒤에');
});

it('편집을 닫으면 수식과 주석이 다시 보이고 같은 본문의 다른 문서에는 이전 주석이 남지 않는다', async () => {
  pageContent = '<p>q41</p><p><span data-type="inline-math" data-latex="x"></span></p>';
  threads = [OPEN_MINE];
  await mount({ canvasId: '3', pageId: '9' });
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true })); });
  expect(document.querySelector('.CanvasPageView__Content')).toBeNull();
  await click(document.querySelector('.CanvasPageView__ActionBtn--secondary'));
  expect(document.querySelector('.annotation-anchor')?.textContent).toBe('q41');
  expect(document.querySelector('.CanvasPageView__Content .katex')).not.toBeNull();
  await navigate({ canvasId: '3', pageId: '10' });
  expect(document.querySelector('.CanvasPageView__Title')?.textContent).toBe('Q');
  expect(document.querySelector('.annotation-anchor')).toBeNull();
  expect(document.querySelector('.CanvasPageView__Content .katex')).not.toBeNull();
});

describe('댓글 알림 링크(?comment=스레드ID)', () => {
  it('문서를 열면서 댓글 패널을 열고 그 스레드를 활성화한 뒤(해결됨 탭이어도) 쿼리를 지운다', async () => {
    await mount({ canvasId: '3', pageId: '9', comment: '42' });
    expect(sidebar()).not.toBeNull();
    expect(activeCard()).toBe('42');
    expect(router.replace).toHaveBeenCalledWith('/canvas/3/9', undefined, { shallow: true });
  });

  it('해결된 스레드 알림으로 옮겨진 뒤 열림 탭으로 바꿨어도, 같은 알림을 다시 누르면 그 스레드를 다시 보여 준다', async () => {
    const activeTab = () => document.querySelector('.AnnotationSidebar__Tab--active')?.textContent;
    const shownCard = (id) => document.querySelector(`.AnnotationSidebar__Card[data-annotation-id="${id}"]`);
    await mount({ canvasId: '3', pageId: '9', comment: '42' });
    await navigate({ canvasId: '3', pageId: '9' });                 // 처리한 쿼리를 지운 주소
    expect(activeTab()).toContain('Resolved');
    await click(btn('Open (1)'));
    expect(shownCard(42)).toBeNull();
    await navigate({ canvasId: '3', pageId: '9', comment: '42' });  // 같은 알림을 다시 누른다
    expect(activeTab()).toContain('Resolved');
    expect(shownCard(42)).not.toBeNull();
    expect(activeCard()).toBe('42');
  });

  it('그 문서를 보고 있을 때 알림을 눌러도 패널을 열고 그 스레드를 띄운다', async () => {
    await mount({ canvasId: '3', pageId: '9' });
    expect(sidebar()).toBeNull();                       // 쿼리가 없으면 패널은 닫힌 채 시작한다
    await navigate({ canvasId: '3', pageId: '9', comment: '41' });
    expect(sidebar()).not.toBeNull();
    expect(activeCard()).toBe('41');
  });
});

describe('답글 수정(useAnnotations 경유)', () => {
  it('저장하면 PATCH하고 목록을 다시 읽어 고친 내용을 보이며 편집창을 닫는다', async () => {
    await mount({ canvasId: '3', pageId: '9', comment: '41' });
    threads = [{ ...OPEN_MINE, replies: [reply(501, ME, '<p>fixed</p>')] }, RESOLVED];   // 서버 반영 후 목록
    await editMyReply('<p>fixed</p>');
    expect(axios.patch).toHaveBeenCalledWith('/canvases/3/pages/9/annotations/41/replies/501', { content: '<p>fixed</p>' });
    expect(editReplyEditor()).toBeUndefined();
    expect(document.querySelector('.AnnotationSidebar__ReplyContent').innerHTML).toBe('<p>fixed</p>');
  });

  it.each([
    ['서버가 거절하면(status:false)', () => axios.patch.mockResolvedValueOnce({
      data: { status: false, code: 'REPLY_NOT_FOUND', category: 'not_found' },
    }), () => errorText('REPLY_NOT_FOUND', 'not_found')],
    ['네트워크가 실패하면', () => axios.patch.mockRejectedValueOnce(new Error('offline')),
      () => i18next.t('canvas.annotations.editFailed')],
  ])('%s 편집창과 고친 내용을 두고 이유를 토스트로 알린다', async (_name, failOnce, expectedMessage) => {
    const toasts = [];
    const onToast = (e) => toasts.push(e.detail);
    window.addEventListener('toast', onToast);
    try {
      await mount({ canvasId: '3', pageId: '9', comment: '41' });
      failOnce();
      await editMyReply('<p>fixed</p>');
      expect(editReplyEditor()?.getHTML()).toBe('<p>fixed</p>');
      expect(toasts).toEqual([expect.objectContaining({ type: 'error', message: expectedMessage() })]);
      expect(expectedMessage()).toBeTruthy();
    } finally {
      window.removeEventListener('toast', onToast);
    }
  });
});
