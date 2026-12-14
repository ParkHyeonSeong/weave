// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { axios } from '@/library/_axios';
import TaskDescriptionEditor from '@/components/Branch/Tasks/TaskDescriptionEditor';
import CommentEditor from '@/components/Branch/Tasks/CommentEditor';
import IssueEditor from '@/components/Branch/Tasks/IssueEditor';
import CanvasCollabEditor from '@/components/Canvas/CanvasCollabEditor';
import ScrumCell from '@/components/Scrum/ScrumCell';
import { fragmentHasContent } from './scrumCellContent';

vi.mock('@/library/_axios', () => ({
  axios: { get: vi.fn(), post: vi.fn(async () => ({ data: { status: false } })) },
  getBaseURL: () => '',
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const RESULTS = {
  '/chat/issue-search': { issues: [
    { branch_id: 5, task_id: 11, issue_id: 30, display_id: 'WV-11', title: '로그인 지연', status: 'open' },
    { branch_id: 5, task_id: 11, issue_id: 31, display_id: 'WV-11', title: '로그인 오류', status: 'closed' },
  ] },
  '/chat/doc-search': { docs: [
    { canvas_id: 4, page_id: 76, title: '설계', canvas_name: '회원' },
    { canvas_id: 5, page_id: 77, title: '설계', canvas_name: '제품' },
  ] },
};

let root;
let ydoc;
let opened;
const recordClick = (e) => opened.push(e.detail);
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.scrollIntoView = () => {};
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  opened = [];
  window.addEventListener('canvas:ref_click', recordClick);
  axios.get.mockReset().mockImplementation(async (url) => ({ data: { status: true, ...RESULTS[url] } }));
});

afterEach(async () => {
  window.removeEventListener('canvas:ref_click', recordClick);
  await act(async () => root.unmount());
  await advance(32); // 되살린 슬래시 메뉴의 예약 프레임까지 비운 뒤 실제 타이머로 돌린다.
  ydoc?.destroy();
  ydoc = null;
  vi.clearAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

async function mount(element) {
  await act(async () => root.render(element));
  const editor = document.querySelector('.ProseMirror').editor;
  editor.view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 0 });
  if (editor.isEditable) act(() => { editor.view.focus(); });
  return editor;
}

// 실제 키 입력처럼 트리거 감지 후 문서에 글자를 넣어야 다음 틱에 슬래시 메뉴가 열린다.
async function type(editor, text) {
  for (const ch of text) {
    act(() => {
      const { view } = editor;
      const { from, to } = view.state.selection;
      const insert = () => view.state.tr.insertText(ch, from, to);
      if (!view.someProp('handleTextInput', (f) => f(view, from, to, ch, insert))) view.dispatch(insert());
    });
    await advance(1);
  }
}

function press(target, key, options = {}) {
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })); });
}

async function search(editor, command) {
  await type(editor, '/');
  expect([...document.querySelectorAll('.SlashCommandMenu__Cmd')].map((el) => el.textContent))
    .toEqual(['/t', '/ta', '/d', '/i', '/m']);
  await type(editor, command.slice(1));
  press(editor.view.dom, 'Enter');
  await advance(32); // 검색창에 포커스가 옮겨진 뒤 blur 저장 예약까지 기다린다.
  const input = document.querySelector(command === '/i' ? '.IssueRefPopup input' : '.DocRefPopup input');
  expect(document.querySelectorAll('.IssueRefPopup, .DocRefPopup')).toHaveLength(1);
  expect(document.activeElement).toBe(input);
  return input;
}

function changeKeyword(input, q) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, q);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pickSecond(editor, command) {
  const input = await search(editor, command);
  const issue = command === '/i';
  const q = issue ? '로그인' : '설계';
  changeKeyword(input, q);
  await advance(300);
  expect(axios.get).toHaveBeenCalledWith(issue ? '/chat/issue-search' : '/chat/doc-search', { params: { q } });
  press(input, 'ArrowDown');
  press(input, 'Enter');
  await advance(1);
  expect(document.activeElement).toBe(editor.view.dom);
}

it.each(['캔버스', '스크럼'])('%s에서 같은 태스크의 두 번째 이슈와 다른 캔버스의 동명 문서를 각각 연다', async (surface) => {
  ydoc = new Y.Doc();
  const editor = await mount(surface === '스크럼'
    ? <ScrumCell ydoc={ydoc} fragmentKey="1:0:plan" members={[]} />
    : <CanvasCollabEditor ydoc={ydoc} provider={{ awareness: new Awareness(ydoc) }} canvasId={3} />);
  await pickSecond(editor, '/i');
  await type(editor, ' ');
  await pickSecond(editor, '/d');
  const [issue, , doc] = editor.getJSON().content[0].content;
  expect(issue).toMatchObject({ type: 'issueRef', attrs: {
    branchId: 5, taskId: 11, issueId: 31, displayId: 'WV-11', title: '로그인 오류', status: 'closed',
  } });
  expect(doc).toMatchObject({ type: 'docRef', attrs: { canvasId: 5, pageId: 77, title: '설계', canvasName: '제품' } });
  editor.view.dom.querySelector('[data-issue-ref]').click();
  editor.view.dom.querySelector('[data-doc-ref]').click();
  expect(opened).toEqual([
    { type: 'issue', data: { branchId: 5, taskId: 11, issueId: 31 } },
    { type: 'doc', data: { canvasId: 5, pageId: 77 } },
  ]);
});

it('이슈만 쓴 스크럼 칸이 새 Yjs 문서에서도 작성 상태로 남고 요약 칸에서 열린다', async () => {
  const key = '1:0:plan';
  ydoc = new Y.Doc();
  const editor = await mount(<ScrumCell ydoc={ydoc} fragmentKey={key} members={[]} />);
  await pickSecond(editor, '/i');
  const saved = editor.getJSON();
  const next = new Y.Doc();
  Y.applyUpdate(next, Y.encodeStateAsUpdate(ydoc));
  const reopened = await mount(<ScrumCell ydoc={next} fragmentKey={key} members={[]} editable={false} />);
  ydoc.destroy();
  ydoc = next;
  expect(fragmentHasContent(next.getXmlFragment(key))).toBe(true);
  expect(reopened.getJSON()).toEqual(saved);
  reopened.view.dom.querySelector('[data-issue-ref]').click();
  expect(opened).toEqual([{ type: 'issue', data: { branchId: 5, taskId: 11, issueId: 31 } }]);
});

it.each(['/', '/d', '/i'])('태스크 설명에 %s를 쓴 채 메뉴 밖으로 나가면 입력한 그대로 한 번 저장한다', async (command) => {
  const onSave = vi.fn();
  const editor = await mount(<TaskDescriptionEditor branchId={3} onSave={onSave} />);
  await type(editor, '초안 ' + command);
  expect(document.querySelector('.SlashCommandMenu')).not.toBeNull();
  expect(onSave).not.toHaveBeenCalled();
  act(() => { editor.view.dom.blur(); });
  await advance(32);
  expect(onSave.mock.calls).toEqual([[`<p>초안 ${command}</p>`]]);
});

it.each([
  ['머리글', '.SlashCommandMenu__Header'],
  ['목록 여백', '.SlashCommandMenu__List'],
])('태스크 설명에서 슬래시 메뉴 %s을 눌러도 이어 입력하고 명령을 선택할 수 있다', async (_, selector) => {
  const onSave = vi.fn();
  const editor = await mount(<TaskDescriptionEditor branchId={3} onSave={onSave} />);
  const mouseDown = (target) => act(() => {
    // jsdom에서는 mousedown이 취소되지 않아도 자동으로 blur가 발생하지 않는다.
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    if (target.dispatchEvent(event)) document.activeElement.blur();
  });
  await type(editor, '초안 /');
  mouseDown(document.querySelector(selector));
  await advance(32);
  expect(onSave).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(editor.view.dom);
  expect(editor.getText()).toBe('초안 /');

  await type(editor, 'd');
  mouseDown(document.querySelector('.SlashCommandMenu__Item'));
  await advance(32);
  expect(document.activeElement).toBe(document.querySelector('.DocRefPopup input'));
  expect(onSave).not.toHaveBeenCalled();
  mouseDown(document.body);
  await advance(32);
  expect(onSave.mock.calls).toEqual([['<p>초안 </p>']]);
});

it('태스크 설명에서 빈 검색을 지워 메뉴로 돌아오면 편집을 유지하고 바깥에서 저장한다', async () => {
  const onSave = vi.fn();
  const editor = await mount(<TaskDescriptionEditor branchId={3} onSave={onSave} />);
  await type(editor, '초안 ');
  press(await search(editor, '/i'), 'Backspace');
  await advance(32);
  expect(document.activeElement).toBe(editor.view.dom);
  expect(onSave).not.toHaveBeenCalled();
  act(() => { editor.view.dom.blur(); });
  await advance(1);
  expect(onSave.mock.calls).toEqual([['<p>초안 /</p>']]);
});

it('태스크 설명에서 문서와 이슈를 선택하고 이어 쓴 뒤 바깥을 클릭할 때만 한 번 저장한다', async () => {
  const onSave = vi.fn();
  const editor = await mount(<TaskDescriptionEditor branchId={3} onSave={onSave} />);
  await pickSecond(editor, '/d');
  await type(editor, ' ');
  await pickSecond(editor, '/i');
  await type(editor, ' 확인');
  expect(onSave).not.toHaveBeenCalled();
  act(() => { editor.view.dom.blur(); });
  await advance(1);
  expect(onSave).toHaveBeenCalledTimes(1);
  const [html] = onSave.mock.calls[0];
  expect(html).toContain('data-page-id="77"');
  expect(html).toContain('data-issue-id="31"');
  expect(html).toContain('확인');
});

it.each(['/d', '/i'])('태스크 설명 %s 검색 취소 후 이어 쓰고 검색창 밖으로 나가면 저장한다', async (command) => {
  const onSave = vi.fn();
  const editor = await mount(<TaskDescriptionEditor branchId={3} onSave={onSave} />);
  press(await search(editor, command), 'Escape');
  await advance(1);
  expect(document.activeElement).toBe(editor.view.dom);
  await type(editor, '초안 ');
  const input = await search(editor, command);
  // 상위 태스크 화면이 데이터를 받아 다시 그려지면 같은 편집기에도 새 저장 콜백이 전달된다.
  const latestSave = vi.fn();
  await act(async () => root.render(<TaskDescriptionEditor branchId={3} onSave={latestSave} />));
  expect(onSave).not.toHaveBeenCalled();
  expect(latestSave).not.toHaveBeenCalled();
  act(() => { input.blur(); });
  await advance(1);
  expect(latestSave.mock.calls).toEqual([['<p>초안 </p>']]);
});

it.each(['/', '/d', '/i', '@'])('댓글 %s 메뉴에서 첫 Esc는 메뉴만 닫고 다음 Esc로 작성을 취소한다', async (command) => {
  const onCancel = vi.fn();
  const editor = await mount(<CommentEditor branchId={3} onCancel={onCancel} />);
  await type(editor, '초안 ' + command);
  const selector = command === '@' ? '.MentionPopup' : '.SlashCommandMenu';
  expect(document.querySelector(selector)).not.toBeNull();
  press(document.activeElement, 'Escape');
  expect(onCancel).not.toHaveBeenCalled();
  expect(document.querySelector(selector)).toBeNull();
  expect(editor.getText()).toBe('초안 ' + command);
  press(document.activeElement, 'Escape');
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('취소 버튼이 없는 첫 댓글도 Esc로 메뉴를 닫고 이어 쓴 뒤 Ctrl+Enter로 전송한다', async () => {
  const onSubmit = vi.fn();
  const editor = await mount(<CommentEditor branchId={3} onSubmit={onSubmit} />);
  await type(editor, '초안 /i');
  expect(document.querySelector('.SlashCommandMenu')).not.toBeNull();
  press(document.activeElement, 'Escape');
  expect(document.querySelector('.SlashCommandMenu')).toBeNull();
  await type(editor, ' 안내');
  expect(onSubmit).not.toHaveBeenCalled();
  press(document.activeElement, 'Enter', { ctrlKey: true });
  await advance(1);
  expect(onSubmit.mock.calls).toEqual([['<p>초안 /i 안내</p>']]);
});

it.each([
  ['/d', '.DocRefPopup input'],
  ['/i', '.IssueRefPopup input'],
  ['/m', '.MathEditPopover textarea'],
])('댓글 %s 입력창을 열자마자 Esc를 눌러도 팝업만 닫고 초안으로 돌아온다', async (command, selector) => {
  const onCancel = vi.fn();
  const editor = await mount(<CommentEditor branchId={3} onCancel={onCancel} />);
  await type(editor, '초안 ' + command);
  press(editor.view.dom, 'Enter');
  await advance(0); // 다음 화면 프레임을 기다리지 않고 바로 다음 키를 입력한다.
  expect(document.querySelector(selector)).not.toBeNull();
  press(document.activeElement, 'Escape');
  await advance(32);
  expect(onCancel).not.toHaveBeenCalled();
  expect(document.querySelector(selector)).toBeNull();
  expect(document.activeElement).toBe(editor.view.dom);
  expect(editor.getHTML()).toBe('<p>초안 </p>');
});

it('댓글에서 문서·이슈 선택 Enter는 전송하지 않고 등록 버튼이 두 참조를 함께 제출한다', async () => {
  const onSubmit = vi.fn();
  const editor = await mount(<CommentEditor branchId={3} onSubmit={onSubmit} />);
  await pickSecond(editor, '/d');
  await type(editor, ' ');
  await pickSecond(editor, '/i');
  expect(onSubmit).not.toHaveBeenCalled();
  await act(async () => document.querySelector('.CommentEditor__SubmitBtn').click());
  expect(onSubmit).toHaveBeenCalledTimes(1);
  const [html] = onSubmit.mock.calls[0];
  expect(html).toContain('data-page-id="77"');
  expect(html).toContain('data-issue-id="31"');
});

it.each(['/d', '/i'])('댓글 %s 검색에서 한글 조합 Enter는 선택하지 않고 빈 입력의 Backspace는 메뉴로 돌아간다', async (command) => {
  const editor = await mount(<CommentEditor branchId={3} onSubmit={vi.fn()} />);
  const input = await search(editor, command);
  await advance(300);
  press(input, 'Enter', { isComposing: true });
  expect(document.activeElement).toBe(input);
  press(input, 'Backspace');
  expect(document.querySelector('.SlashCommandMenu')).not.toBeNull();
  expect(editor.getText()).toBe('/');
});

it.each([
  ['이슈 본문·댓글', { branchId: 3, rawModeEnabled: true }, '/i', '/d'],
  ['캔버스 주석', { canvasId: 3 }, '/d', '/i'],
])('%s에서 참조만 있는 글도 저장 가능하고 두 종류를 함께 넣을 수 있다', async (_, props, first, second) => {
  const ref = createRef();
  const editor = await mount(<IssueEditor {...props} ref={ref} />);
  await pickSecond(editor, first);
  expect(ref.current.isEmpty()).toBe(false);
  await type(editor, ' ');
  await pickSecond(editor, second);
  const html = ref.current.getHTML();
  expect(html).toContain('data-page-id="77"');
  expect(html).toContain('data-issue-id="31"');
});

it.each(['/d', '/i'])('이슈에서 %s 검색어를 바꾼 직후나 결과가 없을 때 Enter가 이전 항목을 삽입하지 않는다', async (command) => {
  const editor = await mount(<IssueEditor branchId={3} content="<p>초안</p>" />);
  const draft = editor.getHTML();
  const input = await search(editor, command);
  await advance(300);
  expect(document.querySelectorAll('.DocRefPopup__Item, .IssueRefPopup__Item')).toHaveLength(2);
  axios.get.mockResolvedValueOnce({ data: { status: true, docs: [], issues: [] } });
  changeKeyword(input, '결과 없음');
  press(input, 'Enter');
  expect(document.activeElement).toBe(input);
  await advance(300);
  press(input, 'Enter');
  expect(document.activeElement).toBe(input);
  press(input, 'Escape');
  expect(editor.getHTML()).toBe(draft);
});

it('태스크 댓글에서 늦게 도착한 첫 응답이 새 문서 검색 결과를 덮지 않는다', async () => {
  const editor = await mount(<CommentEditor branchId={3} onSubmit={vi.fn()} />);
  let finishFirst;
  axios.get.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
  const input = await search(editor, '/d');
  await advance(300);
  changeKeyword(input, '설계');
  await advance(300);
  await act(async () => { finishFirst({ data: { status: true, docs: [] } }); });
  press(input, 'Enter');
  expect(editor.getHTML()).toContain('data-page-id="76"');
});
