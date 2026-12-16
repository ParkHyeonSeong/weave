import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ArrowUp, ArrowDown } from 'lucide-react';
import { showToast } from './Toast';
import useServiceUpdate from '@/hooks/useServiceUpdate';
import useUpdateTransition, { SCRUM, sessionUser, screenReady, currentBlocker } from '@/hooks/useUpdateTransition';
import { readTabVersion } from '@/library/updateVersion';
import { completeUpdateResume, readUpdateResume } from '@/library/updateResume';
import { blockScrum, unblockScrum, useScrumBlocked, protectScrumPeriod } from '@/library/scrumUpdate';

const reloadPage = () => window.location.reload();

function UpdateMark() {
  return (
    <svg className="ServiceUpdate__Mark" viewBox="45 47 410 408" fill="none" aria-hidden="true">
      <path d="M193.65 325 153.22 183.59h32.03l23.83 98.83h1.17l25.98-98.83h27.54l25.98 99.03h1.17l23.83-99.03h32.03L306.35 325h-28.7l-26.97-93.36h-1.17L222.36 325Z" fill="currentColor" />
      <path d="M68 429 H428 V72 H68 V228" stroke="var(--color-border-hover)" strokeWidth="10" />
      <path className="ServiceUpdate__Trace" d="M68 429 H428 V72 H68 V228" strokeWidth="14" pathLength="100" />
    </svg>
  );
}

function Reopening({ scrum }) {
  const { t } = useTranslation();
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal?.();
    const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    window.addEventListener('keydown', stop, true);
    return () => {
      window.removeEventListener('keydown', stop, true);
      dialog.close?.();
    };
  }, []);
  return (
    <dialog ref={ref} className="ServiceUpdate ServiceUpdate--modal" aria-modal="true"
      aria-labelledby="update-title" onCancel={event => event.preventDefault()}>
      <UpdateMark />
      <h2 id="update-title">{t(scrum ? 'serviceUpdate.openScrum' : 'serviceUpdate.open')}</h2>
      <p>{t('serviceUpdate.return')}</p>
      <Steps current={3} />
    </dialog>
  );
}

function Steps({ current }) {
  const { t } = useTranslation();
  return (
    <div className="ServiceUpdate__Steps" role="progressbar" aria-valuemin={1} aria-valuemax={3}
      aria-valuenow={current} aria-label={t('serviceUpdate.title')}>
      {['check', 'prepare', 'reopen'].map((key, i) => (
        <span key={key} className={i < current ? 'is-active' : ''}>{t('serviceUpdate.' + key)}</span>
      ))}
    </div>
  );
}

export default function ServiceUpdate({ enabled, router, reload = reloadPage }) {
  const { t } = useTranslation();
  const tab = enabled ? readTabVersion() : null;
  const userId = tab && sessionUser();
  const blocked = useScrumBlocked();
  const { result, recheck } = useServiceUpdate(!!userId, blocked);
  const boardId = router.pathname === SCRUM ? Number(router.query.boardId) : null;
  const mandatory = !!boardId && blocked;
  const target = result?.status === 'ready' ? result.buildId : null;
  const [notified, setNotified] = useState(false);
  const [flip, setFlip] = useState(false);
  useEffect(() => {
    if (!userId || result?.status === 'same') setNotified(false);
    else if (result?.buildId) setNotified(true);
  }, [userId, result]);

  // 소켓 거절 직후 이전 health 응답으로 차단을 풀지 않도록 새 응답에만 반응한다.
  useEffect(() => {
    if (!tab || !result?.serverSchemaVersion) return;
    if (result.serverSchemaVersion === tab.scrumSchemaVersion) unblockScrum();
    else blockScrum();
  }, [result, tab?.scrumSchemaVersion]);

  const { notice, request } = useUpdateTransition({
    router, userId, current: tab?.buildId, target, same: result?.status === 'same', recheck, reload, mandatory,
  });

  useEffect(() => {
    if (!userId || !readUpdateResume(tab.buildId, userId, boardId)) return;
    const timer = setInterval(() => {
      const mark = readUpdateResume(tab.buildId, sessionUser(), boardId);
      if (mark && !screenReady(router)) return;
      clearInterval(timer);
      if (!mark || mark.userId !== userId) return;
      completeUpdateResume(mark);
      showToast(t('serviceUpdate.done'));
    }, 200);
    return () => clearInterval(timer);
  }, [tab?.buildId, userId, boardId, router.asPath, t]);

  const waiting = result?.status === 'waiting' && (notified || result.buildId);
  const visible = !!userId && !!(target || mandatory || waiting);
  useLayoutEffect(() => {
    // 서버 상태를 다시 확인하는 동안에도 미저장 회고를 다른 주차로 교체하지 않는다.
    if (visible && boardId) return protectScrumPeriod();
  }, [visible, boardId]);
  if (!visible) return null;
  const reason = target ? notice?.reason || 'checking' : 'waiting';
  if (reason === 'opening') return <Reopening scrum={!!boardId} />;
  const moving = reason === 'checking' || reason === 'ready';
  const refreshNeeded = ['retry', 'browserRefresh', 'copyBrowser'].includes(reason);
  const title = refreshNeeded ? 'refreshTitle' : mandatory ? 'required' : moving ? 'title' : 'paused';
  const raised = !moving && (flip !== ['copy', 'copyBrowser', 'comment', 'editing', 'draft', 'chat'].includes(reason));
  function openRoom() {
    const current = currentBlocker();
    if (sessionUser() === userId && current?.reason === 'chat' && current.roomId === notice.roomId) {
      window.dispatchEvent(new CustomEvent('layout:open-chat-room', { detail: current.roomId }));
    }
  }

  return (
    <aside className={'ServiceUpdate ServiceUpdate--banner' + (moving ? ' is-running' : ' is-held') + (raised ? ' is-raised' : '')} role="status">
      {moving ? <UpdateMark /> : <AlertCircle size={28} aria-hidden="true" />}
      <div>
        <h2>{t('serviceUpdate.' + title)}</h2>
        <p>{t('serviceUpdate.' + reason)}</p>
        {reason === 'chat' && notice.roomId && <button onClick={openRoom}>{t('serviceUpdate.showDraft')}</button>}
        {reason === 'copy' && <button onClick={() => request.current?.('copied')}>{t('serviceUpdate.copied')}</button>}
        {reason === 'retry' && <button onClick={() => request.current?.('refresh')}>{t('serviceUpdate.refresh')}</button>}
        {reason === 'unconfirmed' && <button onClick={() => request.current?.('check')}>{t('common.actions.retry')}</button>}
        {reason === 'waiting' && <button onClick={() => recheck()}>{t('common.actions.retry')}</button>}
      </div>
      {moving ? <Steps current={reason === 'checking' ? 1 : 2} /> : (
        <button className="ServiceUpdate__Move" type="button"
          aria-label={t(raised ? 'serviceUpdate.moveDown' : 'serviceUpdate.moveUp')}
          onClick={() => setFlip(value => !value)}>
          {raised ? <ArrowDown size={15} /> : <ArrowUp size={15} />}
        </button>
      )}
    </aside>
  );
}
