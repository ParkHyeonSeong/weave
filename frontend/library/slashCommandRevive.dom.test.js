// @vitest-environment jsdom
// 슬래시 메뉴 오타 복구(2026-11-18 사용자 보고: '/ㅅ'에서 'ㅅ'을 지워도 메뉴가 돌아오지 않음).
// 맞는 명령이 없는 글자가 들어가면 메뉴를 끄지 않고 숨겼다가, 같은 '/' 단어가 다시 맞는 명령을
// 가지면 같은 자리에 되살린다. 숨긴 상태는 active=false — 태스크 설명 blur 저장·원문 모드는
// active만 보고 "메뉴가 열려 있다"고 판단하므로 숨긴 메뉴를 열린 메뉴로 치면 안 된다.
// 편집기 5곳이 같은 SlashCommandsExtension을 쓴다 — 여기서는 스크럼 칸 확장 묶음으로 본다.
import { describe, it, expect, afterEach, vi } from 'vitest';

// 되살린 메뉴에서 /t를 실행하면 태스크 검색 팝업이 열려 검색을 보낸다 — 응답 없이 멈춰 둔다.
vi.mock('@/library/_axios', () => ({ axios: { get: vi.fn(() => new Promise(() => {})) }, getBaseURL: () => '' }));

import { Editor } from '@tiptap/core';
import { buildScrumCellExtensions } from '@/components/Scrum/scrumCellExtensions';
import { slashCommandPluginKey } from '@/components/Canvas/extensions/SlashCommandsExtension';
import { taskRefPluginKey } from '@/components/Canvas/extensions/TaskRefExtension';

let editor;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.innerHTML = '';
});

function makeEditor(content = '<p></p>') {
  editor = new Editor({ extensions: buildScrumCellExtensions({}), content });
  // jsdom엔 레이아웃이 없어 팝업 위치 계산만 스텁 (rawMode.dom.test.js와 같은 방식)
  editor.view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 0 });
  editor.commands.focus('end');
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// 실제 타이핑 경로: handleTextInput(트리거 감지) → 글자 삽입 → 한 틱 뒤 활성화.
// 한글 조합 글자도 문서에는 같은 삽입 트랜잭션으로 들어온다(상태 판단은 apply()가 한다).
async function type(text) {
  for (const ch of text) {
    const { view } = editor;
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(ch, from, to);
    if (!view.someProp('handleTextInput', (f) => f(view, from, to, ch, insert))) view.dispatch(insert());
    await tick();
  }
}

function backspace() {
  const { from } = editor.state.selection;
  editor.view.dispatch(editor.state.tr.delete(from - 1, from));
}

// 실제 키 경로(모든 플러그인 handleKeyDown) — 처리됐으면 true
function press(key) {
  const { view } = editor;
  return !!view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key })));
}

// 슬래시 플러그인만 그 키를 가로채는지 — false면 평소 동작(줄바꿈·커서 이동 등)으로 넘어간다.
// (press()는 Enter를 줄바꿈 keymap이 처리해 true가 되므로 여기에는 못 쓴다)
function slashTakes(key) {
  return !!slashCommandPluginKey.get(editor.state).props.handleKeyDown(editor.view, new KeyboardEvent('keydown', { key }));
}

const slash = () => slashCommandPluginKey.getState(editor.state);
// 팝업 상자(ReactRenderer 요소)가 body에 붙어 있는가. 화면 없는 편집기에서는 React가 안쪽 목록을
// 그리지 않으므로(EditorContent 없음) 상자 유무 + 상태의 query로 본다 — 보이는 명령은
// filterSlashCommands(query)가 정한다(rawMode.dom.test.js와 같은 방식).
const popupOpen = () => document.body.querySelector('.react-renderer') !== null;

describe('오타를 지우면 메뉴가 다시 뜬다', () => {
  it('한글 오타 /ㅅ → ㅅ 지움 → 같은 자리에 다시 뜨고, t로 평소처럼 걸러진다', async () => {
    makeEditor();
    await type('/');
    expect(popupOpen()).toBe(true);
    await type('ㅅ');
    expect(slash().active).toBe(false);
    expect(popupOpen()).toBe(false);
    backspace();
    expect(slash()).toMatchObject({ active: true, query: '/', index: 0 });
    expect(popupOpen()).toBe(true);
    await type('t');
    expect(slash()).toMatchObject({ active: true, query: '/t' });
    expect(popupOpen()).toBe(true);
  });

  it('영문 오타 /x도, 맞다가 틀린 /tx도 지우면 되살아난다', async () => {
    makeEditor();
    await type('/x');
    backspace();
    expect(slash()).toMatchObject({ active: true, query: '/' });
    await type('tx');
    expect(popupOpen()).toBe(false);
    backspace();
    expect(slash()).toMatchObject({ active: true, query: '/t' });
    expect(popupOpen()).toBe(true);
  });

  it('되살린 메뉴의 Enter는 맨 위 /t를 실행한다 (내 태스크 검색으로 전환, /t 글자 삭제)', async () => {
    makeEditor();
    await type('/ㅅ');
    backspace();
    await type('t');
    expect(press('Enter')).toBe(true);
    expect(slash().active).toBe(false);
    expect(taskRefPluginKey.getState(editor.state)).toMatchObject({ active: true, mode: 'my' });
    expect(editor.state.doc.textContent).toBe('');
  });
});

describe('숨긴 동안', () => {
  it('메뉴가 안 보이면 Enter·Tab·방향키·Esc를 가로채지 않는다', async () => {
    makeEditor();
    await type('/ㅅ');
    for (const key of ['Enter', 'Tab', 'ArrowDown', 'ArrowUp', 'Escape']) expect(slashTakes(key)).toBe(false);
  });

  it('숨긴 상태는 열린 메뉴가 아니다 — /usr처럼 평범한 글을 쳐도 active=false', async () => {
    makeEditor();
    await type('/usr/bin');
    expect(slash().active).toBe(false);
    expect(popupOpen()).toBe(false);
  });
});

describe('끝난 단어는 지워도 되살리지 않는다', () => {
  it('스페이스로 끝낸 뒤', async () => {
    makeEditor();
    await type('/ㅅ ');
    backspace();
    backspace();
    expect(editor.state.doc.textContent).toBe('/');
    expect(slash().active).toBe(false);
    expect(popupOpen()).toBe(false);
  });

  it('보이는 메뉴를 Esc로 닫은 뒤', async () => {
    makeEditor();
    await type('/');
    expect(press('Escape')).toBe(true);
    await type('x');
    backspace();
    expect(slash().active).toBe(false);
  });

  it('줄을 바꾼 뒤', async () => {
    makeEditor();
    await type('/ㅅ');
    editor.commands.splitBlock();
    editor.commands.joinBackward();
    backspace();
    expect(editor.state.doc.textContent).toBe('/');
    expect(slash().active).toBe(false);
  });

  it('커서를 다른 문단으로 옮겨 입력한 뒤', async () => {
    makeEditor('<p>abc</p><p></p>');
    await type('/ㅅ');
    editor.commands.setTextSelection(4); // 'abc' 끝
    await type('d');
    editor.commands.focus('end');
    backspace();
    expect(editor.state.doc.child(1).textContent).toBe('/');
    expect(slash().active).toBe(false);
  });

  it('내용 전체 교체(원문 모드에서 돌아오기·원격 반영과 같은 경로) 뒤', async () => {
    makeEditor();
    await type('/ㅅ');
    editor.commands.setContent('<p>/t</p>');
    editor.commands.focus('end');
    await type('a');
    expect(editor.state.doc.textContent).toBe('/ta');
    expect(slash().active).toBe(false);
    expect(popupOpen()).toBe(false);
  });
});
