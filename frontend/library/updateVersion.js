import { scrumSchemaVersion } from './scrumSchema.json';

let tabVersion;

const validId = (id) => typeof id === 'string' && id.length > 0 && id.trim() === id;
const validSchema = (value) => Number.isSafeInteger(value) && value > 0;

export function readTabVersion() {
  if (typeof window === 'undefined' || process.env.NODE_ENV === 'development') return null;
  if (!tabVersion) {
    const buildId = window.__NEXT_DATA__?.buildId;
    if (!validId(buildId) || !validSchema(scrumSchemaVersion)) return null;
    tabVersion = Object.freeze({ buildId, scrumSchemaVersion });
  }
  return tabVersion;
}

async function readJson(url, signal) {
  if (signal?.aborted) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const abort = () => {
    clearTimeout(timer);
    controller.abort();
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    // 배포 중의 오류 응답으로 인증 만료 처리가 일어나지 않도록 공용 인터셉터를 거치지 않는다.
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return null;
    const data = await response.json();
    return controller.signal.aborted ? null : data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function checkVersion(tab, { signal, checkHealth = false } = {}) {
  const versionRequest = readJson('/version.json', signal);
  const healthRequest = checkHealth ? readJson('/api/health', signal) : null;
  const version = await versionRequest;
  const target = validId(version?.buildId) && validSchema(version.scrumSchemaVersion)
    ? { buildId: version.buildId, scrumSchemaVersion: version.scrumSchemaVersion } : null;
  const sameId = target?.buildId === tab.buildId;
  const same = sameId && target.scrumSchemaVersion === tab.scrumSchemaVersion;
  if (!checkHealth && (!target || same)) return { status: same ? 'same' : 'waiting', ...target };

  const health = await (healthRequest || readJson('/api/health', signal));
  const serverSchemaVersion = health?.scrumSchemaVersion;
  if (health?.status !== 'ok' || health.service !== 'weave-api' || !validSchema(serverSchemaVersion)) {
    return { status: 'waiting', ...target };
  }
  // 백엔드만 먼저 바뀐 동안은 같은 문서를 다시 열어도 호환성이 회복되지 않는다.
  if (target?.scrumSchemaVersion !== serverSchemaVersion || (sameId && !same)) {
    return { status: 'waiting', ...target, serverSchemaVersion };
  }
  return { status: same ? 'same' : 'ready', ...target, serverSchemaVersion };
}
