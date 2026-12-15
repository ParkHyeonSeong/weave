import { useCallback, useEffect, useRef, useState } from 'react';
import { checkVersion, readTabVersion } from '@/library/updateVersion';
import useResyncOnVisible from './useResyncOnVisible';

const events = ['focus', 'pageshow', 'online', 'chat:reconnected'];

export default function useServiceUpdate(enabled, blocked = false) {
  const [result, setResult] = useState(null);
  const request = useRef(null);
  const blockedRef = useRef(blocked);
  const recheck = useCallback(async () => request.current?.('final') ?? null, []);
  useResyncOnVisible(() => request.current?.(), events);

  useEffect(() => {
    blockedRef.current = blocked;
    if (blocked) request.current?.('blocked');
  }, [blocked]);

  useEffect(() => {
    const tab = enabled && readTabVersion();
    if (!tab) {
      setResult(null);
      return;
    }

    let active = null;
    let needsHealth = blockedRef.current;
    let retryTimer;
    let retries = 0;

    function cancel() {
      clearTimeout(retryTimer);
      active?.controller.abort();
      active = null;
    }

    function inspect(reason = 'poll') {
      if (reason === 'blocked') needsHealth = true;
      if (document.visibilityState !== 'visible') return null;
      // 포커스와 연결 복구가 겹치면 합치되, 거절이나 전환 직전의 확인에 앞선 조회를 쓰지 않는다.
      if (active && (reason === 'poll' || active.reason === reason)) return active.promise;
      cancel();
      const controller = new AbortController();
      const checkHealth = needsHealth || blockedRef.current || reason === 'final';
      const promise = checkVersion(tab, { signal: controller.signal, checkHealth }).then((next) => {
        if (controller.signal.aborted) return null;
        active = null;
        // 이미 본 후보나 호환성 거절은 일시적인 버전 파일 오류로 해제하지 않는다.
        needsHealth = next.status !== 'same' && (checkHealth || !!next.buildId);
        setResult(next);
        if (next.status !== 'waiting') {
          retries = 0;
        } else if (needsHealth && retries < 3) {
          retryTimer = setTimeout(() => {
            retries += 1;
            inspect();
          }, 5000);
        }
        return next;
      });
      active = { controller, reason, promise };
      return promise;
    }

    const onBlocked = () => inspect('blocked');
    const onVisibility = () => { if (document.visibilityState !== 'visible') cancel(); };
    request.current = inspect;
    window.addEventListener('weave:scrum-incompatible', onBlocked);
    document.addEventListener('visibilitychange', onVisibility);
    const interval = setInterval(() => inspect(), 60000);
    inspect();
    return () => {
      request.current = null;
      clearInterval(interval);
      window.removeEventListener('weave:scrum-incompatible', onBlocked);
      document.removeEventListener('visibilitychange', onVisibility);
      cancel();
    };
  }, [enabled]);

  return { result: enabled ? result : null, recheck };
}
