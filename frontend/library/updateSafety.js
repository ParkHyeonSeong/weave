import { useLayoutEffect } from 'react';

const readers = new Set();

export function notifyUpdateSafety() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('weave:update-safety'));
}

// 초안 원문은 소유 화면에서 관리한다. 전환 판단에는 보류 사유와 필요한 방 번호만 쓴다.
export function registerUpdateBlocker(read) {
  readers.add(read);
  notifyUpdateSafety();
  return () => {
    if (readers.delete(read)) notifyUpdateSafety();
  };
}

export function getUpdateBlockers() {
  return Array.from(readers, read => read()).filter(Boolean);
}

export function beginUpdateBlock(reason, roomId) {
  return registerUpdateBlocker(() => roomId == null ? { reason } : { reason, roomId });
}

export function useUpdateBlocker(reason, active, roomId) {
  useLayoutEffect(() => {
    if (active) return beginUpdateBlock(reason, roomId);
  }, [reason, !!active, roomId]);
}
