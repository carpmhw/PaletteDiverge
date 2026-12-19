import { converter } from 'culori';
import { lightPreviewCanvas, previewCanvas, styleFeatures } from '@palettediverge/palette-schema';
import type { Mode, Palette, StyleFeature, StyleTargets, TokenRole } from '@palettediverge/palette-schema';
import { paint, projectContrast } from './contrast.ts';
import { neutralChroma } from './project-integration.ts';

const toOklch = converter('oklch');
const toRgb = converter('rgb');

export type StyleSkipReason = 'neutral' | 'missing';
export type StyleMatch = {
  evaluated: number;
  deviation: number | null;
  features: Partial<Record<StyleFeature, { target: number; actual: number; deviation: number }>>;
  skipped: Partial<Record<StyleFeature, StyleSkipReason>>;
  reason?: string;
};

// 各特徵的正規化跨度：明度差值域為 ±1、彩度以 0.4、對比 1–21 取 20、角度取最短弧的 180°；v1 凍結，不隨資料調整。
const spans: Record<StyleFeature, number> = {
  backgroundHue: 180, backgroundChroma: 0.4, surfaceLightness: 2, borderContrast: 20, textContrast: 20, accentChroma: 0.4, accentHueDistance: 180,
};

// 兩個色相的最短弧，結果介於 0–180°。
function hueArc(left: number, right: number) {
  const delta = Math.abs(left - right) % 360;
  return Math.min(delta, 360 - delta);
}

// 由角色色碼計算 v1 特徵；色票 token 與風格來源原色共用此函式，來源缺少的角色記為 missing。
// 背景與表面先疊到模式預覽底色上再量，與固定預覽及專案檢查看到的顏色一致；近中性色不取色相。
export function styleFeatureValues(mode: Mode, colors: Partial<Record<TokenRole, string>>) {
  const values: Partial<Record<StyleFeature, number>> = {};
  const skipped: Partial<Record<StyleFeature, StyleSkipReason>> = {};
  const canvas = toRgb(mode === 'light' ? lightPreviewCanvas : previewCanvas)!;
  const background = colors.background ? paint(toRgb(colors.background)!, canvas) : undefined;
  const surface = background && colors.surface ? paint(toRgb(colors.surface)!, background) : undefined;
  if (background) {
    const { c, h = 0 } = toOklch(background)!;
    values.backgroundChroma = c;
    if (c < neutralChroma) skipped.backgroundHue = 'neutral';
    else values.backgroundHue = h;
  } else {
    skipped.backgroundHue = 'missing';
    skipped.backgroundChroma = 'missing';
  }
  if (background && surface) values.surfaceLightness = toOklch(surface)!.l - toOklch(background)!.l;
  else skipped.surfaceLightness = 'missing';
  if (surface && colors.borderSubtle) values.borderContrast = projectContrast(colors.borderSubtle, surface);
  else skipped.borderContrast = 'missing';
  if (background && colors.text) values.textContrast = projectContrast(colors.text, background);
  else skipped.textContrast = 'missing';
  const accent = colors.accent ? toOklch(colors.accent)! : undefined;
  if (accent) values.accentChroma = accent.c;
  else skipped.accentChroma = 'missing';
  const secondary = colors.accentSecondary ? toOklch(colors.accentSecondary)! : undefined;
  if (!accent || !secondary) skipped.accentHueDistance = 'missing';
  else if (accent.c < neutralChroma || secondary.c < neutralChroma) skipped.accentHueDistance = 'neutral';
  else values.accentHueDistance = hueArc(accent.h ?? 0, secondary.h ?? 0);
  return { values, skipped };
}

// 從一組原色產生可寫入設定檔的目標：只收有值的特徵，四捨五入到四位小數方便閱讀；色相進位到 360 時回到 0。
export function styleProfileFromColors(mode: Mode, colors: Partial<Record<TokenRole, string>>): StyleTargets {
  const { values } = styleFeatureValues(mode, colors);
  return Object.fromEntries(styleFeatures.filter((feature) => values[feature] !== undefined).map((feature) => {
    const rounded = Number(values[feature]!.toFixed(4));
    return [feature, feature === 'backgroundHue' && rounded >= 360 ? 0 : rounded];
  })) as StyleTargets;
}

// 只比較設定了目標的特徵；色票缺值或近中性者列入 skipped 不計分，其餘等權平均且單項封頂 1。
export function matchStyle(targets: StyleTargets, palette: Pick<Palette, 'mode' | 'tokens'>): StyleMatch {
  const colors = Object.fromEntries(Object.entries(palette.tokens).map(([role, { hex }]) => [role, hex]));
  const { values, skipped: unavailable } = styleFeatureValues(palette.mode, colors);
  const features: StyleMatch['features'] = {};
  const skipped: StyleMatch['skipped'] = {};
  for (const feature of styleFeatures) {
    const target = targets[feature];
    if (target === undefined) continue;
    const actual = values[feature];
    if (actual === undefined) {
      skipped[feature] = unavailable[feature]!;
      continue;
    }
    const difference = feature === 'backgroundHue' ? hueArc(target, actual) : Math.abs(target - actual);
    features[feature] = { target, actual, deviation: Math.min(1, difference / spans[feature]) };
  }
  const scored = Object.values(features);
  if (scored.length === 0) {
    const reasons = Object.entries(skipped).map(([feature, reason]) => `${feature} (${reason})`).join(', ');
    return { evaluated: 0, deviation: null, features, skipped, reason: `No target could be compared: ${reasons}.` };
  }
  return { evaluated: scored.length, deviation: scored.reduce((total, { deviation }) => total + deviation, 0) / scored.length, features, skipped };
}

// 排序規則：可評估項數多者優先，再比平均偏差；同分回傳 0，由呼叫端保留原序。
export function compareStyleMatches(left: Pick<StyleMatch, 'evaluated' | 'deviation'>, right: Pick<StyleMatch, 'evaluated' | 'deviation'>) {
  if (left.evaluated !== right.evaluated) return right.evaluated - left.evaluated;
  if (left.deviation === null || right.deviation === null) return 0;
  return left.deviation - right.deviation;
}
