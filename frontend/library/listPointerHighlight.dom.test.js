// @vitest-environment jsdom
// 멈춘 마우스가 목록 선택을 가로채지 않는다(2026-11-18 사용자 보고: /t 결과가 포인터 밑에 그려지자
// 마우스를 안 움직였는데 3번째 줄이 선택돼 Enter가 그 줄을 골랐다).
// 실측(Chrome·Firefox): 목록이 멈춘 포인터 밑에 그려지면 브라우저는 mouseover만 보내고 mousemove는
// 보내지 않는다. 실제로 한 번 움직여 줄에 들어오면 mouseover와 mousemove가 같은 좌표로 오고,
// mousemove에만 이동량(movementX/Y)이 있다. 그래서 줄 강조는 "좌표가 바뀌었거나 이동량이 있는
// mousemove"에서 옮긴다(usePointerHighlight). 같은 입력을 쓰는 목록 10개를 같은 표로 돈다.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('@/library/_axios', () => ({ axios: { get: vi.fn() }, getBaseURL: () => '' }));
import { axios } from '@/library/_axios';
import SlashCommandMenu from '@/components/Canvas/extensions/SlashCommandMenu';
import { SLASH_COMMANDS } from '@/components/Canvas/extensions/slashCommands';
import TaskRefPopup from '@/components/Canvas/extensions/TaskRefPopup';
import DocRefPopup from '@/components/Canvas/extensions/DocRefPopup';
import IssueRefPopup from '@/components/Canvas/extensions/IssueRefPopup';
import MentionPopup from '@/components/Canvas/extensions/MentionPopup';
import ParentPickerPopup from '@/components/Branch/Tasks/ParentPickerPopup';
import TaskSearchPopup from '@/components/Messenger/TaskSearchPopup';
import DocSearchPopup from '@/components/Messenger/DocSearchPopup';
import IssueSearchPopup from '@/components/Messenger/IssueSearchPopup';
import MentionSearchPopup from '@/components/Messenger/MentionSearchPopup';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const three = (make) => [1, 2, 3].map(make);
const TASKS = three((n) => ({
  task_id: n, branch_id: 1, parent_task_id: null, display_id: `WV-${n}`, title: `task ${n}`,
  status: 'todo', assignees: [],
}));
const DOCS = three((n) => ({ page_id: n, canvas_id: 1, title: `doc ${n}`, canvas_name: 'C' }));
const ISSUES = three((n) => ({ issue_id: n, task_id: n, branch_id: 1, display_id: `WV-${n}`, title: `issue ${n}`, status: 'open' }));
const USERS = three((n) => ({ user_id: n, username: `user${n}`, email: `u${n}@t.test` }));
const RESPONSES = {
  '/chat/task-search': { status: true, tasks: TASKS },
  '/chat/doc-search': { status: true, docs: DOCS },
  '/chat/issue-search': { status: true, issues: ISSUES },
};

let container;
let root;
beforeEach(() => {
  // jsdom에는 scrollIntoView가 없다 (활성 항목 스크롤 effect가 부른다 — commandPalette.dom.test.js와 같음)
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  vi.useFakeTimers();
  axios.get.mockImplementation((url) => Promise.resolve({ data: RESPONSES[url] }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mount(element) {
  await act(async () => { root.render(element); });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); }); // 300ms 디바운스 검색 + 응답
}

const rows = () => [...container.querySelectorAll('li[class*="__Item"]')];
const activeRow = () => rows().findIndex((li) => /__Item--active/.test(li.className));

// relatedTarget 없는 mouseover = 포인터는 그대로인데 그 밑에 줄이 새로 생긴 경우(React onMouseEnter가 뜬다).
// move = [movementX, movementY]. jsdom에는 movementX가 없어 React가 직전 이벤트로 대신 계산하므로
// (테스트 순서에 따라 값이 달라짐) 매번 직접 붙인다. mouseover의 이동량은 실제 브라우저처럼 0이다.
function mouse(type, el, x, y, move = [0, 0]) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, screenX: x, screenY: y, clientX: x, clientY: y });
  Object.defineProperty(ev, 'movementX', { value: move[0] });
  Object.defineProperty(ev, 'movementY', { value: move[1] });
  act(() => { el.dispatchEvent(ev); });
}

// 실제 브라우저의 "한 번 이동해 그 줄에 들어옴" — 같은 좌표의 mouseover + 이동량 있는 mousemove(실측 그대로)
function moveInto(el, x, y, move) {
  mouse('mouseover', el, x, y);
  mouse('mousemove', el, x, y, move);
}

const enterOnInput = () => act(() => {
  container.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
});
const enterOnWindow = () => act(() => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
});

// name, 마운트(onSelect 주입), Enter 누르기, 항목 식별자 키(1·2·3번째 = 1·2·3)
const POPUPS = [
  ['편집기 /t TaskRefPopup', (onSelect) => <TaskRefPopup mode="my" onSelect={onSelect} onClose={() => {}} onDismiss={() => {}} onBack={() => {}} />, enterOnInput, 'task_id'],
  ['편집기 /d DocRefPopup', (onSelect) => <DocRefPopup onSelect={onSelect} onClose={() => {}} onDismiss={() => {}} onBack={() => {}} />, enterOnInput, 'page_id'],
  ['편집기 /i IssueRefPopup', (onSelect) => <IssueRefPopup onSelect={onSelect} onClose={() => {}} onDismiss={() => {}} onBack={() => {}} />, enterOnInput, 'issue_id'],
  ['편집기 @ MentionPopup', (onSelect) => <MentionPopup keyword="" members={USERS} onSelect={onSelect} onClose={() => {}} />, enterOnWindow, 'user_id'],
  ['상위 태스크 고르기 ParentPickerPopup', (onSelect) => <ParentPickerPopup branchId={1} sourceTask={{ task_id: 99 }} onPick={onSelect} onClose={() => {}} />, enterOnInput, 'task_id'],
  ['메신저 /t TaskSearchPopup', (onSelect) => <TaskSearchPopup keyword="" mode="my" onSelect={onSelect} onClose={() => {}} />, enterOnWindow, 'task_id'],
  ['메신저 /d DocSearchPopup', (onSelect) => <DocSearchPopup keyword="" onSelect={onSelect} onClose={() => {}} />, enterOnWindow, 'page_id'],
  ['메신저 /i IssueSearchPopup', (onSelect) => <IssueSearchPopup keyword="" onSelect={onSelect} onClose={() => {}} />, enterOnWindow, 'issue_id'],
  ['메신저 @ MentionSearchPopup', (onSelect) => <MentionSearchPopup keyword="" roomId={null} members={USERS} onSelect={onSelect} onClose={() => {}} />, enterOnWindow, 'user_id'],
];

describe.each(POPUPS)('%s', (_name, render, pressEnter, idKey) => {
  const picked = (onSelect) => onSelect.mock.calls.map((c) => c[0][idKey]);

  it('결과가 멈춘 포인터 밑에 그려져도(mouseover만) 선택은 맨 위, Enter는 맨 위를 고른다', async () => {
    const onSelect = vi.fn();
    await mount(render(onSelect));
    expect(rows()).toHaveLength(3);
    mouse('mouseover', rows()[2], 500, 300);
    expect(activeRow()).toBe(0);
    pressEnter();
    expect(picked(onSelect)).toEqual([1]);
  });

  it('같은 자리·이동량 0인 mousemove(움직이지 않은 가짜 이동)는 무시한다', async () => {
    await mount(render(vi.fn()));
    mouse('mouseover', rows()[2], 500, 300);
    mouse('mousemove', rows()[2], 500, 300);
    expect(activeRow()).toBe(0);
  });

  it('바깥에서 둘째 줄로 한 번 이동하면 그 이동만으로 선택되고, 바로 Enter가 둘째 줄을 고른다', async () => {
    const onSelect = vi.fn();
    await mount(render(onSelect));
    moveInto(rows()[1], 500, 280, [48, 132]);
    expect(activeRow()).toBe(1);
    pressEnter();
    expect(picked(onSelect)).toEqual([2]);
  });

  it('둘째 줄에서 셋째 줄로 한 번 이동해도 그 이동만으로 선택되고, 바로 Enter가 셋째 줄을 고른다', async () => {
    const onSelect = vi.fn();
    await mount(render(onSelect));
    moveInto(rows()[1], 500, 280, [48, 132]);
    moveInto(rows()[2], 500, 312, [0, 32]);
    expect(activeRow()).toBe(2);
    pressEnter();
    expect(picked(onSelect)).toEqual([3]);
  });

  it('좌표가 바뀐 mousemove는 이동량 정보가 없어도 실제 이동으로 본다', async () => {
    await mount(render(vi.fn()));
    mouse('mouseover', rows()[2], 500, 300);
    mouse('mousemove', rows()[2], 501, 300);
    expect(activeRow()).toBe(2);
  });
});

// 슬래시 메뉴는 선택 줄을 부모(편집기 플러그인·메신저 작성부)가 쥔다 — 같은 하네스로 본다.
// 편집기 쪽 onHover는 ProseMirror 트랜잭션을 내므로, 이미 선택된 줄에서는 다시 부르지 않는다.
function SlashHarness({ onHover }) {
  const [idx, setIdx] = useState(0);
  return (
    <SlashCommandMenu
      commands={SLASH_COMMANDS.slice(0, 3)}
      activeIndex={idx}
      onSelect={() => {}}
      onHover={(i) => { onHover(i); setIdx(i); }}
    />
  );
}

describe('슬래시 메뉴 SlashCommandMenu (편집기·메신저 공용)', () => {
  it('메뉴가 멈춘 포인터 밑에 떠도 선택은 맨 위 그대로다', async () => {
    const onHover = vi.fn();
    await mount(<SlashHarness onHover={onHover} />);
    mouse('mouseover', rows()[2], 500, 300);
    mouse('mousemove', rows()[2], 500, 300);
    expect(onHover).not.toHaveBeenCalled();
    expect(activeRow()).toBe(0);
  });

  it('실제로 움직이면 그 줄로 옮기고, 같은 줄 안에서 더 움직여도 다시 부르지 않는다', async () => {
    const onHover = vi.fn();
    await mount(<SlashHarness onHover={onHover} />);
    mouse('mouseover', rows()[2], 500, 300);
    mouse('mousemove', rows()[2], 501, 300, [1, 0]);
    mouse('mousemove', rows()[2], 502, 300, [1, 0]);
    expect(onHover).toHaveBeenCalledTimes(1);
    expect(onHover).toHaveBeenCalledWith(2);
    expect(activeRow()).toBe(2);
  });

  it('바깥→둘째 줄, 둘째→셋째 줄을 각각 한 번 이동으로 옮겨도 그 줄이 바로 선택된다', async () => {
    const onHover = vi.fn();
    await mount(<SlashHarness onHover={onHover} />);
    moveInto(rows()[1], 500, 280, [48, 132]);
    expect(activeRow()).toBe(1);
    moveInto(rows()[2], 500, 312, [0, 32]);
    expect(activeRow()).toBe(2);
    expect(onHover.mock.calls).toEqual([[1], [2]]);
  });
});
