import { useRef } from 'react';

// 목록 줄 강조를 마우스가 "실제로 움직였을 때만" 옮긴다.
// 목록이 멈춘 포인터 밑에 새로 그려지면 브라우저는 mouseover(=onMouseEnter)만 보내고 mousemove는
// 보내지 않는다(Chrome·Firefox 실측) — 그때 강조를 옮기면 마우스를 안 움직였는데 Enter가 포인터 밑 줄을
// 고른다. 그래서 들어올 때는 좌표만 기억하고 mousemove에서 옮긴다. 같은 좌표·이동량 0인 mousemove는
// 브라우저가 보낸 가짜 이동이라 무시하지만, 한 번 움직여 줄에 들어오면 mouseover와 같은 좌표의
// mousemove가 이동량(movementX/Y)을 갖고 오므로(실측) 그 이동만으로 선택한다.
// 반환: 줄 번호 → 그 줄 <li>에 펼칠 핸들러. 이미 강조된 줄이면 onHighlight를 다시 부르지 않는다.
export function usePointerHighlight(activeIndex, onHighlight) {
  const lastPos = useRef(null);
  return (index) => ({
    onMouseEnter: (e) => { lastPos.current = `${e.screenX},${e.screenY}`; },
    onMouseMove: (e) => {
      const pos = `${e.screenX},${e.screenY}`;
      if (pos === lastPos.current && !e.movementX && !e.movementY) return;
      lastPos.current = pos;
      if (index !== activeIndex) onHighlight(index);
    },
  });
}
