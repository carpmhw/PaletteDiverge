import { converter, formatHex, formatHex8 } from 'culori';
import type { Rgb } from 'culori';
import { chartRoles, lightPreviewCanvas, previewCanvas, tokenRoles } from '@palettediverge/palette-schema';
import type { Mode, Palette } from '@palettediverge/palette-schema';
import { tokenFromHex } from './generation.ts';

export const visionModes = ['original', 'protan', 'deutan', 'tritan'] as const;
export type VisionMode = typeof visionModes[number];

// Machado、Oliveira 與 Fernandes (2009) 的重度模擬矩陣，定義在線性 sRGB。
const matrices = {
  protan: [[.152286, 1.052583, -.204868], [.114503, .786281, .099216], [-.003882, -.048116, 1.051998]],
  deutan: [[.367322, .860646, -.227968], [.280085, .672501, .047413], [-.011820, .042940, .968881]],
  tritan: [[1.255528, -.076749, -.178779], [-.078411, .930809, .147602], [.004733, .691367, .303900]],
};
const toLinear = converter('lrgb');
const toOklab = converter('oklab');
const toRgb = converter('rgb');

// 固定色和衍生角色採用相同矩陣，預覽中不混用原色與模擬色。
export function simulateHex(hex: string, mode: VisionMode): string {
  if (mode === 'original') return hex;
  const { r, g, b, alpha } = toLinear(hex)!;
  const [red, green, blue] = matrices[mode].map(([x, y, z]) => Math.min(1, Math.max(0, x * r + y * g + z * b)));
  const color = { mode: 'lrgb' as const, r: red, g: green, b: blue, alpha };
  return (alpha === undefined || alpha === 1 ? formatHex(color) : formatHex8(color))!;
}

// 模擬只供顯示，不替換來源 token；圖表提示用 OKLab 距離，與 WCAG 驗證相互獨立。
export function simulateVision(tokens: Palette['tokens'], mode: VisionMode, paletteMode: Mode = 'dark') {
  if (mode === 'original') return { tokens, similar: [] };
  const simulated = Object.fromEntries(tokenRoles.map((role) => {
    return [role, tokenFromHex(simulateHex(tokens[role].hex, mode))];
  })) as Palette['tokens'];
  // 比較實際畫出的色塊，透明的圖表色須依預覽的 surfaceRaised、surface 與背景合成。
  const chartColors = chartRoles.map((role) => {
    const canvas = toRgb(paletteMode === 'dark' ? previewCanvas : lightPreviewCanvas)!;
    const visible = ['background', 'surface', 'surfaceRaised', role] as const;
    return toOklab(visible.reduce<Rgb>((below, layer) => {
      const { r, g, b, alpha = 1 } = toRgb(simulated[layer].hex)!;
      return { mode: 'rgb', r: r * alpha + below.r * (1 - alpha), g: g * alpha + below.g * (1 - alpha), b: b * alpha + below.b * (1 - alpha) };
    }, canvas))!;
  });
  const similar = chartRoles.flatMap((role, index) => {
    const left = chartColors[index];
    return chartRoles.slice(index + 1).flatMap((other, offset) => {
      const right = chartColors[index + 1 + offset];
      return Math.hypot(left.l - right.l, left.a - right.a, left.b - right.b) < .08 ? [[role, other]] : [];
    });
  });
  return { tokens: simulated, similar };
}
