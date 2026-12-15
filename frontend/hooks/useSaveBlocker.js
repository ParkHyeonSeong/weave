import { useCallback, useLayoutEffect, useMemo } from 'react';
import { beginUpdateBlock, registerUpdateBlocker } from '@/library/updateSafety';

// 이미 시작한 요청은 패널을 닫아도 기다린다. 같은 화면에서는 필드별 마지막 저장만
// 실패를 해제할 수 있다. 다른 필드나 늦게 온 이전 요청의 성공은 재저장이 아니다.
export default function useSaveBlocker(owner) {
  const latest = useMemo(() => new Map(), [owner]);
  useLayoutEffect(() => registerUpdateBlocker(() => {
    for (const result of latest.values()) {
      if (result === 'failed') return { reason: 'failed' };
    }
    return null;
  }), [latest]);

  return useCallback(async (key, request) => {
    const keys = Array.isArray(key) ? key : [key];
    const finish = beginUpdateBlock('saving');
    for (const field of keys) latest.set(field, finish);
    let saved = false;
    try {
      const response = await request;
      saved = response?.data?.status === true;
      return response;
    } finally {
      for (const field of keys) {
        if (latest.get(field) !== finish) continue;
        if (saved) latest.delete(field);
        else latest.set(field, 'failed');
      }
      finish();
    }
  }, [latest]);
}
