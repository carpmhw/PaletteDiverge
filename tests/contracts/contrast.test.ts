import { expect, test } from 'vitest';
import { contrastRatio, explore, formatRatio, generateCandidates, validateTokens } from '../../packages/color-engine/src/index.ts';

test('WCAG 公式以未四捨五入的比值比較', () => {
  expect(contrastRatio('#ffffff', '#000000')).toBe(21);
  const ratio = contrastRatio('#777777', '#070707');
  expect(ratio.toFixed(2)).toBe('4.50');
  expect(ratio).toBeLessThan(4.5);
});

test('透明前景及背景皆以相鄰底色合成', () => {
  expect(contrastRatio('#ffffff80', '#000000')).toBeCloseTo(5.3172100023, 8);
  expect(contrastRatio('#ffffff', '#00000000', '#ffffff')).toBe(1);
});

test('鎖定文字仍會依預覽狀態回報不合格及修正建議', () => {
  const [tokens] = generateCandidates({
    schemaVersion: 1, mode: 'dark', seed: 'contrast', candidates: 1,
    locks: { onAccent: '#999999', accent: '#999999' },
  });
  const results = validateTokens(tokens);
  const failed = results.find((pair) => pair.foreground === 'onAccent' && pair.background === 'accent');
  expect(tokens.onAccent.hex).toBe('#999999');
  expect(failed).toMatchObject({ ratio: 1, required: 4.5, pass: false, suggestion: expect.any(String) });
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({ state: 'hover', background: 'accentHover' }),
    expect.objectContaining({ state: 'active', background: 'accentActive' }),
    expect.objectContaining({ state: 'selected' }),
    expect.objectContaining({ state: 'focus', foreground: 'focusRing' }),
  ]));
});

test('透明狀態色試算實際底色來選擇未鎖定的文字', () => {
  const result = explore({
    schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 64, count: 2,
    locks: { info: '#ffffff00' },
  });
  expect(result.palettes).toHaveLength(2);
  expect(result.palettes.every(({ tokens }) => tokens.info.hex === '#ffffff00' && tokens.onInfo.hex === '#ffffff')).toBe(true);
});

// 顯示用的對比值只捨去不進位，避免 4.4955 顯示成 4.50 卻標為未通過。
test('formatRatio 無條件捨去到兩位並補零', () => {
  const cases: [number, string][] = [[4.4955, '4.49'], [4.5, '4.50'], [4.56, '4.56'], [4.567, '4.56'], [21, '21.00'], [1, '1.00'], [4.499999999, '4.49']];
  for (const [ratio, text] of cases) expect(formatRatio(ratio)).toBe(text);
});

test('validateTokens 的 ratio 保留原始浮點數', () => {
  const [source] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  expect(validateTokens(source.tokens).some(({ ratio }) => String(ratio) !== ratio.toFixed(2))).toBe(true);
});
