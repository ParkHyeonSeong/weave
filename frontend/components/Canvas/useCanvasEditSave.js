import { useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { axios } from '@/library/_axios';
import { beginUpdateBlock, useUpdateBlocker } from '@/library/updateSafety';

// 같은 필드의 PATCH가 서버에서 역순으로 적용되지 않도록 앞선 요청을 기다린다.
// 제목과 본문은 따로 저장하며, 편집 중인 동안만 실패한 입력과 재시도 상태를 보관한다.
export default function useCanvasEditSave({ url, savedTitle, deliveryRef, onClose, onTitleSaved }) {
  const { t } = useTranslation();
  const session = useMemo(() => ({ content: {}, title: {}, revision: 0 }), [url]);
  const [status, setStatus] = useState({});
  const [title, setTitle] = useState(null);
  const saving = status.content === 'saving' || status.title === 'saving';
  const titleFailed = status.title === 'error';
  const contentFailed = status.content === 'error';
  useUpdateBlocker('editing', !!url);
  useUpdateBlocker('saving', saving);
  useUpdateBlocker('failed', titleFailed || contentFailed);

  useLayoutEffect(() => {
    session.active = !!url;
    setStatus(prev => prev.title || prev.content ? {} : prev);
    setTitle(null);
    return () => {
      session.active = false;
      clearTimeout(session.content.timer);
      clearTimeout(session.title.timer);
    };
  }, [session, url]);

  function setFieldStatus(key, value) {
    setStatus(prev => prev[key] === value ? prev : { ...prev, [key]: value });
  }

  function skipTitle(value) {
    const { confirmed, uncertain } = session.title;
    return !value || (!uncertain && value === (confirmed ?? savedTitle));
  }

  function flush(key) {
    const field = session[key];
    clearTimeout(field.timer);
    const draft = field.draft;
    if (!draft || draft.request) return draft?.request;
    const previous = field.request;
    async function write() {
      if (previous) await previous;
      if (!session.active || field.draft !== draft) return;
      // 제목을 비우면 변경을 취소한다. 먼저 전송한 제목의 처리 결과까지 기다려야
      // 닫은 뒤의 조회가 서버에 마지막으로 반영된 값을 읽는다.
      if (key === 'title' && skipTitle(draft.value)) {
        field.draft = null;
        setFieldStatus(key, 'saved');
        return;
      }
      setFieldStatus(key, 'saving');
      // 편집 중인 방에는 편집기에서 생성한 본문만 쓸 수 있다. 빈 Typst 원문도 변경이다.
      const data = key === 'content' ? { content: draft.value, origin: 'editor' } : { title: draft.value };
      // 편집기를 떠나도 아직 진행 중인 요청이 있으면 자동 전환을 보류한다.
      const finish = beginUpdateBlock('saving');
      let accepted;
      try {
        const res = await axios.patch(url, data);
        accepted = res.data.status;
      } catch {} finally {
        finish();
      }
      if (!session.active) return;
      if (key === 'title') {
        if (accepted === true) {
          field.confirmed = draft.value;
          field.uncertain = false;
          onTitleSaved(draft.value);
        } else if (accepted !== false) {
          // 명시적인 거절과 달리 응답 유실 후에는 원래 제목으로 돌리는 변경도 저장해야 한다.
          field.uncertain = true;
        }
      }
      if (field.draft !== draft) return;
      if (accepted === true) field.draft = null;
      setFieldStatus(key, accepted === true ? 'saved' : 'error');
    }
    const request = write().finally(() => {
      draft.request = null;
      if (field.request === request) field.request = null;
    });
    field.request = request;
    draft.request = request;
    return request;
  }

  function schedule(key, value) {
    if (!session.active) return;
    const field = session[key];
    session.revision++;
    clearTimeout(field.timer);
    if (key === 'title') {
      setTitle(value);
      if (!field.request && skipTitle(value)) {
        field.draft = null;
        setFieldStatus(key, 'saved');
        return;
      }
    }
    field.draft = { value };
    setFieldStatus(key, 'saving');
    field.timer = setTimeout(() => flush(key), key === 'title' ? 1000 : 5000);
  }

  async function close() {
    if (!session.active || session.closing) return;
    const askedAt = deliveryRef.current.pending ? session.revision : null;
    if (askedAt !== null && !window.confirm(t('collab.leaveConfirm'))) return;
    session.closing = true;
    try {
      // 저장 중 추가된 입력까지 한 번 더 반영한다. 계속 입력 중이거나 실패하면 편집을 유지한다.
      const sent = {};
      for (let i = 0; i < 2; i++) {
        const writes = [];
        for (const key of ['content', 'title']) {
          const { draft } = session[key];
          if (draft && draft !== sent[key]) {
            sent[key] = draft;
            writes.push(flush(key));
          }
        }
        if (!writes.length) break;
        await Promise.all(writes);
        if (!session.active) return;
      }
      if (session.content.draft || session.title.draft) return;
      // 저장을 기다리는 사이 연결이 끊기거나 새 입력이 생길 수 있어 파기 직전에 다시 확인한다.
      if (deliveryRef.current.pending && session.revision !== askedAt && !window.confirm(t('collab.leaveConfirm'))) return;
      onClose();
    } finally {
      session.closing = false;
    }
  }

  function leave() {
    if (!session.active || session.closing || saving) return;
    const warning = deliveryRef.current.pending ? t('collab.leaveConfirm') : t('canvas.status.leaveConfirm');
    if (window.confirm(warning)) onClose();
  }

  const error = titleFailed && contentFailed ? t('canvas.status.bothFailed')
    : titleFailed ? t('canvas.status.titleFailed')
    : contentFailed ? t('canvas.status.contentFailed') : null;
  return {
    title, saving, error, close, leave,
    changeTitle: value => schedule('title', value),
    changeContent: html => schedule('content', html),
  };
}
