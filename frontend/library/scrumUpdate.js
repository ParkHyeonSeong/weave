import { useSyncExternalStore } from 'react';
import { attachWsTokenRefresh } from '@/library/wsTokenRefresh';
import { attachScrumDelivery } from '@/library/collabDelivery';
import { scrumSchemaVersion } from '@/library/scrumSchema.json';

// y-websocket의 탭 간 채널 이름에는 쿼리가 빠진다. 모든 문서 전달에 서버의 형식 검사를 거친다.
export const scrumSocketOptions = {
  connect: false, disableBc: true, params: { scrumSchemaVersion: String(scrumSchemaVersion) },
};

const sessions = new Set();
let blocked = false;
let updating = false;

export const isScrumBlocked = () => blocked;

function subscribe(listener) {
  window.addEventListener('weave:update-safety', listener);
  return () => window.removeEventListener('weave:update-safety', listener);
}

export function useScrumBlocked() {
  return useSyncExternalStore(subscribe, isScrumBlocked, () => false);
}

// 기간을 바꾸면 숨겨 둔 회고까지 폐기된다. 업데이트 대기 중에는 저장이 끝난 뒤에만 바꾼다.
export function protectScrumPeriod() {
  updating = true;
  notifySafety();
  return () => { updating = false; notifySafety(); };
}

export const isScrumPeriodLocked = () => blocked || (updating && hasUnconfirmedScrum());

export function useScrumPeriodLocked() {
  return useSyncExternalStore(subscribe, isScrumPeriodLocked, () => false);
}

function connect(session) {
  const { provider } = session;
  session.detachRefresh = attachWsTokenRefresh(provider, () => blockScrum(provider));
  provider.connect();
}

const notifySafety = () => window.dispatchEvent(new Event('weave:update-safety'));

export function connectScrum(provider, { onChange, onBlocked } = {}) {
  let pending = false;
  const delivery = onChange && attachScrumDelivery(provider, (next) => {
    onChange(next);
    const hold = next.pending || next.unsaved;
    if (hold !== pending) {
      pending = hold;
      notifySafety();
    }
  });
  const session = { provider, delivery, onBlocked };
  sessions.add(session);
  if (!blocked) connect(session);
  return () => {
    sessions.delete(session);
    session.detachRefresh?.();
    delivery?.detach();
    if (pending) notifySafety();
  };
}

export function blockScrum(closingProvider) {
  if (blocked) return;
  blocked = true;
  for (const { provider, detachRefresh, onBlocked } of sessions) {
    detachRefresh?.();
    provider.shouldConnect = false;
    if (provider.ws) {
      provider.ws.onmessage = null;
      provider.ws.onopen = null;
      provider.ws.onerror = null;
    }
    // y-websocket은 connection-close를 알린 뒤에야 ws를 비운다. 그 안에서 다시 끊으면 재귀 호출된다.
    if (provider !== closingProvider) provider.disconnect();
    if (onBlocked) queueMicrotask(onBlocked);
  }
  window.dispatchEvent(new Event('weave:scrum-incompatible'));
  notifySafety();
}

export function unblockScrum() {
  if (!blocked) return;
  blocked = false;
  for (const session of sessions) connect(session);
  notifySafety();
}

export function hasUnconfirmedScrum() {
  for (const { delivery } of sessions) if (delivery?.pending) return true;
  return false;
}

export async function confirmScrumForUpdate() {
  if (!hasUnconfirmedScrum()) return true;
  if (blocked) return false;
  // 회고를 기다리는 동안 주간에서 새로 쓴 글이 이미 확인됐어도 이번 전환은 중단한다.
  const documents = [...sessions].filter(({ delivery }) => delivery);
  const revisions = documents.map(({ delivery }) => delivery.revision);
  const results = await Promise.all(documents.map(({ delivery }) => delivery.confirmForUpdate()));
  return !blocked && results.every(Boolean) && !hasUnconfirmedScrum()
    && documents.every((session, i) => sessions.has(session) && session.delivery.revision === revisions[i]);
}

export function allowScrumReloadOnce() {
  if (!blocked) return;
  for (const { delivery } of sessions) if (delivery?.pending) delivery.allowReloadOnce();
}
