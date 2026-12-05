import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('Skill 發佈目錄的版本與所有資源雜湊可獨立核對', () => {
  const root = fileURLToPath(new URL('../../skills/color-exploration/', import.meta.url));
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  const entry = join(root, manifest.entrypoint);
  const version = spawnSync(process.execPath, [entry, '--version', '--json'], { encoding: 'utf8' });
  expect(version.status).toBe(0);
  expect(JSON.parse(version.stdout)).toEqual({
    skillVersion: manifest.skillVersion,
    engineVersion: manifest.engineVersion,
    schemaVersion: manifest.schemaVersion,
  });
  expect(manifest.resources.map(({ path }: { path: string }) => path)).toContain('THIRD-PARTY-LICENSES.txt');
  for (const { path, sha256 } of manifest.resources) {
    expect(createHash('sha256').update(readFileSync(join(root, path))).digest('hex')).toBe(sha256);
  }
});
