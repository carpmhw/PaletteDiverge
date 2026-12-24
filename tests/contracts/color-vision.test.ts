import { expect, test } from 'vitest';
import { enhancedText, explore, simulateHex, simulateVision, visionModes } from '../../packages/color-engine/src/index.ts';
import { renderPreview } from '../../packages/preview-components/src/index.ts';

const statuses = ['success', 'warning', 'danger', 'info'] as const;
// 灰階的 OKLab 只剩明度：線性亮度的立方根，與受測程式分開計算。
const lightness = (hex: string) => {
  const value = Number.parseInt(hex.slice(1, 3), 16) / 255;
  return Math.cbrt(value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
};
const gray = (value: number) => `#${value.toString(16).padStart(2, '0').repeat(3)}`;
const darkPalette = () => explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes[0];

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

test('灰階依線性相對亮度轉換並保留透明度', () => {
  expect(visionModes).toEqual(['original', 'protan', 'deutan', 'tritan', 'grayscale']);
  // 0.2126、0.7152、0.0722 為線性值，轉回 sRGB 編碼後分別約 127、220、76。
  expect(['#ff0000', '#00ff00', '#0000ff', '#808080', '#ffffff'].map((hex) => simulateHex(hex, 'grayscale'))).toEqual(['#7f7f7f', '#dcdcdc', '#4c4c4c', '#808080', '#ffffff']);
  expect(simulateHex('#ff000080', 'grayscale')).toBe('#7f7f7f80');
});

test('狀態色在模擬後以 0.08 為界（不含）提示，附名稱與距離；圖表同樣列出', () => {
  const palette = darkPalette();
  const beyond = Array.from({ length: 80 }, (_, step) => 0x60 + step).find((value) => lightness(gray(value)) - lightness(gray(0x60)) >= 0.08)!;
  Object.assign(palette.tokens, Object.fromEntries([['success', gray(0x60)], ['warning', gray(beyond - 1)], ['danger', gray(0xe0)], ['info', gray(0x10)]]
    .map(([role, hex]) => [role, { ...palette.tokens.success, hex }])));
  palette.tokens.chart1.hex = palette.tokens.chart2.hex = '#ff0000';
  const original = structuredClone(palette);
  for (const mode of ['protan', 'deutan', 'tritan', 'grayscale'] as const) {
    const { hints } = simulateVision(palette.tokens, mode);
    expect(hints.filter(({ group }) => group === 'status'), mode).toEqual([
      { group: 'status', roles: ['success', 'warning'], distance: expect.closeTo(lightness(gray(beyond - 1)) - lightness(gray(0x60)), 3) }]);
    expect(hints).toContainEqual({ group: 'chart', roles: ['chart1', 'chart2'], distance: 0 });
  }
  expect(simulateVision(palette.tokens, 'original').hints).toEqual([]);
  palette.tokens.warning.hex = gray(beyond);
  expect(simulateVision(palette.tokens, 'grayscale').hints.filter(({ group }) => group === 'status')).toEqual([]);
  palette.tokens.warning.hex = gray(beyond - 1);
  expect(palette).toEqual(original);
});

test('半透明狀態色依 surface 與背景合成後比較', () => {
  const palette = darkPalette();
  for (const role of statuses) palette.tokens[role].hex = '#ff000000';
  expect(simulateVision(palette.tokens, 'tritan').hints.filter(({ group }) => group === 'status')).toHaveLength(6);
});

test('加強文字：5:1 只達大字門檻，邊界含等號', () => {
  expect([4.49, 4.5, 5, 6.999, 7].map(enhancedText)).toEqual([
    { normal: false, large: false }, { normal: false, large: true }, { normal: false, large: true }, { normal: false, large: true }, { normal: true, large: true }]);
});

test('離線 HTML 列出狀態色提示與加強檢視；原色票、必檢報告與預設輸出不變', () => {
  const palette = darkPalette();
  for (const role of statuses) palette.tokens[role].hex = '#808080';
  const check = palette.contrast.find(({ foreground, background, state }) => foreground === 'text' && background === 'background' && state === 'default')!;
  check.ratio = 5;
  const original = structuredClone(palette);
  const html = renderPreview([palette], false, undefined, { vision: 'grayscale', enhanced: true });
  expect(html).toContain('Similar status colors: Success / Warning (0.000)');
  expect(html).toContain('Add text or an icon');
  const row = (page: string) => page.match(/<tr><th scope="row">text \/ background<\/th><td>default<\/td>.*?<\/tr>/)?.[0];
  expect(row(html)).toBe('<tr><th scope="row">text / background</th><td>default</td><td>5.00</td><td>Pass</td><td>Below 7:1</td><td>Meets 4.5:1</td></tr>');
  // 模擬模式不影響加強判定。
  for (const vision of visionModes) expect(row(renderPreview([palette], false, undefined, { vision, enhanced: true }))).toBe(row(html));
  expect(html).not.toMatch(/(?:src|href)="https?:/);
  expect(palette).toEqual(original);
  expect(renderPreview([palette])).toBe(renderPreview([palette], false, undefined, { enhanced: false }));
  expect(renderPreview([palette])).not.toContain('Enhanced text contrast');
});

test('後台版型以畫面上實際使用的狀態文字色比較', () => {
  const palette = darkPalette();
  for (const role of statuses) palette.tokens[role].hex = '#808080';
  const derived = Object.fromEntries(statuses.map((role, index) => [`${role}Text`, gray(0x20 + index * 0x40)]));
  expect(simulateVision(palette.tokens, 'grayscale', 'dark', derived).hints.filter(({ group }) => group === 'status')).toEqual([]);
});
