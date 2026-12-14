import { useState, useEffect, useRef } from 'react';
import { axios } from '@/library/_axios';
import { usePointerHighlight } from '@/hooks/usePointerHighlight';

// ref 검색 팝업(Task/Doc/Issue) 공용 동작 훅 — keyword·디바운스 검색·키보드·blur.
// 렌더(헤더/리스트 행)는 종류별 컴포넌트가 갖는다.
export function useRefSearchPopup({ url, params, pickItems, onSelect, onClose, onDismiss, onBack }) {
  const [keyword, setKeyword] = useState('');
  const [items, setItems] = useState([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef(null);
  const listRef = useRef(null); // 활성 항목 스크롤 추적용 ul
  const doneRef = useRef(false); // 선택/닫기 확정 후의 blur는 무시
  const pointerProps = usePointerHighlight(activeIdx, setActiveIdx); // 줄 강조는 실제 마우스 이동에서만

  // ReactRenderer(flushSync)가 popup DOM 부착 전에 mount effect를 동기 실행하므로
  // 한 프레임 뒤에 포커스해야 실제로 잡힌다
  useEffect(() => {
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, []);

  // 방향키로 옮긴 활성 항목을 overflow 리스트의 가시영역으로 따라가게 한다.
  // items 변경(새 검색 결과·activeIdx 0 리셋) 시에도 맨 위로 되돌린다.
  // children[activeIdx]: loading/empty placeholder는 items 0개일 때만 렌더라 인덱스 일치.
  useEffect(() => {
    listRef.current?.children[activeIdx]?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, items]);

  // 입력 직후 Enter로 이전 결과를 고르거나, 늦게 온 응답이 새 목록을 덮지 않게 한다.
  useEffect(() => {
    let cancelled = false;
    setItems([]);
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await axios.get(url, { params: { q: keyword || '', ...params } });
        if (!cancelled && res.data.status) {
          setItems(pickItems(res.data));
          setActiveIdx(0);
        }
      } catch {}
      if (!cancelled) setLoading(false);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword, url, JSON.stringify(params)]);

  const finish = (fn) => { doneRef.current = true; fn(); };

  const handleKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return; // 한글 조합 확정 Enter가 선택으로 새지 않게 (레포 컨벤션)
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((prev) => Math.min(prev + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[activeIdx]) finish(() => onSelect(items[activeIdx]));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(onClose);
    } else if (e.key === 'Backspace' && keyword === '') {
      // 빈 검색창에서 한 번 더 지우면 커맨드 메뉴로 복귀
      e.preventDefault();
      finish(onBack);
    }
  };

  const handleBlur = () => { if (!doneRef.current) onDismiss(); };

  return { keyword, setKeyword, items, activeIdx, pointerProps, loading, inputRef, listRef, finish, handleKeyDown, handleBlur };
}
