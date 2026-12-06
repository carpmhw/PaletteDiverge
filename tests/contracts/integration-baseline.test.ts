import { expect, test } from 'vitest';
import { distance, exploreThemes } from '../../packages/color-engine/src/index.ts';
import { canonicalHash } from '../../packages/color-engine/src/reproducibility.ts';

// 正式 v4.0.0 release 的 ZIP 已核對 SHA-256；不把跨版本 ID 納入此相容基準。
const baseline = [
  ['dark', 'e9232ba689629a766e2ddad64dafc81c2553d9a827453ed98204303d878ed560'],
  ['light', 'cd005c4cd646a3772bff0cdf35a44de2cfd450151cfd82b842a041dcbd7c4294'],
  ['paired', '94e8076cffd673b8748448a3a46ee42335b9a94e3ae7253aeb932201235c101f'],
  ['independent', 'f61f72fe188048e0063bd7380828eb7d6043a0a6b368a7324a2a8545d1214546'],
] as const;

test.each(baseline)('未啟用整合時保留 v4 色值、排序與距離：%s', (mode, expected) => {
  const options = mode === 'dark' || mode === 'light' ? { mode } : { mode: 'both', pairing: mode };
  const result = exploreThemes({ schemaVersion: 1, seed: '20261205', ...options });
  const sides = 'pairs' in result ? [result.pairs.map((pair) => pair.dark), result.pairs.map((pair) => pair.light)] : [result.palettes];
  expect(sides.every((side) => side.length === 12)).toBe(true);
  expect(canonicalHash(sides.map((side) => ({
    hashes: side.map((palette) => palette.tokenHash),
    colors: side.map((palette) => palette.tokens),
    distances: side.flatMap((palette, index) => side.slice(index + 1).map((other) => distance(palette.fingerprint, other.fingerprint))),
  })))).toBe(expected);
});
