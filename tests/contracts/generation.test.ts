import { expect, test } from 'vitest';
import { tokenRoles } from '../../packages/palette-schema/src/index.ts';
import { generateCandidates, mapToGamut } from '../../packages/color-engine/src/index.ts';

const request = { schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 24 };

test('超色域色彩映射至 sRGB，OKLCH 對應最終量化 HEX', () => {
  expect(mapToGamut({ mode: 'oklch', l: 1, c: 1, h: 30 }).hex).toBe('#ffffff');
  expect(mapToGamut('#000000')).toEqual({ hex: '#000000', oklch: 'oklch(0 0 0)' });
});

test('固定 seed 重現色相分層，保留中性背景及完整語意角色', () => {
  const candidates = [...generateCandidates(request)];
  expect(candidates).toHaveLength(24);
  expect(candidates).toEqual([...generateCandidates(request)]);
  expect(candidates).not.toEqual([...generateCandidates({ ...request, seed: 'different' })]);
  expect(Object.keys(candidates[0]).sort()).toEqual([...tokenRoles].sort());
  expect(candidates.some(({ background }) => /^#([\da-f]{2})\1\1$/.test(background.hex))).toBe(true);
  expect(candidates.every(({ accent }) => /^#[\da-f]{6}$/.test(accent.hex))).toBe(true);
  expect(new Set(candidates.map(({ accentSecondary }) => accentSecondary.hex)).size).toBeGreaterThan(12);
});

test('色碼鎖定在映射與衍生色產生後依然保留', () => {
  const [tokens] = generateCandidates({
    ...request, harmony: 'triadic', locks: { background: '#121212', accent: '#65ffff' },
  });
  expect(tokens.background.hex).toBe('#121212');
  expect(tokens.accent.hex).toBe('#65ffff');
});
