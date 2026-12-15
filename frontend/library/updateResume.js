const RESUME = 'weave:update-resume';
const LAST_ATTEMPT = 'weave:update-attempt';
const RESUME_TTL_MS = 5 * 60_000;
const RELOAD_COOLDOWN_MS = 60_000;

function readRecent(key, userId, maxAge) {
  try {
    const value = JSON.parse(sessionStorage.getItem(key));
    if (!userId || value?.userId !== userId || !Number.isFinite(value.at)) return null;
    const age = Date.now() - value.at;
    return age >= 0 && age < maxAge ? value : null;
  } catch {
    return null;
  }
}

function scrumPosition({ boardId, date, day, tab, view, retroView, top, left }) {
  if (!Number.isSafeInteger(boardId) || boardId < 1 || !Number.isInteger(day) || day < 0 || day > 4
    || !['board', 'retro'].includes(tab) || !['day', 'week'].includes(view)
    || !['topic', 'person'].includes(retroView) || !Number.isFinite(top) || !Number.isFinite(left)
    || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return null;
  return { boardId, date, day, tab, view, retroView, top, left };
}

export function saveUpdateResume(from, to, userId, position) {
  const scrum = position && scrumPosition(position);
  if (!from || !to || from === to || !userId || (position && !scrum)) return false;
  const attempt = { at: Date.now(), userId, from, to };
  try {
    sessionStorage.setItem(LAST_ATTEMPT, JSON.stringify(attempt));
    sessionStorage.setItem(RESUME, JSON.stringify({ ...attempt, path: location.pathname, scrum }));
    return true;
  } catch {
    return false;
  }
}

export function readUpdateResume(buildId, userId, boardId) {
  const mark = readRecent(RESUME, userId, RESUME_TTL_MS);
  if (!buildId || mark?.to !== buildId || mark.path !== location.pathname) return null;
  if (boardId) {
    if (mark.scrum?.boardId !== boardId || !scrumPosition(mark.scrum)) return null;
  } else if (mark.scrum) return null;
  return mark;
}

// 전환에 실패하면 위치 표식이 만료돼도 같은 빌드로 무한 재시도하지 않는다.
export function reloadHoldReason(target, userId) {
  const attempt = readRecent(LAST_ATTEMPT, userId, Infinity);
  if (attempt?.to === target) return 'retry';
  return attempt && Date.now() - attempt.at < RELOAD_COOLDOWN_MS ? 'cooldown' : null;
}

export function clearUpdateResume() {
  try { sessionStorage.removeItem(RESUME); } catch {}
}

export function completeUpdateResume({ at, userId }) {
  clearUpdateResume();
  // 성공한 빌드로 나중에 롤백할 수 있으므로 연속 전환을 막는 시각만 남긴다.
  try { sessionStorage.setItem(LAST_ATTEMPT, JSON.stringify({ at, userId })); } catch {}
}

export function clearUpdateSession() {
  clearUpdateResume();
  try { sessionStorage.removeItem(LAST_ATTEMPT); } catch {}
}
