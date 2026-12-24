import { converter } from 'culori';
import { lightPreviewCanvas, previewCanvas, styleFeatures } from '@palettediverge/palette-schema';
import type { Mode, Palette, StyleTargets, TokenRole } from '@palettediverge/palette-schema';
import { paint } from './contrast.ts';
import { neutralChroma } from './project-integration.ts';
import { matchStyle, styleFeatureValues } from './style-profile.ts';
import type { StyleMatch } from './style-profile.ts';

const toOklch = converter('oklch');
const toRgb = converter('rgb');

export type StyleTraits = {
  temperature?: 'warm' | 'cool' | 'neutral';
  chroma?: 'low' | 'medium' | 'high';
  lightness?: 'deep' | 'dark' | 'light' | 'bright';
  contrast?: 'moderate' | 'high';
};

// 供篩選用的粗略分類，只描述來源顏色，不代表品質。冷暖以背景色相為準，背景近中性時改看主色，
// 色相離 60° 較近為暖、離 240° 較近為冷，與局部調整的冷暖方向一致。來源缺角色時留空，不推測。
export function styleTraits(mode: Mode, colors: Partial<Record<TokenRole, string>>): StyleTraits {
  const { values } = styleFeatureValues(mode, colors);
  const { backgroundHue, backgroundChroma, accentChroma, textContrast } = values;
  const background = colors.background ? toOklch(paint(toRgb(colors.background)!, toRgb(mode === 'light' ? lightPreviewCanvas : previewCanvas)!))! : undefined;
  const accent = colors.accent ? toOklch(colors.accent)! : undefined;
  const hue = backgroundHue ?? (accent && accent.c >= neutralChroma ? accent.h : undefined);
  return {
    temperature: backgroundChroma === undefined || (hue === undefined && !accent) ? undefined
      : hue === undefined ? 'neutral' : Math.cos((hue - 60) * Math.PI / 180) >= 0 ? 'warm' : 'cool',
    chroma: accentChroma === undefined ? undefined : accentChroma < 0.1 ? 'low' : accentChroma < 0.2 ? 'medium' : 'high',
    lightness: !background ? undefined : background.l < 0.15 ? 'deep' : background.l < 0.5 ? 'dark' : background.l < 0.975 ? 'light' : 'bright',
    contrast: textContrast === undefined ? undefined : textContrast < 15 ? 'moderate' : 'high',
  };
}

// 沿用相似風格的特徵偏差，只平均可比項；另補上來源本身沒有的特徵與理由，讓七項都有交代。
export function compareStyleToPalette(mode: Mode, colors: Partial<Record<TokenRole, string>>, targets: StyleTargets, palette: Pick<Palette, 'mode' | 'tokens'>): StyleMatch {
  const match = matchStyle(targets, palette);
  const { skipped } = styleFeatureValues(mode, colors);
  return { ...match, skipped: Object.fromEntries(styleFeatures.flatMap((feature) => {
    const reason = match.skipped[feature] ?? skipped[feature];
    return reason && !match.features[feature] ? [[feature, reason]] : [];
  })) };
}

// 沒有可比項的風格不論方向都置末，避免被當成差異最大；同分維持傳入順序。
export function orderStyleMatches<Entry extends { match?: Pick<StyleMatch, 'deviation'> }>(entries: readonly Entry[], direction: 'similar' | 'different'): Entry[] {
  return entries.toSorted((left, right) => {
    const [a, b] = [left.match?.deviation ?? null, right.match?.deviation ?? null];
    if (a === null || b === null) return Number(a === null) - Number(b === null);
    return direction === 'similar' ? a - b : b - a;
  });
}
