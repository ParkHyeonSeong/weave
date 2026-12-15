import { useLayoutEffect, useRef } from 'react';

let readPosition;

export function getScrumPosition() {
  return readPosition?.();
}

export function useScrumPosition(scroller, position, resume) {
  const restored = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !position.date) return;
    let observer;
    let ready = position.ready;
    if (!restored.current && resume && ready && resume.boardId === position.boardId) {
      const restore = () => {
        // 첫 동기화 직후에는 다른 팀원의 편집기가 아직 한 줄짜리 로딩 칸일 수 있다.
        if (el.querySelector('.ScrumCell--loading')) return;
        observer?.disconnect();
        restored.current = true;
        ready = true;
        if (resume.date === position.date && resume.tab === position.tab && resume.day === position.day) {
          el.scrollLeft = resume.left;
          el.scrollTop = resume.top;
        }
      };
      if (el.querySelector('.ScrumCell--loading')) {
        ready = false;
        observer = new MutationObserver(restore);
        observer.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      } else restore();
    }
    // 스크롤은 렌더 후에도 움직인다. 새로고침 직전 현재 좌표를 읽는다.
    readPosition = () => ({ ...position, ready, top: el.scrollTop, left: el.scrollLeft });
    return () => { observer?.disconnect(); readPosition = undefined; };
  });
}
