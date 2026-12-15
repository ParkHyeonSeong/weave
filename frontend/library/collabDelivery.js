import * as Y from 'yjs';

// y-websocket(y-protocols) sync 메시지: [0=sync, 0=step1 | 1=step2 | 2=update, varuint(본문 길이), 본문]
const MSG_SYNC = 0;
const SYNC_STEP1 = 0;
const WS_OPEN = 1;

/** 이 문서의 sync step 1(상태 벡터) 메시지 — 서버는 이 메시지에 step 2 → step 1 순서로 답한다. */
export function encodeSyncStep1(doc) {
  const sv = Y.encodeStateVector(doc);
  const head = [MSG_SYNC, SYNC_STEP1];
  let n = sv.length;
  while (n > 0x7f) { head.push((n & 0x7f) | 0x80); n >>>= 7; }
  head.push(n);
  const msg = new Uint8Array(head.length + sv.length);
  msg.set(head);
  msg.set(sv, head.length);
  return msg;
}

function isServerStep1(data) {
  if (!data || typeof data.byteLength !== 'number' || data.byteLength < 2) return false;   // binaryType 'arraybuffer'
  const head = new Uint8Array(data, 0, 2);
  return head[0] === MSG_SYNC && head[1] === SYNC_STEP1;
}

/** 안내 문구 키. 연결돼 있고 서버 적용이 확인되지 않은 편집이 없으면 null(안내 없음). pending은 "보내지 못함"이 아니라
 * "서버 적용을 아직 확인하지 못함"이다(보냈지만 답을 못 받은 경우도 포함) — 문구도 미전송으로 단정하지 않는다. */
export function collabStatusKey(connection, pending) {
  if (pending) return connection === 'connected' ? 'collab.status.confirming' : 'collab.status.unconfirmed';
  if (connection === 'connecting') return 'collab.status.connecting';
  if (connection === 'reconnecting') return 'collab.status.reconnecting';
  return null;
}

/** 캔버스는 연결 전·끊긴 동안의 편집만 확인한다. onChange({ connection, pending })로
 * 상태를 알린다. 반환된 detach는 provider.destroy() 전에 부른다. */
export function attachCollabDelivery(provider, doc, onChange) {
  return trackDelivery(provider, doc, onChange, false).detach;
}

export function attachScrumDelivery(provider, onChange) {
  return trackDelivery(provider, provider.doc, onChange, true);
}

// 서버는 같은 소켓에서 메시지를 순서대로 처리하고 step 1마다 step 2 → step 1로 답한다.
// 첫 step 2(sync)는 서버 문서를 받았다는 뜻이다. 밀린 편집은 뒤따르는 step 1을 받은
// y-websocket이 보낸다. 그 후 추가로 보낸 step 1의 답만 서버 문서 반영을 확인한다(DB 저장은 별도).
function trackDelivery(provider, doc, onChange, scrum) {
  let everConnected = provider.wsconnected;
  let connection = provider.wsconnected ? 'connected' : 'connecting';
  let pending = false;
  let socket = null;
  let steady = false;
  let revision = 0;
  let confirmed = 0;
  let probing = null;   // step 1에는 요청 ID가 없어 한 소켓에 한 순번만 확인한다.
  let debounce = null;
  let waiting = null;
  let detached = false;
  let emitted = null;
  let allowUnload = false;

  // 주간과 회고의 경고는 각자 등록·해제한다.
  const blockUnload = (event) => {
    if (allowUnload) { allowUnload = false; return; }
    event.preventDefault();
    event.returnValue = true;   // Chrome·Edge 119 이전은 returnValue가 있어야 확인 창을 띄운다
  };

  const emit = () => {
    if (detached || (emitted && emitted.connection === connection && emitted.pending === pending)) return;
    emitted = { connection, pending };
    onChange(emitted);
  };
  const setPending = (next) => {
    if (pending === next) return;
    pending = next;
    if (pending) window.addEventListener('beforeunload', blockUnload);
    else window.removeEventListener('beforeunload', blockUnload);
    emit();
  };

  const finish = (ok) => {
    if (!waiting) return;
    clearTimeout(waiting.timeout);
    waiting.resolve(ok);
    waiting = null;
  };
  const probe = () => {
    clearTimeout(debounce);
    debounce = null;
    if (!pending || !steady || socket?.readyState !== WS_OPEN || probing !== null) return;
    probing = revision;
    try {
      socket.send(encodeSyncStep1(doc));
    } catch {
      probing = null;
      finish(false);
    }
  };

  const confirmForUpdate = () => {
    if (!pending) return Promise.resolve(true);
    if (detached || socket?.readyState !== WS_OPEN) return Promise.resolve(false);
    if (waiting) return waiting.promise;
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    // 시간 초과로 전환은 멈춰도 늦은 답을 다음 요청의 답으로 오인하지 않게 probing은 유지한다.
    waiting = { promise, resolve, timeout: setTimeout(() => finish(false), 5000) };
    probe();
    return promise;
  };

  // y-websocket의 onmessage가 이 리스너보다 먼저 실행되어 step 2 답을 이미 보냈다.
  const onMessage = (event) => {
    if (event.target !== socket || socket.readyState !== WS_OPEN || !isServerStep1(event.data)) return;
    if (!steady) {
      steady = true;
      probe();
      return;
    }
    if (probing === null) return;
    confirmed = probing;
    probing = null;
    setPending(confirmed < revision);
    if (!pending) finish(true);
    else if (waiting || !debounce) probe();
  };
  const onClose = () => {
    clearTimeout(debounce);
    debounce = null;
    socket?.removeEventListener('message', onMessage);
    socket = null;
    steady = false;
    probing = null;
    finish(false);
  };
  const watch = (ws) => {
    if (!ws || ws === socket) return;
    onClose();
    socket = ws;
    ws.addEventListener('message', onMessage);
  };
  const onStatus = ({ status }) => {
    if (status === 'connected') { everConnected = true; connection = 'connected'; }
    else connection = everConnected ? 'reconnecting' : 'connecting';
    if (status === 'connecting') watch(provider.ws);
    emit();
  };
  const onUpdate = (_update, origin) => {
    if (origin === provider) return;
    // CLOSING부터는 close 이벤트 전이라도 y-websocket이 편집을 전송하지 않는다.
    if (!scrum && steady && socket?.readyState === WS_OPEN) return;
    revision += 1;
    allowUnload = false;
    finish(false);
    setPending(true);
    if (scrum && steady) {
      clearTimeout(debounce);
      debounce = setTimeout(probe, 500);
    }
  };

  watch(provider.ws);
  provider.on('status', onStatus);
  provider.on('connection-close', onClose);
  doc.on('update', onUpdate);
  emit();

  const detach = () => {
    detached = true;
    provider.off('status', onStatus);
    provider.off('connection-close', onClose);
    doc.off('update', onUpdate);
    onClose();
    window.removeEventListener('beforeunload', blockUnload);
  };
  return {
    detach, confirmForUpdate,
    get revision() { return revision; },
    get pending() { return pending; },
    allowReloadOnce() { allowUnload = true; },
  };
}
