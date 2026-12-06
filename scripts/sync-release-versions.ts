import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersion } from './release-version.ts';

// 保留 manifest 的原始格式；先確認所有頂層版號可改，再寫入任一工作區。
export function syncReleaseVersions(directories: string[], version: string): string[] {
  compareVersion(version, version);
  const updates = directories.flatMap((directory) => {
    const path = join(directory, 'package.json');
    const original = readFileSync(path, 'utf8');
    const manifest: { version: string } = JSON.parse(original);
    if (manifest.version === version) return [];
    const field = /^ {2}"version": "[^"]+",?$/m;
    if (!field.test(original)) throw new Error(`Expected a top-level version line in ${path}.`);
    const updated = original.replace(field, (line) => line.replace(JSON.stringify(manifest.version), JSON.stringify(version)));
    if (JSON.parse(updated).version !== version) throw new Error(`Could not set the top-level version in ${path}.`);
    return [{ path, updated }];
  });
  for (const { path, updated } of updates) writeFileSync(path, updated);
  return updates.map(({ path }) => path);
}
