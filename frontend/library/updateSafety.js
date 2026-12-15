import { useLayoutEffect } from 'react';

const readers = new Set();

export function notifyUpdateSafety() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('weave:update-safety'));
}

// Keep only references to the owners. A draft never leaves its editor.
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
