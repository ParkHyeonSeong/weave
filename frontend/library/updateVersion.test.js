import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nextConfig from '../next.config.mjs';

const writer = fileURLToPath(new URL('../scripts/write-version.mjs', import.meta.url));

function generate(buildId, scrumSchemaVersion) {
  const dir = mkdtempSync(path.join(tmpdir(), 'weave-version-'));
  try {
    for (const folder of ['.next', 'library', 'public']) mkdirSync(path.join(dir, folder));
    writeFileSync(path.join(dir, '.next/BUILD_ID'), buildId);
    writeFileSync(path.join(dir, 'library/scrumSchema.json'), JSON.stringify({ scrumSchemaVersion }));
    const { status, stderr } = spawnSync(process.execPath, [writer], { cwd: dir, encoding: 'utf8' });
    const output = path.join(dir, 'public/version.json');
    return { status, stderr, value: existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('production version metadata', () => {
  it('uses the build ID and the schema supplied to this build', () => {
    const result = generate('0-Yx_A\n', 7);
    expect(result.status, result.stderr).toBe(0);
    expect(result.value).toEqual({ buildId: '0-Yx_A', scrumSchemaVersion: 7 });
  });

  it.each([[' ', 1], ['a', undefined], ['a', '1'], ['a', 0], ['a', 1.5]])(
    'refuses to publish an invalid build ID or schema (%j, %j)', (buildId, schema) => {
      const result = generate(buildId, schema);
      expect(result.status).toBe(1);
      expect(result.value).toBeNull();
    },
  );

  it('disables caching for the version URL', async () => {
    expect(await nextConfig.headers()).toContainEqual({
      source: '/version.json',
      headers: [{ key: 'Cache-Control', value: 'no-store' }],
    });
  });
});
