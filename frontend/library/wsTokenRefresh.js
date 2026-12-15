import { refreshAccessToken } from '@/library/_axios';

/**
 * y-websocket은 토큰을 다시 받지 않고 ~100ms 뒤 자동 재연결한다. 서버가 토큰 만료로
 * 끊으면 그 재연결이 만료 쿠키로 4001을 맞을 수 있어, 재연결을 refresh 완료 뒤로 미룬다:
 * shouldConnect=false로 예약된 setupWS를 무력화 → refresh(크로스탭 single-flight) → connect().
 * 일반 재연결은 y-websocket의 지수 backoff를 따른다. 스크럼 적용 실패(1011)는 토큰을 갱신해도
 * 해결되지 않아 별도로 대기 시간을 늘리고, 형식이 맞지 않으면(4409) 연결을 중단한다.
 * (connection-close 핸들러 안에서 disconnect()를 부르면 동기 재귀 close가 나므로 shouldConnect만 끈다.)
 * detach()를 provider.destroy() 전에 호출해 리스너 누수/언마운트 후 재연결을 막는다.
 */
export function attachWsTokenRefresh(provider, onIncompatible) {
  let healing = false;
  let detached = false;
  let timer = null;
  let connectedAt = null;
  let scrumDelay = 0;
  const onStatus = ({ status }) => {
    connectedAt = status === 'connected' ? Date.now() : null;
  };
  const heal = async (event) => {
    if (!detached && event?.code === 4409 && onIncompatible) {
      provider.shouldConnect = false;
      clearTimeout(timer);
      onIncompatible();
      return;
    }
    if (healing || detached) return;
    healing = true;
    provider.shouldConnect = false;
    let delay;
    if (onIncompatible && event?.code === 1011) {
      // 스크럼 적용 실패는 연결이 열린 뒤 발생해 y-websocket의 연속 실패 횟수가 매번 0이다.
      if (connectedAt != null && Date.now() - connectedAt >= 30000) scrumDelay = 0;
      scrumDelay = Math.min(scrumDelay * 2 || 1000, 30000);
      delay = scrumDelay;
    } else {
      try {
        await refreshAccessToken();
      } catch {
        // refresh 실패해도 아래에서 재연결 시도(다음 close 때 다시 갱신)
      }
      delay = Math.min(2 ** provider.wsUnsuccessfulReconnects * 100, provider.maxBackoffTime);
    }
    if (detached) return;
    timer = setTimeout(() => {
      timer = null;
      healing = false;                   // connect()가 던져도 다음 close에서 다시 치유할 수 있게 먼저 해제
      if (!detached) provider.connect(); // 새 쿠키로 재연결(shouldConnect=true)
    }, delay);
  };
  if (onIncompatible) provider.on('status', onStatus);
  provider.on('connection-close', heal);
  provider.on('connection-error', heal);
  return () => {
    detached = true;
    clearTimeout(timer);
    if (onIncompatible) provider.off('status', onStatus);
    provider.off('connection-close', heal);
    provider.off('connection-error', heal);
  };
}
