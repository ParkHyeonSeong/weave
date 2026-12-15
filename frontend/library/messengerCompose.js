import { registerUpdateBlocker } from './updateSafety';
import { axios } from './_axios';

export function chatRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // 비보안 HTTP에서도 브라우저 난수로 UUID v4를 만든다.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function chatUserId() {
  try { return JSON.parse(sessionStorage.getItem('profile') || '{}').user_id || null; }
  catch { return null; }
}

export function isChatReady(socket, userId) {
  return !!userId && socket?.readyState === WebSocket.OPEN
    && socket.chatReadyUserId === userId && chatUserId() === userId;
}

// ```(트리플 백틱) 짝이 안 맞으면(홀수) 코드 작성 중
export function isCodeMode(text) {
  return ((text || '').match(/```/g) || []).length % 2 === 1;
}

// 작성부 입력에서 슬래시 명령 상태 파싱
// returns { kind:'menu' } | { kind:'command', type, mode?, keyword } | { kind:'none' }
export function parseSlashInput(val) {
  if (val === '/') return { kind: 'menu' };
  if (val.match(/^\/ta\s/)) return { kind: 'command', type: 'task', mode: 'all', keyword: val.slice(4) };
  if (val.match(/^\/t\s/)) return { kind: 'command', type: 'task', mode: 'my', keyword: val.slice(3) };
  if (val.match(/^\/d\s/)) return { kind: 'command', type: 'doc', keyword: val.slice(3) };
  if (val.match(/^\/i\s/)) return { kind: 'command', type: 'issue', keyword: val.slice(3) };
  if (val.match(/^\/[tdia]?$/) || val.match(/^\/ta?$/)) return { kind: 'menu' };
  return { kind: 'none' };
}

// pendingFiles → onSubmit attachments. done(url)→uploaded:true, ready(file)→uploaded:false. uploading 제외.
export function buildAttachmentsPayload(pendingFiles) {
  return pendingFiles
    .filter((f) => f.status === 'done' || f.status === 'ready')
    .map((f) =>
      f.status === 'done'
        ? { uploaded: true, url: f.url, file_name: f.file_name, file_type: f.file_type, file_size: f.file_size }
        : { uploaded: false, file: f.file, file_name: f.file_name, file_type: f.file_type, file_size: f.file_size }
    );
}

// 방마다 File 객체로 구분한다. 같은 이름의 다른 파일을 보낼 수 있고, 일부만 성공해도 재사용한다.
export async function uploadMessageFiles(roomId, files, uploads, canUpload) {
  const attachments = [];
  for (const item of files) {
    let saved = item.uploaded ? item : uploads.get(item.file);
    if (!saved) {
      if (!canUpload()) return null;
      const form = new FormData();
      form.append('file', item.file);
      const { data } = await axios.post(`/chat/upload?room_id=${roomId}`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      if (!data.status || !data.url) return null;
      saved = data;
      uploads.set(item.file, saved);
    }
    const { url, file_name, file_type, file_size } = saved;
    attachments.push({ url, file_name, file_type, file_size });
  }
  return attachments;
}

// composer payload + 최종 첨부(업로드된 url 배열)로 WS send_message 객체 구성
export function buildSendMessage(roomId, payload, attachments) {
  const ws = {
    action: 'send_message', room_id: roomId, content: payload.content, client_message_id: payload.clientMessageId,
  };
  if (payload.taskId) ws.task_id = payload.taskId;
  if (payload.canvasPageId) ws.canvas_page_id = payload.canvasPageId;
  if (payload.issueId) ws.issue_id = payload.issueId;
  if (payload.mentionedUserIds.length > 0) ws.mentioned_user_ids = payload.mentionedUserIds;
  if (attachments.length > 0) ws.attachments = attachments;
  return ws;
}

export function createMessageAttempt() {
  const attempt = { id: chatRequestId(), uploads: new WeakMap() };
  attempt.confirmed = new Promise(resolve => { attempt.confirm = resolve; });
  return attempt;
}

// 5초는 작성창 잠금을 푸는 시점이다. 같은 초안이면 잠금이 풀린 뒤 도착한 저장 응답도 유효하다.
export function sendAndConfirmMessage(socket, userId, sent, attempt) {
  if (!isChatReady(socket, userId) || !sent.client_message_id) return false;
  return new Promise(resolve => {
    function receive({ detail }) {
      const msg = detail?.message;
      if (detail?.type !== 'new_message' || detail.room_id !== sent.room_id
        || msg?.sender_id !== userId || msg.room_id !== sent.room_id || !msg.message_id
        || msg.client_message_id !== sent.client_message_id || chatUserId() !== userId
        || msg.content !== sent.content
        || msg.task_ref?.task_id !== sent.task_id || msg.doc_ref?.page_id !== sent.canvas_page_id
        || msg.issue_ref?.issue_id !== sent.issue_id) return;
      const files = msg.attachments ?? [];
      const expected = sent.attachments ?? [];
      if (files.length === expected.length && expected.every((file, i) =>
        files[i]?.file_url === file.url && files[i].file_name === file.file_name
      )) {
        attempt.stop();
        attempt.confirm(sent.room_id);
        finish(true);
      }
    }
    function finish(confirmed) {
      clearTimeout(timer);
      socket.removeEventListener('close', fail);
      resolve(confirmed);
    }
    const fail = () => finish(false);
    const timer = setTimeout(fail, 5000);
    attempt.stop?.();
    attempt.stop = () => window.removeEventListener('chat:ws_message', receive);
    window.addEventListener('chat:ws_message', receive);
    socket.addEventListener('close', fail);
    try {
      socket.send(JSON.stringify(sent));
      attempt.sent = true;
    } catch { fail(); }
  });
}

// 방별 작성 중 초안 { input, attachedTask, attachedDoc, attachedIssue, mentionedUserIds, pendingFiles }.
// 세션 메모리에만 둔다(새로고침하면 사라진다). 방을 바꾸거나 목록으로 나갔다 와도 그 방에서 쓰던 것만
// 그 방에 돌아온다 — 첨부 파일명은 올린 방에 묶여 있어 다른 방으로 보내면 안 된다.
const roomDrafts = new Map();

// 초안 자리 = 계정 + 방. 로그아웃은 새로고침 없이 로그인 화면으로 라우팅만 해서 이 메모리가 남으므로,
// 같은 탭에서 다음에 로그인한 계정에게 앞 계정의 초안이 보이면 안 된다. 로그인 정보가 없으면 null.
export function roomDraftKey(roomId) {
  if (!roomId) return null;
  const userId = chatUserId();
  return userId ? `${userId}:${roomId}` : null;
}

export function loadRoomDraft(key) {
  return (key && roomDrafts.get(key)?.draft) || null;
}

// 연결 대기 중인 원본과 업로드가 끝난 첨부는 남긴다. 진행 중인 업로드는 떠나는 작성부에 묶인다.
// 남길 글·참조·첨부가 없으면(보낸 뒤 포함) 초안을 지운다.
export function saveRoomDraft(key, draft) {
  if (!key) return;
  const pendingFiles = draft.pendingFiles.filter((f) => f.status === 'done' || f.status === 'ready');
  const empty = !draft.input && !draft.attachedTask && !draft.attachedDoc && !draft.attachedIssue
    && pendingFiles.length === 0;
  const current = roomDrafts.get(key);
  if (empty) {
    roomDrafts.delete(key);
    current?.release();
    return;
  }
  // 접힌 방의 초안도 계속 보호하되, 다른 계정으로 바뀌면 방 번호도 노출하지 않는다.
  const roomId = Number(key.split(':')[1]);
  const release = current?.release ?? registerUpdateBlocker(() =>
    roomDraftKey(roomId) === key ? { reason: 'chat', roomId } : null
  );
  roomDrafts.set(key, { draft: { ...draft, pendingFiles }, release });
}

export function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
