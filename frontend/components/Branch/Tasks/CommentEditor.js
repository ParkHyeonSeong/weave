import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditor, EditorContent } from '@tiptap/react';
import { CodeXml } from 'lucide-react';
import { useEditorRefHydration } from '@/library/refHydration';
import { errorText } from '@/library/errorText';
import { buildCommentEditorExtensions } from './commentEditorExtensions';
import { buildMarkdownExtensions } from '@/library/markdownCodec';
import { MarkdownClipboardExtension } from '@/components/Canvas/extensions/MarkdownClipboardExtension';
import { slashCommandPluginKey } from '@/components/Canvas/extensions/SlashCommandsExtension';
import RawMarkdownEditor from '@/components/common/RawMarkdownEditor';
import RawModeBadge from '@/components/common/RawModeBadge';
import { useRawMode, htmlForSave } from '@/library/rawMode';
import { TASK_COMMENT_MAX_LENGTH } from '@/library/contentLimits';
import { beginUpdateBlock, notifyUpdateSafety, registerUpdateBlocker } from '@/library/updateSafety';
import { WEAVE_CORE_EXTENSION_OPTIONS } from '@/library/editorCoreOptions';

/**
 * Lightweight TipTap editor for task comments.
 *
 * Props:
 *   - initialContent: string (HTML)
 *   - placeholder: string
 *   - branchId: number (enables image upload)
 *   - autoFocus: bool
 *   - rawAutoEnter: bool (default true) — false skips raw-mode auto-entry from ui_prefs
 *     for this instance (manual toggle still allowed); see CommentItem.js reply prefill
 *   - onSubmit(html): called on [등록] or Cmd/Ctrl+Enter; receives current HTML.
 *     If it rejects, the editor stays open with the draft and shows the reason below
 *     (err.code/err.category → errorText, else a generic message).
 *   - onCancel(): called on [취소] or Esc. Without it no [취소] is rendered (top-level composer).
 */
export default function CommentEditor({
  initialContent = '',
  placeholder,
  branchId,
  autoFocus = false,
  rawAutoEnter = true,
  onSubmit,
  onCancel,
}) {
  const { t } = useTranslation();
  const resolvedPlaceholder = placeholder ?? t('branchTasks.commentEditor.placeholder');
  // keep latest callbacks in refs so the editor's keydown handler always sees current values
  const submitRef = useRef(onSubmit);
  const cancelRef = useRef(onCancel);
  const editorRef = useRef(null);
  const richRef = useRef(null); // 원문 모드 동안 숨겨 두는 일반 모드 편집기 영역
  // 제출 중 가드: keydown 연타는 리렌더보다 빠르므로 ref가 진실원천, state는 표시용
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  // 마지막 제출 실패(표시용) — 문구는 렌더 시점 locale로 푼다
  const [submitError, setSubmitError] = useState(null);
  useEffect(() => { submitRef.current = onSubmit; }, [onSubmit]);
  useEffect(() => { cancelRef.current = onCancel; }, [onCancel]);

  const extensions = useMemo(
    () => buildMarkdownExtensions([...buildCommentEditorExtensions({ placeholder: resolvedPlaceholder, branchId }), MarkdownClipboardExtension]),
    [resolvedPlaceholder, branchId]
  );

  // 제출 공용 경로 — WYSIWYG 단축키(handleKeyDown)와 submitCurrent([등록]·raw Cmd+Enter)가 사용.
  // 가드/복구 시맨틱은 기존 인라인 로직 그대로 (submittingRef가 진실원천).
  const submitHtml = useCallback((html) => {
    const ed = editorRef.current;
    if (submittingRef.current || html == null) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    if (ed && !ed.isDestroyed) ed.setEditable(false);
    const finishSave = beginUpdateBlock('saving');
    const finish = () => {
      finishSave();
      submittingRef.current = false;
      // 성공 시 부모가 remount/close로 에디터를 unmount함 → destroyed면 no-op
      if (ed && !ed.isDestroyed) {
        ed.setEditable(true);
        setSubmitting(false);
      }
    };
    // 실패 시 부모는 에디터를 닫지 않는다 → 초안은 그대로 두고 이유만 보인다
    const fail = (err) => {
      if (ed && !ed.isDestroyed) setSubmitError(err ?? {});
    };
    try {
      Promise.resolve(submitRef.current?.(html)).catch(fail).finally(finish);
    } catch (err) {
      // onSubmit이 동기 throw해도 가드가 잠기지 않게 즉시 복구
      fail(err);
      finish();
    }
  }, []);
  const submitHtmlRef = useRef(submitHtml);
  useEffect(() => { submitHtmlRef.current = submitHtml; }, [submitHtml]);

  const editor = useEditor({
    coreExtensionOptions: WEAVE_CORE_EXTENSION_OPTIONS,
    immediatelyRender: false,
    extensions,
    content: initialContent,
    onUpdate: notifyUpdateSafety,
    autofocus: autoFocus,
    editorProps: {
      handleKeyDown(view, event) {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          const ed = editorRef.current;
          if (!ed || ed.isEmpty) return true;
          submitHtmlRef.current(htmlForSave(ed, TASK_COMMENT_MAX_LENGTH)); // 일반 모드 저장도 원문이 만든 칩은 A안
          return true;
        }
        if (event.key === 'Escape') {
          // 편집기 단축키가 플러그인보다 먼저 실행되므로 첫 Esc는 메뉴에 넘긴다.
          if (slashCommandPluginKey.getState(view.state)?.active) return false;
          event.preventDefault();
          if (!submittingRef.current) cancelRef.current?.();
          return true;
        }
        return false;
      },
    },
  }, [extensions]);

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // 칩 하이드레이션: 마운트 직후 + 탭 내 태스크 변경 시
  useEditorRefHydration(editor);

  const {
    isRaw, isRawRef, rawText, session, warnings, parseError,
    handleRawChange, toggleRaw, parseCurrentRaw, isRawEmpty,
  } = useRawMode(editor, extensions, true, { autoEnter: rawAutoEnter, limit: TASK_COMMENT_MAX_LENGTH });

  // 원문 입력은 React 렌더 없이 바뀐다. 제출 중에는 숨겨진 일반 편집기가 빈 상태로도 update를 보낸다.
  const canCancel = !!onCancel;
  useLayoutEffect(() => registerUpdateBlocker(() => {
    const hasDraft = isRawRef.current ? !isRawEmpty() : editor && !editor.isDestroyed && !editor.isEmpty;
    return canCancel || hasDraft ? { reason: 'comment' } : null;
  }), [editor, isRawRef, isRawEmpty, canCancel]);

  // 현재 모드의 내용을 제출 — [등록] 버튼과 raw Cmd+Enter 공용.
  // 빈 내용·raw 파싱 실패 차단은 WYSIWYG 단축키(handleKeyDown)와 같은 시맨틱.
  const submitCurrent = () => {
    if (isRaw) {
      if (isRawEmpty()) return; // 기존 ed.isEmpty 차단과 동일
      const res = parseCurrentRaw();
      if (!res.ok || res.html == null) return; // 파싱 실패(방어) — 제출 차단 + 배지
      submitHtml(res.html);
      return;
    }
    if (!editor || editor.isEmpty) return;
    submitHtml(htmlForSave(editor, TASK_COMMENT_MAX_LENGTH));
  };

  // raw 모드 Cmd+Enter/Esc — CodeMirror defaultKeymap의 Mod-Enter(빈 줄 삽입)보다
  // 먼저 잡아야 하므로 조상 캡처 단계에서 가로챈다(캡처는 대상 리스너보다 선행).
  const handleRawKeyDown = (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      submitCurrent();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!submittingRef.current) cancelRef.current?.();
    }
  };

  if (!editor) return null;
  const submitErrorText = submitError
    ? (errorText(submitError.code, submitError.category) ?? t('branchTasks.commentEditor.submitFailed'))
    : null;
  return (
    // data-scroll-top-avoid: 맨 위로 버튼이 이 입력기(등록·취소 버튼 포함)를 덮을 자리에 오면 숨는다
    <div className={`CommentEditor${submitting ? ' CommentEditor--submitting' : ''}`} data-scroll-top-avoid>
      {isRaw && <RawModeBadge warnings={warnings} parseError={parseError} />}
      {isRaw && (
        <div onKeyDownCapture={handleRawKeyDown}>
          <RawMarkdownEditor
            key={session}
            value={rawText}
            onChange={(...args) => { handleRawChange(...args); notifyUpdateSafety(); }}
            placeholder={t('branchTasks.rawEditor.markdownPlaceholder', { placeholder: resolvedPlaceholder })}
            hiddenRef={richRef}
          />
        </div>
      )}
      <div ref={richRef} style={{ display: isRaw ? 'none' : undefined }}>
        <EditorContent editor={editor} />
      </div>
      <div className="CommentEditor__Hint">
        <span>{submitting ? t('branchTasks.commentEditor.submitting') : t('branchTasks.commentEditor.hint')}</span>
        {/* 화면 키보드에는 Cmd/Ctrl+Enter·Esc가 없다 — 터치로도 끝낼 수 있게 버튼을 둔다 */}
        <div className="CommentEditor__Actions">
          <button
            type="button"
            className={`CommentEditor__RawToggle${isRaw ? ' CommentEditor__RawToggle--active' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleRaw}
            title={isRaw ? t('branchTasks.rawEditor.switchToRichText') : t('branchTasks.rawEditor.switchToMarkdown')}
          >
            <CodeXml size={12} />
          </button>
          {onCancel && (
            <button
              type="button"
              className="CommentEditor__CancelBtn"
              onClick={() => { if (!submittingRef.current) cancelRef.current?.(); }}
              disabled={submitting}
            >
              {t('common.actions.cancel')}
            </button>
          )}
          <button
            type="button"
            className="CommentEditor__SubmitBtn"
            onClick={submitCurrent}
            disabled={submitting}
          >
            {t('branchTasks.commentEditor.submit')}
          </button>
        </div>
      </div>
      {submitErrorText && (
        <div className="CommentEditor__Error" role="status" aria-live="polite">{submitErrorText}</div>
      )}
    </div>
  );
}
