import { expect, test } from 'vitest';
import { explore, simulateVision } from '../../packages/color-engine/src/index.ts';

test.each([
  ['protan', '#6d5f00'],
  ['deutan', '#a39000'],
  ['tritan', '#ff000f'],
] as const)('色覺 %s 模擬改變圖上色彩但不改寫 palette 或對比', (mode, expected) => {
  const [palette] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  palette.tokens.chart1.hex = '#ff0000';
  palette.tokens.chart2.hex = '#ff0000';
  const original = structuredClone(palette);
  const result = simulateVision(palette.tokens, mode);
  expect(result.tokens.chart1.hex).toBe(expected);
  expect(result.similar).toContainEqual(['chart1', 'chart2']);
  expect(palette).toEqual(original);
});

test('圖表相似提示比較合成後的透明顏色', () => {
  const [palette] = explore({ schemaVersion: 1, mode: 'light', seed: '20261205', count: 1 }).palettes;
  palette.tokens.chart1.hex = '#ff000000';
  palette.tokens.chart2.hex = '#0000ff00';
  expect(simulateVision(palette.tokens, 'protan', 'light').similar).toContainEqual(['chart1', 'chart2']);
});
