import { describe, expect, it } from 'vitest';
import { buildStyleLibrary } from '../../scripts/style-library.ts';
import { compareStyleToPalette, exploreThemes, orderStyleMatches, styleTraits } from '../../packages/color-engine/src/index.ts';
import type { Palette } from '../../packages/palette-schema/src/index.ts';

const { styles } = await buildStyleLibrary();
const roles = (style: typeof styles[number]) => Object.fromEntries(style.colors.filter(({ role }) => role).map(({ role, hex }) => [role, hex]));
const [dark] = (exploreThemes({ schemaVersion: 1, mode: 'dark', seed: 'rank', candidates: 64, count: 1 }) as { palettes: Palette[] }).palettes;
const matched = (palette: Palette) => styles.map((style) => {
  const version = style.versions.find(({ mode }) => mode === palette.mode);
  return { id: style.id, match: version && compareStyleToPalette(version.mode, roles(style), version.profile, palette) };
});

describe('風格偏差排序', () => {
  it('現行 30 組：同模式可比、另一模式置末，升降冪都保留索引順序', () => {
    const entries = matched(dark);
    expect(entries).toHaveLength(30);
    const lights = styles.filter(({ versions }) => versions.every(({ mode }) => mode === 'light')).map(({ id }) => id);
    for (const direction of ['similar', 'different'] as const) {
      const ordered = orderStyleMatches(entries, direction);
      expect(ordered.slice(-lights.length).map(({ id }) => id)).toEqual(lights);
      const deviations = ordered.slice(0, -lights.length).map(({ match }) => match!.deviation!);
      expect(deviations).toEqual(deviations.toSorted((a, b) => direction === 'similar' ? a - b : b - a));
    }
  });

  it('同分在兩個方向都維持原順序，無可比項不因方向改變位置', () => {
    const entry = (id: string, deviation: number | null) => ({ id, match: { evaluated: deviation === null ? 0 : 1, deviation, features: {}, skipped: {} } });
    const entries = [entry('a', 0.2), entry('none', null), entry('b', 0.1), entry('c', 0.2), { id: 'mode', match: undefined }];
    expect(orderStyleMatches(entries, 'similar').map(({ id }) => id)).toEqual(['b', 'a', 'c', 'none', 'mode']);
    expect(orderStyleMatches(entries, 'different').map(({ id }) => id)).toEqual(['a', 'c', 'b', 'none', 'mode']);
  });

  it('只以可比項平均，來源近中性與缺值都列出理由', () => {
    // 深青：來源沒有文字與邊框角色；單色墨黑：背景近中性。
    const teal = matched(dark).find(({ id }) => id === 'deep-teal-data')!.match!;
    expect(teal.skipped).toMatchObject({ textContrast: 'missing', borderContrast: 'missing', accentHueDistance: 'missing' });
    const mono = matched(dark).find(({ id }) => id === 'monochrome')!.match!;
    expect(mono.skipped).toMatchObject({ backgroundHue: 'neutral', borderContrast: 'missing' });
    for (const match of [teal, mono]) {
      const values = Object.values(match.features).map(({ deviation }) => deviation);
      expect(match.evaluated).toBe(values.length);
      expect(match.deviation).toBeCloseTo(values.reduce((sum, value) => sum + value, 0) / values.length, 12);
      expect(match.evaluated + Object.keys(match.skipped).length).toBe(7);
    }
  });
});

describe('風格特徵分類', () => {
  it('冷暖取背景色相，背景近中性時改取主色；都近中性為中性', () => {
    expect(styleTraits('dark', { background: '#003344', accent: '#ff5500' }).temperature).toBe('cool');
    expect(styleTraits('light', { background: '#ffffff', accent: '#ff5500' }).temperature).toBe('warm');
    expect(styleTraits('light', { background: '#ffffff', accent: '#0066ff' }).temperature).toBe('cool');
    expect(styleTraits('light', { background: '#ffffff', accent: '#222222' }).temperature).toBe('neutral');
  });

  it('彩度取主色、明度取背景、對比取文字與背景', () => {
    expect(styleTraits('light', { background: '#ffffff', accent: '#ff0000', text: '#000000' })).toMatchObject({ chroma: 'high', lightness: 'bright', contrast: 'high' });
    expect(styleTraits('dark', { background: '#000000', accent: '#888888', text: '#888888' })).toMatchObject({ chroma: 'low', lightness: 'deep', contrast: 'moderate' });
  });

  it('來源缺少角色時對應特徵不分類，不猜測', () => {
    expect(styleTraits('dark', { accent: '#ff5500' })).toEqual({ chroma: 'high', temperature: undefined, lightness: undefined, contrast: undefined });
    expect(styleTraits('dark', { background: '#000000' })).toEqual({ chroma: undefined, temperature: undefined, lightness: 'deep', contrast: undefined });
  });

  it('現行 30 組在每個特徵都能縮小範圍', () => {
    for (const trait of ['temperature', 'chroma', 'lightness', 'contrast'] as const) {
      const groups = new Set(styles.flatMap((style) => style.versions.map(({ mode }) => styleTraits(mode, roles(style))[trait])).filter(Boolean));
      expect(groups.size, trait).toBeGreaterThanOrEqual(2);
    }
  });
});
