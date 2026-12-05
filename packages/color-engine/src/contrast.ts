import { converter, wcagLuminance } from 'culori';
import type { Rgb } from 'culori';
import { chartRoles, previewCanvas } from '@palettediverge/palette-schema';
import type { ContrastResult, Palette, TokenRole } from '@palettediverge/palette-schema';

type Pair = Pick<ContrastResult, 'foreground' | 'background' | 'required' | 'state'> & {
  behind: readonly TokenRole[];
};

const toRgb = converter('rgb');
const canvas = toRgb(previewCanvas)!;
const panelBackgrounds = ['background', 'surface', 'surfaceRaised', 'surfaceHover'] as const;

// 每個色對明記預覽背景層，透明背景不可拿不相鄰的顏色來驗證。
function pair(
  foreground: TokenRole,
  background: TokenRole,
  required: Pair['required'],
  state: Pair['state'] = 'default',
  behind: Pair['behind'] = background === 'background'
    ? []
    : background === 'surfaceRaised' || background === 'surfaceHover' ? ['surface', 'background'] : ['background'],
): Pair {
  return { foreground, background, required, state, behind };
}

export const previewPairs: readonly Pair[] = [
  ...panelBackgrounds.flatMap((background) => [
    pair('text', background, 4.5),
    pair('textMuted', background, 4.5),
    pair('link', background, 4.5),
    pair('borderInteractive', background, 3),
    pair('focusRing', background, 3, 'focus'),
    pair('borderSubtle', background, 0),
    pair('textDisabled', background, 0),
  ]),
  pair('text', 'surfaceHover', 4.5, 'hover'),
  pair('onAccent', 'accent', 4.5, 'default', ['surface', 'background']),
  pair('onAccent', 'accentHover', 4.5, 'hover', ['surface', 'background']),
  pair('onAccent', 'accentActive', 4.5, 'active', ['surface', 'background']),
  pair('accent', 'surface', 3),
  pair('accentHover', 'surface', 3, 'hover'),
  pair('accentActive', 'surface', 3, 'active'),
  pair('onAccentSecondary', 'accentSecondary', 4.5, 'selected', ['background']),
  pair('onSuccess', 'success', 4.5, 'default', ['surface', 'background']),
  pair('onWarning', 'warning', 4.5, 'default', ['surface', 'background']),
  pair('onDanger', 'danger', 4.5, 'default', ['surface', 'background']),
  pair('onInfo', 'info', 4.5, 'default', ['surface', 'background']),
  ...chartRoles.map((role) => pair(role, 'surfaceRaised', 3)),
];

// 使用 sRGB 的顯示合成結果；驗證前不量化或四捨五入合成色。
function paint(foreground: Rgb, background: Rgb): Rgb {
  const alpha = foreground.alpha ?? 1;
  return {
    mode: 'rgb',
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
  };
}

// foreground 與 background 都須先疊至相鄰的不透明底層，再套 WCAG 亮度。
function ratioOver(foreground: Rgb, background: Rgb, underlay: Rgb) {
  const actualBackground = paint(background, underlay);
  const lightA = wcagLuminance(paint(foreground, actualBackground))!;
  const lightB = wcagLuminance(actualBackground)!;
  return (Math.max(lightA, lightB) + 0.05) / (Math.min(lightA, lightB) + 0.05);
}

// 單對色碼比對用於測試與匯入情境；未提供下層色時採與深色預覽相同的黑色底層。
export function contrastRatio(foreground: string, background: string, ...underlays: string[]): number {
  const underlay = underlays.reduceRight((lower, color) => paint(toRgb(color)!, lower), canvas);
  return ratioOver(toRgb(foreground)!, toRgb(background)!, underlay);
}

// 驗證固定展示的實際色對，失敗時提供建議，但不在驗證中改寫任何色碼。
export function validateTokens(tokens: Palette['tokens']): ContrastResult[] {
  const colors = Object.fromEntries(
    Object.entries(tokens).map(([role, token]) => [role, toRgb(token.hex)!]),
  ) as Record<TokenRole, Rgb>;
  return previewPairs.map(({ foreground, background, state, required, behind }) => {
    const underlay = behind.reduceRight((lower, role) => paint(colors[role], lower), canvas);
    const ratio = ratioOver(colors[foreground], colors[background], underlay);
    const pass = ratio >= required;
    return {
      foreground, background, state, ratio, required, pass,
      ...(!pass && { suggestion: `Increase lightness separation between ${foreground} and ${background}.` }),
    };
  });
}
