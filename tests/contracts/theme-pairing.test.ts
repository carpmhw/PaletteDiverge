import { expect, test } from 'vitest';
import { canonicalJson, exploreThemes, importThemePair } from '../../packages/color-engine/src/index.ts';

const request = { schemaVersion: 1, mode: 'both', seed: 'pair-check', count: 3, candidates: 128 };

test('配對主題共享品牌 anchor、種子與 harmony，並可重現及匯入', () => {
  const input = { ...request, pairing: 'paired', anchors: ['#813de0'] };
  const first = exploreThemes(input);
  expect('pairs' in first).toBe(true);
  if (!('pairs' in first)) throw new Error('Expected dual themes.');
  expect(first.pairs).toHaveLength(3);
  expect(canonicalJson(exploreThemes(input))).toBe(canonicalJson(first));
  for (const pair of first.pairs) {
    expect(pair.anchors).toEqual(['#813de0']);
    expect(pair.dark.mode).toBe('dark');
    expect(pair.light.mode).toBe('light');
    expect(pair.dark.seed).toBe(pair.light.seed);
    expect(pair.dark.harmony).toBe(pair.light.harmony);
    expect(importThemePair(JSON.parse(canonicalJson(pair)))).toEqual(pair);
  }
});

test('雙方主色源自同一品牌 anchor，即使候選集各有淘汰', () => {
  const result = exploreThemes({ ...request, seed: '20261205', candidates: 512, count: 12, pairing: 'paired',
    harmony: 'complementary', anchors: ['#ff0000', '#00ffff'] });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  expect(result.pairs).toHaveLength(12);
  for (const { dark, light } of result.pairs) {
    const [darkHue, lightHue] = [dark, light].map(({ tokens }) => Number(tokens.accent.oklch.slice(6, -1).split(' ')[2]));
    const hueGap = Math.abs(darkHue - lightHue);
    expect(Math.min(hueGap, 360 - hueGap)).toBeLessThan(30);
  }
});

test('獨立模式分開取樣，任一側不足時只回傳完整組，加上雙份診斷', () => {
  const result = exploreThemes({ ...request, pairing: 'independent', candidates: 2 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  expect(result.pairs.length).toBeLessThan(3);
  expect(result.pairs.length).toBeGreaterThan(0);
  expect(result.pairs[0].dark.seed).not.toBe(result.pairs[0].light.seed);
  expect(result.diagnostics.dark.requested).toBe(3);
  expect(result.diagnostics.light.requested).toBe(3);
});
