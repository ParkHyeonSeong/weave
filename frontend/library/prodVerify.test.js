// scripts/prod-verify.sh — 프론트 베이스 이미지만 빌드마다 새로 받고(--pull), 빌드가 실패하면 옮겨진 태그를 실행 중 이미지로 되돌린다.
// 실제 검증·스모크 스크립트를 실행하되 docker·compose는 임시 이미지 파일과 가짜 백엔드 응답을 쓴다.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const version = { buildId: 'candidate', scrumSchemaVersion: 3 };

function runVerify({ failBuild, metadata = version, backendVersion = '3' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'prod-verify-'));
  const exe = (file, lines) => {
    writeFileSync(path.join(dir, file), ['#!/bin/sh', ...lines].join('\n'));
    chmodSync(path.join(dir, file), 0o755);
  };
  try {
    mkdirSync(path.join(dir, 'scripts'));
    mkdirSync(path.join(dir, 'bin'));
    copyFileSync(path.join(ROOT, 'scripts/prod-verify.sh'), path.join(dir, 'scripts/prod-verify.sh'));
    copyFileSync(path.join(ROOT, 'scripts/prod-smoke.sh'), path.join(dir, 'scripts/prod-smoke.sh'));
    mkdirSync(path.join(dir, '.next'));
    mkdirSync(path.join(dir, 'public'));
    writeFileSync(path.join(dir, '.next/BUILD_ID'), version.buildId);
    if (metadata) writeFileSync(path.join(dir, 'public/version.json'), JSON.stringify(metadata));
    exe('compose', [
      `echo "compose $*" >> '${dir}/calls.log'`,
      '[ "$*" = "config --images" ] && { echo weave-backend; echo weave-frontend; exit 0; }',
      failBuild ? `[ "$*" = "${failBuild}" ] && exit 1` : '',
      'exit 0',
    ]);
    // 실행 중 컨테이너의 이미지는 old, 빌드가 옮긴 태그는 new — 되돌리기는 <태그>:pre-verify(old)를 다시 태그해야 한다
    exe('bin/docker', [
      `echo "docker $*" >> '${dir}/calls.log'`,
      'case "$*" in',
      '  "inspect -f {{.Image}} "*) echo sha256:old ;;',
      '  "image inspect -f {{.Id}} "*:pre-verify) echo sha256:old ;;',
      '  "image inspect -f {{.Id}} "*) echo sha256:new ;;',
      '  "run --rm --network none weave-frontend node "*) shift 5; exec "$@" ;;',
      '  "inspect -f {{.State.Status}}"*" weave-smoke-backend") echo "running healthy" ;;',
      '  "exec weave-smoke-backend python "*"/api/health"*) echo "$BACKEND_VERSION" ;;',
      '  "exec weave-smoke-backend curl -fsS http://localhost:8000/api/setup/status") echo \'{"initialized":false}\' ;;',
      '  "exec weave-smoke-backend alembic current") echo "abc (head)" ;;',
      'esac',
      'exit 0',
    ]);
    const r = spawnSync('sh', [path.join(dir, 'scripts/prod-verify.sh')], {
      cwd: dir,
      env: {
        PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
        PROD_COMPOSE: path.join(dir, 'compose'),
        BACKEND_VERSION: backendVersion,
      },
      encoding: 'utf8',
    });
    const calls = readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n');
    return { status: r.status, stderr: r.stderr, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('prod-verify.sh image builds', () => {
  it('pulls the frontend base on every build but not the backend base', () => {
    const r = runVerify();
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.join('\n')).toContain('/api/health');
    expect(r.calls.filter((c) => c.startsWith('compose '))).toEqual([
      'compose config --images',
      'compose build backend',
      'compose build --pull frontend',
    ]);
  });

  it.each([
    ['missing file', null],
    ['wrong build', { ...version, buildId: 'other' }],
    ['missing schema', { buildId: version.buildId }],
    ['invalid schema', { ...version, scrumSchemaVersion: '3' }],
    ['nonpositive schema', { ...version, scrumSchemaVersion: 0 }],
  ])('restores both tags before startup for invalid frontend metadata (%s)', (_, metadata) => {
    const r = runVerify({ metadata });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('VERIFY FAIL: frontend version');
    expect(r.calls.join('\n')).not.toContain('docker compose -p weave-smoke');
    expect(r.calls).toContain('docker tag weave-backend:pre-verify weave-backend');
    expect(r.calls).toContain('docker tag weave-frontend:pre-verify weave-frontend');
  });

  it.each(['2', '', 'bad'])('restores both tags when backend schema is "%s"', (backendVersion) => {
    const r = runVerify({ backendVersion });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('SMOKE FAIL: /api/health');
    expect(r.stderr).toContain('VERIFY FAIL: backend smoke test failed');
    expect(r.calls).toContain('docker tag weave-backend:pre-verify weave-backend');
    expect(r.calls).toContain('docker tag weave-frontend:pre-verify weave-frontend');
  });

  it.each([
    ['build backend', 'backend image build failed'],
    ['build --pull frontend', 'frontend image build failed'],
  ])('a failed `%s` stops there and puts both tags back on the running images', (failBuild, reason) => {
    const r = runVerify({ failBuild });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`VERIFY FAIL: ${reason}`);
    expect(r.calls.filter((c) => c.startsWith('compose ')).at(-1)).toBe(`compose ${failBuild}`);
    expect(r.calls).toContain('docker tag weave-backend:pre-verify weave-backend');
    expect(r.calls).toContain('docker tag weave-frontend:pre-verify weave-frontend');
  });
});
