import { useEffect, useRef, useState } from 'react';
import { getUpdateBlockers } from '@/library/updateSafety';
import { reloadSuppressed, saveUpdateResume } from '@/library/updateResume';
import { getScrumPosition } from '@/library/scrumPosition';
import {
  allowScrumReloadOnce, confirmScrumForUpdate, hasUnconfirmedScrum, isScrumBlocked,
} from '@/library/scrumUpdate';

export const SCRUM = '/scrum/[boardId]';
const screens = {
  '/': 'home',
  '/branch/[id]/task/[taskId]': 'task',
  '/branch/[id]/task/[taskId]/issue/[issueId]': 'issue',
  '/canvas/[canvasId]': 'canvas',
  '/canvas/[canvasId]/[pageId]': 'page',
  '/tracks/[id]': 'track',
};

export function sessionUser() {
  try { return JSON.parse(sessionStorage.getItem('profile'))?.user_id; } catch { return null; }
}

export function screenReady(router) {
  if (router.pathname === SCRUM) {
    const position = getScrumPosition();
    return position?.boardId === Number(router.query.boardId) && position.ready;
  }
  const screen = screens[router.pathname];
  return !!screen && router.query.edit !== '1' && !!document.querySelector('[data-update-screen="' + screen + '"]');
}

// IME 조합과 드래그는 업데이트를 감지하기 전에 시작될 수 있다.
function useActivity(events) {
  const activity = useRef({ last: 0, serial: 0 });
  useEffect(() => {
    const state = activity.current;
    function touch(event) {
      state.serial++;
      state.last = Date.now();
      if (event.type === 'compositionstart') state.composing = true;
      if (event.type === 'compositionend') state.composing = false;
      if (event.type === 'pointerdown' || event.type === 'dragstart') state.dragging = true;
      if (['pointerup', 'pointercancel', 'dragend', 'drop', 'blur'].includes(event.type)) state.dragging = false;
    }
    const inputs = ['keydown', 'input', 'compositionstart', 'compositionend', 'pointerdown', 'pointerup',
      'pointercancel', 'dragstart', 'dragend', 'drop', 'blur'];
    const start = () => { state.routing = true; state.serial++; };
    const finish = () => { state.routing = false; };
    const routes = { routeChangeStart: start, routeChangeComplete: finish, routeChangeError: finish };
    for (const type of inputs) window.addEventListener(type, touch);
    for (const [name, fn] of Object.entries(routes)) events.on(name, fn);
    return () => {
      for (const type of inputs) window.removeEventListener(type, touch);
      for (const [name, fn] of Object.entries(routes)) events.off(name, fn);
    };
  }, [events]);
  return activity;
}

export function currentBlocker() {
  const blockers = getUpdateBlockers();
  return blockers.find(item => item.reason !== 'chat' || !item.roomId) ?? blockers[0];
}

function holdReason(router, activity, mandatory) {
  const blocker = currentBlocker();
  if (blocker) return blocker;
  if (activity.composing || activity.dragging || activity.routing) return { reason: 'editing' };
  if (document.querySelector('[role="dialog"], .EntityAppearancePopover, [aria-modal="true"]:not(.ServiceUpdate), [class*="__Backdrop"]:not(.Layout__Backdrop)')) {
    return { reason: 'editing' };
  }
  const active = document.activeElement;
  const emptyChat = active?.matches('.MessengerChatRoom__InputField') && !active.value;
  if (!emptyChat && active?.matches('input,textarea,[contenteditable="true"]') && !active.closest('.ScrumCell')) {
    return { reason: 'editing' };
  }
  if (!mandatory && !screenReady(router)) return { reason: 'manual' };
  if (mandatory && !getScrumPosition()) return { reason: 'waiting' };
  return null;
}

const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

export default function useUpdateTransition({ router, userId, current, target, recheck, reload, mandatory }) {
  const activity = useActivity(router.events);
  const [notice, setNotice] = useState(null);
  const request = useRef(null);
  const { pathname, asPath } = router;

  useEffect(() => {
    if (!target || !userId) {
      setNotice(null);
      return;
    }
    let live = true;
    let busy = false;
    let manual = false;
    let unconfirmed = false;
    let navigationTimeout;
    let shownAt = Date.now();
    const url = location.href;
    const present = (reason, roomId) => {
      if (live) setNotice(old => old?.reason === reason && old.roomId === roomId ? old : { reason, roomId });
    };
    function active() {
      return live && document.visibilityState === 'visible' && document.hasFocus()
        && sessionUser() === userId && location.href === url && !activity.current.routing;
    }
    async function attempt(explicit = false, copied = false) {
      if (busy || !active()) return;
      const state = activity.current;
      const held = holdReason(router, state, mandatory);
      if (held) return present(held.reason, held.roomId);
      if (isScrumBlocked() && hasUnconfirmedScrum() && !copied) return present('copy');
      if (copied && !isScrumBlocked()) return;
      if (!explicit) {
        if (unconfirmed && hasUnconfirmedScrum()) return present('unconfirmed');
        if (manual || reloadSuppressed(target, userId)) return present('retry');
        if (!mandatory && (Date.now() - shownAt < 3000 || Date.now() - state.last < 5000)) {
          return present(hasUnconfirmedScrum() ? 'checking' : 'ready');
        }
      }
      busy = true;
      unconfirmed = false;
      let leaving = false;
      const serial = state.serial;
      const unchanged = () => active() && serial === state.serial && !holdReason(router, state, mandatory)
        && (copied ? isScrumBlocked() : !hasUnconfirmedScrum());
      try {
        if (!copied && !(await confirmScrumForUpdate())) {
          unconfirmed = hasUnconfirmedScrum();
          return;
        }
        if (!unchanged()) return;
        const fresh = await recheck();
        if (!unchanged() || fresh?.status !== 'ready' || fresh.buildId !== target) return;
        present('opening');
        await nextPaint();
        if (!unchanged()) return;
        const position = pathname === SCRUM ? getScrumPosition() : undefined;
        if ((pathname === SCRUM && position?.boardId !== Number(router.query.boardId))
          || !saveUpdateResume(current, target, userId, position)) {
          manual = true;
          return;
        }
        if (copied) allowScrumReloadOnce();
        reload();
        leaving = true;
        // 브라우저가 이동을 취소한 경우에도 현재 문서를 계속 쓸 수 있어야 한다.
        navigationTimeout = setTimeout(() => {
          busy = false;
          manual = true;
          present('retry');
        }, 10000);
      } catch {
        manual = true;
      } finally {
        if (live && !leaving) {
          busy = false;
          present(manual ? 'retry' : unconfirmed ? 'unconfirmed' : 'checking');
        }
      }
    }
    function visibility() {
      if (document.visibilityState === 'visible') shownAt = Date.now();
      else activity.current.serial++;
    }
    request.current = copied => attempt(true, copied);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('weave:update-safety', attemptSafety);
    function attemptSafety() { void attempt(); }
    const timer = setInterval(attemptSafety, 400);
    present('checking');
    attemptSafety();
    return () => {
      live = false;
      request.current = null;
      clearInterval(timer);
      clearTimeout(navigationTimeout);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('weave:update-safety', attemptSafety);
    };
  }, [userId, current, target, mandatory, recheck, reload, asPath, pathname, activity]);
  return { notice, request };
}
