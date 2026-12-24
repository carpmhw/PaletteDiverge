import { converter, wcagLuminance } from 'culori';
import type { Rgb } from 'culori';
import { chartRoles, lightPreviewCanvas, previewCanvas } from '@palettediverge/palette-schema';
import type { ContrastResult, Mode, Palette, ProjectSurface, TokenRole } from '@palettediverge/palette-schema';

type Pair = Pick<ContrastResult, 'foreground' | 'background' | 'required' | 'state'> & {
  behind: readonly TokenRole[];
  additionalUnderlays?: readonly (readonly TokenRole[])[];
};

const toRgb = converter('rgb');
const canvas = toRgb(previewCanvas)!;
const lightCanvas = toRgb(lightPreviewCanvas)!;
const panelBackgrounds = ['background', 'surface', 'surfaceRaised', 'surfaceHover'] as const;
const dialogLayers = ['surfaceRaised', 'surface', 'background'] as const;

// 每個色對明記預覽背景層，透明背景不可拿不相鄰的顏色來驗證。
function pair(
  foreground: TokenRole,
  background: TokenRole,
  required: Pair['required'],
  state: Pair['state'] = 'default',
  behind: Pair['behind'] = background === 'background'
    ? []
    : background === 'surfaceRaised' || background === 'surfaceHover' ? ['surface', 'background'] : ['background'],
  additionalUnderlays?: Pair['additionalUnderlays'],
): Pair {
  return { foreground, background, required, state, behind, ...(additionalUnderlays && { additionalUnderlays }) };
}

export const previewPairs: readonly Pair[] = [
  ...panelBackgrounds.flatMap((background) => [
    pair('text', background, 4.5, 'default', undefined,
      background === 'surface' ? [['surface', 'background'], dialogLayers] : undefined),
    pair('textMuted', background, 4.5),
    pair('link', background, 4.5),
    pair('borderInteractive', background, 3),
    pair('focusRing', background, 3, 'focus'),
    pair('borderSubtle', background, 0),
    pair('textDisabled', background, 0),
  ]),
  pair('text', 'surfaceHover', 4.5, 'hover', undefined, [dialogLayers]),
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

// 完全不透明的顏色會遮住下方所有圖層。
export const opaque = (hex: string) => hex.length === 7 || hex.endsWith('ff');

// 由上到下列出實際看得到的圖層：遇到第一個不透明的就停止。
export function visibleLayers(tokens: Palette['tokens'], layers: readonly TokenRole[]): readonly TokenRole[] {
  const end = layers.findIndex((role) => opaque(tokens[role].hex));
  return end < 0 ? layers : layers.slice(0, end + 1);
}

// 必要色對的比值取決於哪些角色：前景、底色，以及透過半透明底色看到的各層。
export function contrastSources(tokens: Palette['tokens'], check: Pick<ContrastResult, 'foreground' | 'background' | 'state'>): readonly TokenRole[] {
  const { foreground, background, behind, additionalUnderlays = [] } = previewPairs.find((entry) =>
    entry.foreground === check.foreground && entry.background === check.background && entry.state === check.state)!;
  return [foreground, ...[behind, ...additionalUnderlays].flatMap((under) => visibleLayers(tokens, [background, ...under]))];
}

// 專案檢查共用固定預覽的 sRGB 疊色，保留浮點值供對比與 OKLCH 判斷。
export function projectSurfaceColor(palette: Pick<Palette, 'mode' | 'tokens'>, role: ProjectSurface): Rgb {
  let base = paint(toRgb(palette.tokens.background.hex)!, palette.mode === 'light' ? lightCanvas : canvas);
  if (role !== 'background') base = paint(toRgb(palette.tokens.surface.hex)!, base);
  if (role === 'surfaceRaised' || role === 'surfaceHover') base = paint(toRgb(palette.tokens[role].hex)!, base);
  return base;
}

// 專案文字要和實際表面比較，透明前景不提前量化。
export function projectContrast(color: string, surface: Rgb): number {
  return ratioOver(toRgb(color)!, surface, surface);
}

// 相同角色可在不同色對充當不同用途，不能只依角色名稱判斷。
export function contrastUsage(check: ContrastResult): 'text' | 'fill' | 'border' | 'decor' {
  if (check.required === 0) return 'decor';
  if (check.required === 4.5) return 'text';
  return check.foreground.startsWith('accent') ? 'fill' : 'border';
}

// 加強文字門檻（WCAG 1.4.6）：一般文字 7:1、明確的大字 4.5:1。只供另列審閱，不影響基本判定、生成或排序。
export function enhancedText(ratio: number) {
  return { normal: ratio >= 7, large: ratio >= 4.5 };
}

export { paint };

// 顯示用的對比值一律無條件捨去到兩位：四捨五入會把 4.4955 顯示成 4.50，卻標為未通過。
// 加 1e-9 只為吸收浮點誤差（例如 4.56 乘 100 得到 455.99999999999994）；合格判定與 JSON 仍用原值。
export function formatRatio(ratio: number): string {
  return (Math.floor(ratio * 100 + 1e-9) / 100).toFixed(2);
}

// 單對色碼比對用於測試與匯入情境；未提供下層色時採與深色預覽相同的黑色底層。
export function contrastRatio(foreground: string, background: string, ...underlays: string[]): number {
  const underlay = underlays.reduceRight((lower, color) => paint(toRgb(color)!, lower), canvas);
  return ratioOver(toRgb(foreground)!, toRgb(background)!, underlay);
}

// 驗證固定展示的實際色對，失敗時提供建議，但不在驗證中改寫任何色碼。
export function validateTokens(tokens: Palette['tokens'], mode: Mode = 'dark'): ContrastResult[] {
  const colors = Object.fromEntries(
    Object.entries(tokens).map(([role, token]) => [role, toRgb(token.hex)!]),
  ) as Record<TokenRole, Rgb>;
  return previewPairs.map(({ foreground, background, state, required, behind, additionalUnderlays = [] }) => {
    const base = mode === 'light' ? lightCanvas : canvas;
    // 重複使用的角色只列一筆報告，但以預覽中最不利的相鄰背景判定。
    const ratio = Math.min(...[behind, ...additionalUnderlays].map((layers) => {
      const underlay = layers.reduceRight((lower, role) => paint(colors[role], lower), base);
      return ratioOver(colors[foreground], colors[background], underlay);
    }));
    const pass = ratio >= required;
    return {
      foreground, background, state, ratio, required, pass,
      ...(!pass && { suggestion: `Increase lightness separation between ${foreground} and ${background}.` }),
    };
  });
}
