import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getUpdateBlockers } from '@/library/updateSafety';
import { clearUpdateResume, reloadHoldReason, saveUpdateResume } from '@/library/updateResume';
import { getScrumPosition } from '@/library/scrumPosition';
import {
  allowScrumReloadOnce, confirmScrumForUpdate, hasUnconfirmedScrum, isScrumBlocked,
} from '@/library/scrumUpdate';

export const SCRUM = '/scrum/[boardId]';
const NOTICE_MS = 3000;
const IDLE_MS = 5000;
const NAVIGATION_TIMEOUT_MS = 10000;
const POLL_MS = 400;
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
  // 별도 초안을 등록하지 않는 입력 모달은 포커스를 잃어도 이 검사로 식별할 수 있어야 한다.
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

export default function useUpdateTransition({ router, userId, current, target, same, recheck, reload, mandatory }) {
  const activity = useActivity(router.events);
  const [notice, setNotice] = useState(null);
  const request = useRef(null);
  // 복귀 표식을 쓸 수 없어도 일시적인 서버 대기나 화면 이동으로 같은 전환을 반복하지 않는다.
  const failure = useRef(null);
  const { pathname, asPath } = router;

  useLayoutEffect(() => {
    if (same || failure.current?.userId !== userId || (target && failure.current?.target !== target)) {
      failure.current = null;
    }
    if (!target || !userId) {
      setNotice(null);
      return;
    }
    let live = true;
    let busy = false;
    let unconfirmed = false;
    let navigationTimeout;
    let shownAt = Date.now();
    const url = location.href;
    const present = (reason, roomId) => {
      if (live) setNotice(old => old?.reason === reason && old.roomId === roomId ? old : { reason, roomId });
    };
    function failed(reason = 'retry') {
      if (!live) return;
      failure.current = { userId, target, reason };
    }
    function copyReason() {
      return failure.current?.reason === 'browserRefresh' ? 'copyBrowser' : 'copy';
    }
    function active() {
      return live && document.visibilityState === 'visible' && document.hasFocus()
        && sessionUser() === userId && location.href === url && !activity.current.routing;
    }
    function finishNavigation() {
      clearTimeout(navigationTimeout);
      navigationTimeout = null;
      window.removeEventListener('pagehide', finishNavigation);
    }
    function cancelNavigation() {
      if (navigationTimeout == null) return;
      finishNavigation();
      // 늦게 도착한 새 문서가 다시 쓰기 시작한 초안을 덮지 않도록 잠금을 풀기 전에 중단한다.
      window.stop();
      clearUpdateResume();
      busy = false;
      failed();
      present(isScrumBlocked() && hasUnconfirmedScrum() ? copyReason() : 'retry');
    }
    async function attempt(action) {
      if (busy || !active()) return;
      const copied = action === 'copied';
      const state = activity.current;
      const held = holdReason(router, state, mandatory);
      if (held) return present(held.reason, held.roomId);
      if (isScrumBlocked() && hasUnconfirmedScrum() && !copied) return present(copyReason());
      if (copied && !isScrumBlocked()) return;
      const hold = failure.current?.reason ?? reloadHoldReason(target, userId);
      const needsRefresh = hold === 'retry' || hold === 'browserRefresh';
      // 버튼이 그려진 뒤 저장 확인이 와도 재확인 클릭을 새로고침 동의로 해석하지 않는다.
      const checkOnly = needsRefresh && !copied && (action === 'check' || hasUnconfirmedScrum());
      if (!action) {
        if (checkOnly || (unconfirmed && hasUnconfirmedScrum())) return present('unconfirmed');
        if (hold) return present(hold);
        if (!mandatory && (Date.now() - shownAt < NOTICE_MS || Date.now() - state.last < IDLE_MS)) {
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
        if (checkOnly) return;
        if (!unchanged()) return;
        const fresh = await recheck();
        if (!unchanged() || fresh?.status !== 'ready' || fresh.buildId !== target) return;
        present('opening');
        await nextPaint();
        if (!unchanged()) return;
        const position = pathname === SCRUM ? getScrumPosition() : undefined;
        if (pathname === SCRUM && position?.boardId !== Number(router.query.boardId)) return;
        if (!saveUpdateResume(current, target, userId, position)) return failed('browserRefresh');
        navigationTimeout = setTimeout(cancelNavigation, NAVIGATION_TIMEOUT_MS);
        window.addEventListener('pagehide', finishNavigation);
        if (copied) allowScrumReloadOnce();
        reload();
        leaving = true;
      } catch {
        if (navigationTimeout != null) {
          finishNavigation();
          clearUpdateResume();
        }
        failed();
      } finally {
        if (live && !leaving) {
          busy = false;
          const blocker = holdReason(router, state, mandatory);
          if (blocker) present(blocker.reason, blocker.roomId);
          else if (isScrumBlocked() && hasUnconfirmedScrum()) present(copyReason());
          else if (unconfirmed) present('unconfirmed');
          else present(failure.current?.reason ?? (needsRefresh ? hold : 'checking'));
        }
      }
    }
    function visibility() {
      if (document.visibilityState === 'visible') shownAt = Date.now();
      else {
        activity.current.serial++;
        cancelNavigation();
      }
    }
    request.current = attempt;
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('weave:update-safety', attemptSafety);
    function attemptSafety() { void attempt(); }
    const timer = setInterval(attemptSafety, POLL_MS);
    present('checking');
    attemptSafety();
    return () => {
      live = false;
      request.current = null;
      clearInterval(timer);
      cancelNavigation();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('weave:update-safety', attemptSafety);
    };
  }, [userId, current, target, same, mandatory, recheck, reload, asPath, pathname, activity]);
  return { notice, request };
}
