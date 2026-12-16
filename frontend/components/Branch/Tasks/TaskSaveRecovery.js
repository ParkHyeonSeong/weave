import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { beginUpdateBlock, useUpdateBlocker } from '@/library/updateSafety';
import { sessionUser } from '@/hooks/useUpdateTransition';

// 제목·설명·직접 입력한 필드는 입력창이 초안을 소유한다. 저장 중 다시 입력하면
// 먼저 보낸 응답이 편집을 끝내지 못하며, 그 사이 여러 번 blur돼도 마지막 값만 이어 저장한다.
export function useTaskDraftSave(serverValue, onSave, onClose) {
  const [failure, setFailure] = useState(null);
  const failed = !!failure;
  useUpdateBlocker('failed', failed);
  const submitted = useRef(false);
  const pending = useRef(null);
  useLayoutEffect(() => () => {
    // 패널을 닫아도 blur로 이미 제출한 다음 값은 저장하되 닫힌 편집기는 건드리지 않는다.
    if (pending.current) pending.current.closed = true;
  }, []);

  // 응답을 잃어 직접 다시 확인한 경우, 같은 내용이 이미 저장됐다면 쓰기를 반복하지 않는다.
  useLayoutEffect(() => {
    if (failure && submitted.current && serverValue === failure.value) {
      setFailure(null);
      onClose?.();
    }
  }, [failure, serverValue, onClose]);

  const changed = useCallback(() => { submitted.current = false; }, []);
  const save = useCallback(async (value, retry = false) => {
    if (!retry && (submitted.current || failed)) return;
    submitted.current = true;
    if (pending.current) {
      const batch = pending.current;
      batch.next = batch.writing.value === value ? null : { value, onSave };
      // 첫 PATCH의 보류가 끝나고 다음 PATCH를 시작하는 사이에도 전환을 막는다.
      if (batch.next) batch.finish ??= beginUpdateBlock('saving');
      return;
    }
    const batch = { writing: { value, onSave }, userId: sessionUser() };
    pending.current = batch;
    setFailure(null);
    try {
      while (batch.writing) {
        const attempt = batch.writing;
        const result = attempt.onSave(attempt.value);
        const ok = result == null || (await result);
        if (pending.current !== batch || batch.userId !== sessionUser()) return;
        batch.writing = batch.next;
        batch.next = null;
        if (batch.writing || batch.closed || !submitted.current) continue;
        if (!ok) setFailure({ value: attempt.value });
        else onClose?.();
      }
    } finally {
      if (pending.current === batch) pending.current = null;
      batch.finish?.();
    }
  }, [failed, onSave, onClose]);

  const cancel = () => {
    pending.current = null;
    setFailure(null);
    onClose?.();
  };
  return { changed, save, failed, cancel };
}

export function TaskSaveRecovery({ onRetry, onCancel }) {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    try { await onRetry(); } finally { setChecking(false); }
  };
  return (
    <div className="TaskSaveRecovery" role="alert">
      {onCancel ? (
        <>
          {t('branchTasks.detail.saveFailed')}
          <button type="button" className="TaskSaveRecovery__Retry" onClick={onRetry}>
            {t('branchTasks.detail.saveAgain')}
          </button>
          <button type="button" className="TaskSaveRecovery__Cancel" onClick={onCancel}>
            {t('branchTasks.detail.discardChanges')}
          </button>
        </>
      ) : (
        <>
          {t('branchTasks.detail.saveUnconfirmed')}
          <button type="button" className="TaskSaveRecovery__Recheck" disabled={checking} onClick={check}>
            {t('branchTasks.detail.checkAgain')}
          </button>
        </>
      )}
    </div>
  );
}

export function TaskTitle({ view, title, updateField }) {
  const [draft, setDraft] = useState(null);
  useUpdateBlocker('editing', draft != null);
  const { changed, save, failed, cancel } = useTaskDraftSave(
    title,
    (value) => !value || value === title || updateField('title', value),
    () => setDraft(null),
  );
  if (draft == null) {
    const Heading = view === 'TaskFullPage' ? 'h1' : 'h2';
    return (
      <Heading className={view + '__Title'} onClick={() => { changed(); setDraft(title); }}>
        {title}
      </Heading>
    );
  }
  const retry = () => save(draft.trim(), true);
  return (
    <>
      <input
        className={view + '__TitleInput'}
        value={draft}
        onChange={(e) => { changed(); setDraft(e.target.value); }}
        onBlur={() => save(draft.trim())}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            if (failed) retry();
            else e.currentTarget.blur();
          }
          if (e.key === 'Escape') cancel();
        }}
        autoFocus
      />
      {failed && <TaskSaveRecovery onRetry={retry} onCancel={cancel} />}
    </>
  );
}
