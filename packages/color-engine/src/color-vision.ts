import { converter, formatHex, formatHex8 } from 'culori';
import type { Rgb } from 'culori';
import { chartRoles, lightPreviewCanvas, previewCanvas, tokenRoles } from '@palettediverge/palette-schema';
import type { DerivedRole, Mode, Palette, TokenRole } from '@palettediverge/palette-schema';
import { paint } from './contrast.ts';
import { tokenFromHex } from './generation.ts';

// 色覺模擬與灰階分開列名：候選差異只比較三種色覺，灰階只供檢視。
export const colorVisionModes = ['protan', 'deutan', 'tritan'] as const;
export const visionModes = ['original', ...colorVisionModes, 'grayscale'] as const;
export type VisionMode = typeof visionModes[number];
export type VisionHint = { group: 'chart' | 'status'; roles: [TokenRole, TokenRole]; distance: number };

// 前三組為 Machado、Oliveira 與 Fernandes (2009) 的重度模擬矩陣；灰階三個通道都取相對亮度。全部定義在線性 sRGB。
const luminance = [.2126, .7152, .0722];
const matrices = {
  protan: [[.152286, 1.052583, -.204868], [.114503, .786281, .099216], [-.003882, -.048116, 1.051998]],
  deutan: [[.367322, .860646, -.227968], [.280085, .672501, .047413], [-.011820, .042940, .968881]],
  tritan: [[1.255528, -.076749, -.178779], [-.078411, .930809, .147602], [.004733, .691367, .303900]],
  grayscale: [luminance, luminance, luminance],
};
const statusRoles = ['success', 'warning', 'danger', 'info'] as const;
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

// 模擬只供顯示，不替換來源 token；圖表與狀態色提示用 OKLab 距離，與 WCAG 驗證相互獨立。
// 兩組各自在預覽的實際底色上比較，不跨組。後台版型的狀態以衍生文字色呈現，提供 derived 時改比較畫面上的顏色。
export function simulateVision(tokens: Palette['tokens'], mode: VisionMode, paletteMode: Mode = 'dark', derived?: Partial<Record<DerivedRole, string>>) {
  if (mode === 'original') return { tokens, similar: [], hints: [] };
  const simulated = Object.fromEntries(tokenRoles.map((role) => {
    return [role, tokenFromHex(simulateHex(tokens[role].hex, mode))];
  })) as Palette['tokens'];
  // 比較實際畫出的色塊，透明色須依預覽的疊層合成。
  const canvas = toRgb(paletteMode === 'dark' ? previewCanvas : lightPreviewCanvas)!;
  const compare = <Role extends TokenRole>(group: VisionHint['group'], roles: readonly Role[], under: readonly TokenRole[], hexOf: (role: Role) => string) => {
    const base = under.reduce<Rgb>((below, layer) => paint(toRgb(simulated[layer].hex)!, below), canvas);
    const colors = roles.map((role) => toOklab(paint(toRgb(hexOf(role))!, base))!);
    return roles.flatMap((role, index) => roles.slice(index + 1).flatMap((other, offset) => {
      const [left, right] = [colors[index], colors[index + 1 + offset]];
      const distance = Math.hypot(left.l - right.l, left.a - right.a, left.b - right.b);
      return distance < .08 ? [{ group, roles: [role, other] as [Role, Role], distance }] : [];
    }));
  };
  const charts = compare('chart', chartRoles, ['background', 'surface', 'surfaceRaised'], (role) => simulated[role].hex);
  const statuses = compare('status', statusRoles, ['background', 'surface'], (role) => {
    const shown = derived?.[`${role}Text`];
    return shown ? simulateHex(shown, mode) : simulated[role].hex;
  });
  return { tokens: simulated, similar: charts.map(({ roles }) => roles), hints: [...charts, ...statuses] as VisionHint[] };
}
