import { expect, test } from 'vitest';
import { canonicalJson, contrastRatio, distance, explore } from '../../packages/color-engine/src/index.ts';
import { resultSchema } from '../../packages/palette-schema/src/index.ts';

const request = { schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 128, count: 4 };

test('淺色探索使用自己的角色明度與對比，並與深色排除隔離', () => {
  const input = { ...request, mode: 'light' };
  const { palettes } = explore(input);
  expect(palettes).toHaveLength(4);
  expect(palettes.every((palette) => palette.mode === 'light' && palette.contrast.every((pair) => pair.pass))).toBe(true);
  expect(Number(palettes[0].tokens.background.oklch.slice(6).split(' ')[0])).toBeGreaterThanOrEqual(.875);
  expect(Number(palettes[0].tokens.text.oklch.slice(6).split(' ')[0])).toBeLessThan(.4);
  const [dark] = explore(request).palettes;
  expect(explore({ ...input, exclude: [dark.fingerprint] })).toEqual(explore(input));
});

test('透明淺色對話框按鈕也須通過其實際背景上的文字對比', () => {
  const { palettes } = explore({ ...request, mode: 'light', candidates: 512, count: 12,
    locks: { surface: '#00000037', surfaceRaised: '#00000000' } });
  expect(palettes.length).toBeGreaterThan(0);
  for (const { tokens } of palettes) {
    expect(contrastRatio(tokens.text.hex, tokens.surface.hex,
      tokens.surfaceRaised.hex, tokens.surface.hex, tokens.background.hex, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  }
});

test('固定請求的結果符合資料契約，且任兩組達到門檻', () => {
  const result = explore(request);
  expect(resultSchema.safeParse(result).success).toBe(true);
  expect(result.palettes).toHaveLength(4);
  expect(canonicalJson(explore(request))).toBe(canonicalJson(result));
  for (const [index, palette] of result.palettes.entries()) {
    expect(result.palettes.slice(index + 1).every((other) => distance(palette.fingerprint, other.fingerprint) >= 0.06)).toBe(true);
  }
});

test('排除同模式 fingerprint，不以 dark 門檻比對 light', () => {
  const original = explore(request).palettes[0].fingerprint;
  const excluded = explore({ ...request, exclude: [original] });
  expect(excluded.palettes.every((palette) => distance(palette.fingerprint, original) >= 0.06)).toBe(true);
  expect(excluded.diagnostics.rejectedSimilarity).toBeGreaterThan(0);
  expect(explore({ ...request, exclude: [{ ...original, mode: 'light' }] })).toEqual(explore(request));
});

test('不足時僅回傳合格部分，對比衝突可回傳空集合', () => {
  const short = explore({ ...request, minDistance: 1 });
  expect(short.palettes).toHaveLength(1);
  expect(short.diagnostics).toMatchObject({ requested: 4, returned: 1, warnings: [expect.any(String)] });
  const conflict = explore({ ...request, locks: { onAccent: '#555555', accent: '#555555' } });
  expect(conflict.palettes).toHaveLength(0);
  expect(conflict.diagnostics).toMatchObject({ generated: 128, rejectedContrast: 128, returned: 0 });
  expect(conflict.diagnostics.warnings.join(' ')).toContain('onAccent');
});
