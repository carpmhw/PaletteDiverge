import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { canonicalJson, explore, importPalette } from '../../packages/color-engine/src/index.ts';

// 雜湊以正式 v1.0.0 產物記錄，涵蓋順序、ID 與每一個 HEX／OKLCH。
const golden = [
  ['20261205', '2f182e3841c4eb8f5599484d50c1a75affaa2b01da699de77448ad515146ba66'],
  ['phase-2-v1-regression', '4fc5427ca4133aebd6963b6c5889b0c3d36bea727a4ac3dc8b6b01a105f601d7'],
];

test.each(golden)('維持 v1 深色生成的色值與排序，並可匯入舊版識別：%s', (seed, hash) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed, count: 4 });
  const legacy = palettes.map((palette) => {
    const id = `dark-1.0.0-${palette.tokenHash}`;
    const original = { ...palette, id, engineVersion: '1.0.0', fingerprint: { ...palette.fingerprint, id } };
    const imported = importPalette(original);
    expect(imported).toMatchObject({ id, engineVersion: '1.0.0', mode: 'dark' });
    expect(imported.fingerprint).toEqual(original.fingerprint);
    return original;
  });
  const payload = canonicalJson(legacy.map(({ id, tokens }) => ({ id, tokens })));
  expect(createHash('sha256').update(payload).digest('hex')).toBe(hash);
});
