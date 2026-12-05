import { converter, formatHex, formatHex8, toGamut, wcagLuminance } from 'culori';
import type { Color, Oklch } from 'culori';
import { parseExplorationRequest } from '@palettediverge/palette-schema';
import type { ExplorationRequest, Palette, TokenRole } from '@palettediverge/palette-schema';
import { contrastRatio } from './contrast.ts';
import { seededRandom } from './reproducibility.ts';

const toSrgb = toGamut('rgb', 'oklch');
const toOklch = converter('oklch');
const harmonies = ['mono', 'analogous', 'complementary', 'split', 'triadic', 'free'] as const;

// 以量化後的 HEX 為真值，讓 CSS、距離與對比使用同一組色彩。
export function mapToGamut(color: Color | string) {
  const rgb = toSrgb(color);
  if (!rgb) throw new TypeError('Invalid color.');
  const hex = (rgb.alpha === undefined || rgb.alpha === 1 ? formatHex(rgb) : formatHex8(rgb))!;
  const { l, c, h, alpha } = toOklch(hex)!;
  // 固定小數表示可跨 CSS 與 JSON 讀取，不輸出指數記號。
  const decimal = (number: number) => number.toFixed(8).replace(/\.?0+$/, '');
  const chroma = decimal(c);
  const hue = chroma === '0' ? '0' : decimal(h ?? 0);
  const opacity = alpha === undefined || alpha === 1 ? '' : ` / ${decimal(alpha)}`;
  return { hex, oklch: `oklch(${decimal(l)} ${chroma} ${hue}${opacity})` };
}

// 色相以模數正規化，互動狀態只在有限的明度範圍內修正。
function color(l: number, c: number, h: number): Oklch {
  return { mode: 'oklch', l, c, h: ((h % 360) + 360) % 360 };
}

// 分開打亂兩種色相，避免背景與主色永遠落在固定相對角度。
function shuffledBins(random: () => number): number[] {
  const bins = Array.from({ length: 12 }, (_, index) => index);
  for (let index = bins.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [bins[index], bins[other]] = [bins[other], bins[index]];
  }
  return bins;
}

// 無法用亮底配深字時只調整未鎖定的色彩，實際色對仍由驗證層判定。
function brightToken(initial: Oklch, minimum = 0.18) {
  let token = mapToGamut(initial);
  for (let l = initial.l + 0.025; wcagLuminance(token.hex)! < minimum && l <= 1; l += 0.025) {
    token = mapToGamut({ ...initial, l });
  }
  return token;
}

// 可供診斷逐一檢查候選，未經驗證前不把候選視為合格 palette。
export function generateCandidates(input: unknown): Iterable<Palette['tokens']> {
  return candidatesFor(parseExplorationRequest(input));
}

// 依已驗證的請求在固定預算內產生候選，供引擎與契約測試共用。
export function* candidatesFor(request: ExplorationRequest): Generator<Palette['tokens']> {
  const random = seededRandom(request.seed);
  const baseBins = shuffledBins(random);
  const accentBins = shuffledBins(random);
  for (let index = 0; index < request.candidates; index++) {
    const backgroundHue = baseBins[index % 12] * 30 + random() * 30;
    const accentHue = accentBins[index % 12] * 30 + random() * 30;
    const harmony = request.harmony === 'any' ? harmonies[Math.floor(random() * harmonies.length)] : request.harmony;
    const direction = random() < 0.5 ? -1 : 1;
    const hueOffset = {
      mono: 0, analogous: 30 * direction, complementary: 180,
      split: 150 * direction, triadic: 120 * direction, free: random() * 360,
    }[harmony];
    const baseLightness = 0.14 + random() * 0.16;
    const baseChroma = index % 7 === 0 ? 0 : 0.015 + random() * 0.055;
    const surfaceStep = 0.035 + random() * 0.045;
    const accentLightness = 0.55 + random() * 0.33;
    const accentChroma = 0.06 + random() * 0.16;
    const textHue = random() < 0.5 ? 72 : 255;
    const reference = request.anchors?.length ? toOklch(request.anchors[index % request.anchors.length]) : undefined;
    const mainHue = reference?.h ?? accentHue;
    const mainChroma = reference ? Math.min(0.22, Math.max(0.06, reference.c)) : accentChroma;

    // 角色若已鎖定，直接以原始 sRGB 資料反算表示，不經由生成修正。
    const token = (role: TokenRole, proposed: Oklch, minimum?: number) => {
      const lock = request.locks?.[role];
      if (lock) {
        const converted = mapToGamut(lock);
        return { ...converted, hex: lock };
      }
      return minimum === undefined ? mapToGamut(proposed) : brightToken(proposed, minimum);
    };

    const accent = token('accent', color(accentLightness, mainChroma, mainHue), 0.22);
    const accentBase = toOklch(accent.hex)!;
    const accentHover = token('accentHover', color(Math.min(0.96, accentBase.l + 0.045), accentBase.c, accentBase.h ?? mainHue), 0.22);
    const accentActive = token('accentActive', color(Math.max(0.55, accentBase.l - 0.045), accentBase.c, accentBase.h ?? mainHue), 0.22);
    const accentSecondary = token('accentSecondary', color(0.64 + random() * 0.24, 0.08 + random() * 0.14, (accentBase.h ?? mainHue) + hueOffset), 0.22);
    const surfaceHoverL = baseLightness + surfaceStep + 0.045;
    const surfaceRaisedL = baseLightness + surfaceStep + 0.025;
    const textColor = color(0.86 + random() * 0.1, 0.03 * random(), textHue);
    const success = token('success', color(0.77, 0.155, 146), 0.22);
    const warning = token('warning', color(0.83, 0.155, 77), 0.22);
    const danger = token('danger', color(0.72, 0.18, 24), 0.22);
    const info = token('info', color(0.76, 0.135, 245), 0.22);

    const background = token('background', color(baseLightness, baseChroma, backgroundHue));
    const surface = token('surface', color(baseLightness + surfaceStep, baseChroma * 0.85, backgroundHue));

    // 透明填色使用實際底層，並為共用文字色選擇最差狀態對比更好的方案。
    const onFill = (role: TokenRole, ...fills: string[]) => {
      const underlay = role === 'onAccentSecondary' ? [background.hex] : [surface.hex, background.hex];
      const dark = Math.min(...fills.map((hex) => contrastRatio('#000000', hex, ...underlay)));
      const light = Math.min(...fills.map((hex) => contrastRatio('#ffffff', hex, ...underlay)));
      return token(role, color(dark >= light ? 0 : 1, 0, 0));
    };

    yield {
      background, surface,
      surfaceRaised: token('surfaceRaised', color(surfaceRaisedL, baseChroma * 0.8, backgroundHue)),
      surfaceHover: token('surfaceHover', color(surfaceHoverL, baseChroma * 0.75, backgroundHue)),
      text: token('text', textColor),
      textMuted: token('textMuted', color(0.75 + random() * 0.065, 0.025, textHue)),
      textDisabled: token('textDisabled', color(0.57, 0.02, textHue)),
      borderSubtle: token('borderSubtle', color(surfaceHoverL + 0.025, baseChroma, backgroundHue)),
      borderInteractive: token('borderInteractive', color(0.64, 0.035, backgroundHue), 0.19),
      accent, accentHover, accentActive,
      onAccent: onFill('onAccent', accent.hex, accentHover.hex, accentActive.hex),
      accentSecondary,
      onAccentSecondary: onFill('onAccentSecondary', accentSecondary.hex),
      focusRing: token('focusRing', color(0.87, 0.15, mainHue + 45), 0.28),
      link: token('link', color(0.81, accentBase.c, mainHue), 0.32),
      success, warning, danger, info,
      onSuccess: onFill('onSuccess', success.hex),
      onWarning: onFill('onWarning', warning.hex),
      onDanger: onFill('onDanger', danger.hex),
      onInfo: onFill('onInfo', info.hex),
      chart1: token('chart1', color(0.76, 0.16, mainHue), 0.2),
      chart2: token('chart2', color(0.78, 0.16, mainHue + 90), 0.2),
      chart3: token('chart3', color(0.74, 0.16, mainHue + 180), 0.2),
      chart4: token('chart4', color(0.81, 0.16, mainHue + 270), 0.2),
    };
  }
}
