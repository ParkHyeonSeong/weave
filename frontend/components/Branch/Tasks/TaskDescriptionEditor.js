import { useEffect, useRef, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditor, EditorContent } from '@tiptap/react';
import { taskRefPluginKey } from '@/components/Canvas/extensions/TaskRefExtension';
import { docRefPluginKey } from '@/components/Canvas/extensions/DocRefExtension';
import { issueRefPluginKey } from '@/components/Canvas/extensions/IssueRefExtension';
import { mathEditPluginKey } from '@/components/Canvas/extensions/mathExtensions';
import CanvasEditorToolbar from '@/components/Canvas/CanvasEditorToolbar';
import { useEditorRefHydration } from '@/library/refHydration';
import { buildTaskDescriptionExtensions } from './taskDescriptionExtensions';
import { buildMarkdownExtensions } from '@/library/markdownCodec';
import { MarkdownClipboardExtension } from '@/components/Canvas/extensions/MarkdownClipboardExtension';
import RawMarkdownEditor from '@/components/common/RawMarkdownEditor';
import RawModeBadge from '@/components/common/RawModeBadge';
import { useRawMode } from '@/library/rawMode';
import { useUpdateBlocker } from '@/library/updateSafety';
import { WEAVE_CORE_EXTENSION_OPTIONS } from '@/library/editorCoreOptions';
import { TaskSaveRecovery, useTaskDraftSave } from './TaskSaveRecovery';

// 슬래시 메뉴는 편집기에 포커스를 둔다. 별도 입력창으로 이동할 때만 저장을 미룬다.
function hasPopupInput(state) {
  return taskRefPluginKey.getState(state)?.active ||
    docRefPluginKey.getState(state)?.active ||
    issueRefPluginKey.getState(state)?.active ||
    mathEditPluginKey.getState(state)?.active;
}

export default function TaskDescriptionEditor({ content, onSave, onClose, branchId }) {
  useUpdateBlocker('editing', true);
  const { t } = useTranslation();
  const { changed, save, failed, cancel } = useTaskDraftSave(content ?? null, onSave, onClose);
  const richRef = useRef(null); // 원문 모드 동안 숨겨 두는 일반 모드 편집기 영역

  const extensions = useMemo(
    () => buildMarkdownExtensions([...buildTaskDescriptionExtensions({ branchId }), MarkdownClipboardExtension]),
    [branchId]
  );

  const editor = useEditor({
    coreExtensionOptions: WEAVE_CORE_EXTENSION_OPTIONS,
    immediatelyRender: false,
    extensions,
    content: content || '',
    onUpdate: changed,
  });

  // 칩 하이드레이션: 마운트 직후 + 탭 내 태스크 변경 시
  useEditorRefHydration(editor);

  const {
    isRaw, isRawRef, rawText, session, warnings, parseError,
    handleRawChange, toggleRaw, parseCurrentRaw,
  } = useRawMode(editor, extensions);

  // blur 시 저장
  useEffect(() => {
    if (!editor) return;

    const handleBlur = () => {
      // raw 전환으로 EditorContent가 숨겨질 때의 blur — 저장은 raw 쪽 blur가 담당
      if (isRawRef.current) return;
      if (hasPopupInput(editor.state)) return;
      save(editor.isEmpty ? null : editor.getHTML());
    };

    editor.on('blur', handleBlur);
    return () => editor.off('blur', handleBlur);
  }, [editor, save, isRawRef]);

  // 외부 클릭으로 팝업이 dismiss되면 포커스가 에디터로 돌아오지 않아 blur 저장이
  // 영영 안 일어난다. 팝업 활성→비활성 전환을 감지해, 한 틱 뒤에도 에디터가
  // 포커스를 못 받았으면(=Esc/칩 선택이 아닌 dismiss) 바깥 클릭과 동일하게 저장한다.
  useEffect(() => {
    if (!editor) return;
    // 검색 중 부모가 새 onSave를 넘겨도 다음 닫힘을 놓치지 않는다.
    let wasPopupActive = hasPopupInput(editor.state);
    const handleTransaction = ({ editor: ed }) => {
      const popupActive = hasPopupInput(ed.state);
      // exitRaw()의 setContent(전체 doc 교체)도 이 핸들러를 동기 통과한다 — 그때는
      // isRawRef.current가 아직 true(exitRaw가 setContent 다음 줄에서 false로
      // 내림)라 여기서 걸러진다. setTimeout 안의 isRawRef.current는 실행 시점엔
      // 이미 false로 내려가 있어 무력하므로, 예약 여부를 여기서 동기적으로 가른다.
      if (wasPopupActive && !popupActive && !isRawRef.current) {
        setTimeout(() => {
          if (editor.isDestroyed || editor.isFocused || isRawRef.current) return;
          save(editor.isEmpty ? null : editor.getHTML());
        }, 0);
      }
      wasPopupActive = popupActive;
    };
    editor.on('transaction', handleTransaction);
    return () => editor.off('transaction', handleTransaction);
  }, [editor, save, isRawRef]);

  // raw 상태 blur → parse → onSave(html). 기존 blur 자동저장 시맨틱 유지.
  const handleRawBlur = useCallback(() => {
    // exitRaw로 CodeMirror가 언마운트될 때 EditorView.destroy()가 focus 중이던
    // contentDOM에 blur()를 걸어(@codemirror/view 실측) 이 핸들러가 다시 불린다 —
    // exitRaw는 이미 isRawRef.current를 동기적으로 false로 내려놓으므로, 그 시점엔
    // 라운드트립일 뿐 저장 대상이 아니다(exitRaw는 setContent만, 저장 안 함).
    if (!isRawRef.current) return;
    const res = parseCurrentRaw();
    if (!res.ok) return; // 파싱 실패(방어) — 저장 차단, RawModeBadge가 표시, raw 텍스트 보존
    save(res.html);
  }, [parseCurrentRaw, save, isRawRef]);

  const onRawChange = useCallback((...args) => {
    changed();
    handleRawChange(...args);
  }, [changed, handleRawChange]);

  if (!editor) return null;

  const retry = () => {
    if (!isRawRef.current) return save(editor.isEmpty ? null : editor.getHTML(), true);
    const res = parseCurrentRaw();
    if (res.ok) return save(res.html, true);
  };

  return (
    // data-scroll-top-avoid: 맨 위로 버튼이 편집기·툴바를 덮을 자리에 오면 숨는다
    <div className="TaskDescEditor" data-scroll-top-avoid>
      <CanvasEditorToolbar
        editor={editor}
        rawModeEnabled
        rawModeActive={isRaw}
        onToggleRawMode={toggleRaw}
      />
      {isRaw && <RawModeBadge warnings={warnings} parseError={parseError} />}
      {isRaw && (
        <RawMarkdownEditor
          key={session}
          value={rawText}
          onChange={onRawChange}
          onBlur={handleRawBlur}
          placeholder={t('branchTasks.rawEditor.markdownPlaceholder', { placeholder: t('branchTasks.detail.addDescription') })}
          hiddenRef={richRef}
        />
      )}
      <div ref={richRef} style={{ display: isRaw ? 'none' : undefined }}>
        <EditorContent editor={editor} className="TaskDescEditor__Content" />
      </div>
      {failed && <TaskSaveRecovery onRetry={retry} onCancel={cancel} />}
    </div>
  );
}
