import { converter, formatHex, formatHex8, toGamut, wcagLuminance } from 'culori';
import type { Color, Oklch } from 'culori';
import { lightPreviewCanvas, parseExplorationRequest } from '@palettediverge/palette-schema';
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
  return tokenFromHex(hex);
}

// 已量化的 sRGB 不再經過 gamut mapping，匯入才能忠實重建原色的表示。
export function tokenFromHex(hex: string) {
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

// 暗色介面提高必要前景亮度，淺色介面降低亮度；最終色對仍由驗證層判定。
function fitLuminance(initial: Oklch, limit: number, light: boolean) {
  const step = light ? -0.025 : 0.025;
  let token = mapToGamut(initial);
  // 使用量化後的亮度，避免原始 OKLCH 與實際 sRGB 的色域差異。
  const outside = () => light ? wcagLuminance(token.hex)! > limit : wcagLuminance(token.hex)! < limit;
  for (let l = initial.l + step; outside() && l >= 0 && l <= 1; l += step) {
    token = mapToGamut({ ...initial, l });
  }
  return token;
}

// 可供診斷逐一檢查候選，未經驗證前不把候選視為合格 palette。
export function generateCandidates(input: unknown): Iterable<Palette['tokens']> {
  return candidatesFor(parseExplorationRequest(input));
}

// 深淺模式保持相同的亂數取樣順序，配對才能以同一序號共享品牌方向。
export function* candidatesFor(request: ExplorationRequest): Generator<Palette['tokens']> {
  const light = request.mode === 'light';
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
    const baseLightness = light ? 0.88 + random() * 0.11 : 0.14 + random() * 0.16;
    const baseChroma = index % 7 === 0 ? 0 : light ? 0.012 + random() * 0.033 : 0.015 + random() * 0.055;
    const surfaceStep = light ? -(0.02 + random() * 0.035) : 0.035 + random() * 0.045;
    const accentLightness = light ? 0.31 + random() * 0.25 : 0.55 + random() * 0.33;
    const accentChroma = 0.06 + random() * 0.16;
    const textHue = random() < 0.5 ? 72 : 255;
    const reference = request.anchors?.length ? toOklch(request.anchors[index % request.anchors.length]) : undefined;
    const mainHue = reference?.h ?? accentHue;
    const mainChroma = reference ? Math.min(0.22, Math.max(0.06, reference.c)) : accentChroma;

    // 角色若已鎖定，直接以原始 sRGB 資料反算表示，不經由生成修正。
    const token = (role: TokenRole, proposed: Oklch, limit?: number) => {
      const lock = request.locks?.[role];
      if (lock) return tokenFromHex(lock);
      return limit === undefined ? mapToGamut(proposed) : fitLuminance(proposed, limit, light);
    };

    const accentLimit = light ? 0.115 : 0.22;
    const accent = token('accent', color(accentLightness, mainChroma, mainHue), accentLimit);
    const accentBase = toOklch(accent.hex)!;
    const accentHover = token('accentHover', color(light ? Math.max(0, accentBase.l - 0.045) : Math.min(0.96, accentBase.l + 0.045), accentBase.c, accentBase.h ?? mainHue), accentLimit);
    const accentActive = token('accentActive', color(light ? Math.max(0, accentBase.l - 0.085) : Math.max(0.55, accentBase.l - 0.045), accentBase.c, accentBase.h ?? mainHue), accentLimit);
    const accentSecondary = token('accentSecondary', color(light ? 0.35 + random() * 0.34 : 0.64 + random() * 0.24, 0.08 + random() * 0.14, (accentBase.h ?? mainHue) + hueOffset), light ? undefined : 0.22);
    const surfaceHoverL = baseLightness + surfaceStep + (light ? -0.035 : 0.045);
    const surfaceRaisedL = baseLightness + surfaceStep + (light ? 0.02 : 0.025);
    const textColor = color(light ? 0.15 + random() * 0.17 : 0.86 + random() * 0.1, 0.03 * random(), textHue);
    const success = token('success', color(light ? 0.5 : 0.77, 0.155, 146), light ? undefined : 0.22);
    const warning = token('warning', color(light ? 0.65 : 0.83, 0.155, 77), light ? undefined : 0.22);
    const danger = token('danger', color(light ? 0.49 : 0.72, 0.18, 24), light ? undefined : 0.22);
    const info = token('info', color(light ? 0.51 : 0.76, 0.135, 245), light ? undefined : 0.22);

    const background = token('background', color(baseLightness, baseChroma, backgroundHue));
    const surface = token('surface', color(baseLightness + surfaceStep, baseChroma * 0.85, backgroundHue));

    // 透明填色使用實際底層，並為共用文字色選擇最差狀態對比更好的方案。
    const onFill = (role: TokenRole, ...fills: string[]) => {
      const underlay = role === 'onAccentSecondary' ? [background.hex] : [surface.hex, background.hex];
      if (light) underlay.push(lightPreviewCanvas);
      const blackText = Math.min(...fills.map((hex) => contrastRatio('#000000', hex, ...underlay)));
      const whiteText = Math.min(...fills.map((hex) => contrastRatio('#ffffff', hex, ...underlay)));
      return token(role, color(blackText >= whiteText ? 0 : 1, 0, 0));
    };

    yield {
      background, surface,
      surfaceRaised: token('surfaceRaised', color(surfaceRaisedL, baseChroma * 0.8, backgroundHue)),
      surfaceHover: token('surfaceHover', color(surfaceHoverL, baseChroma * 0.75, backgroundHue)),
      text: token('text', textColor),
      textMuted: token('textMuted', color(light ? 0.32 + random() * 0.085 : 0.75 + random() * 0.065, 0.025, textHue)),
      textDisabled: token('textDisabled', color(light ? 0.55 : 0.57, 0.02, textHue)),
      borderSubtle: token('borderSubtle', color(surfaceHoverL + (light ? -0.02 : 0.025), baseChroma, backgroundHue)),
      borderInteractive: token('borderInteractive', color(light ? 0.53 : 0.64, 0.035, backgroundHue), light ? 0.12 : 0.19),
      accent, accentHover, accentActive,
      onAccent: onFill('onAccent', accent.hex, accentHover.hex, accentActive.hex),
      accentSecondary,
      onAccentSecondary: onFill('onAccentSecondary', accentSecondary.hex),
      focusRing: token('focusRing', color(light ? 0.49 : 0.87, 0.15, mainHue + 45), light ? 0.11 : 0.28),
      link: token('link', color(light ? 0.43 : 0.81, accentBase.c, mainHue), light ? 0.065 : 0.32),
      success, warning, danger, info,
      onSuccess: onFill('onSuccess', success.hex),
      onWarning: onFill('onWarning', warning.hex),
      onDanger: onFill('onDanger', danger.hex),
      onInfo: onFill('onInfo', info.hex),
      chart1: token('chart1', color(light ? 0.51 : 0.76, 0.16, mainHue), light ? 0.16 : 0.2),
      chart2: token('chart2', color(light ? 0.55 : 0.78, 0.16, mainHue + 90), light ? 0.16 : 0.2),
      chart3: token('chart3', color(light ? 0.48 : 0.74, 0.16, mainHue + 180), light ? 0.16 : 0.2),
      chart4: token('chart4', color(light ? 0.57 : 0.81, 0.16, mainHue + 270), light ? 0.16 : 0.2),
    };
  }
}
