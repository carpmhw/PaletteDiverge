import { converter, formatHex } from 'culori';
import type { Rgb } from 'culori';
import { chartRoles, lightPreviewCanvas, previewCanvas, projectSurfaces, tokenRoles } from '@palettediverge/palette-schema';
import type { ContrastResult, Mode, Palette, ThemePair, TokenRole } from '@palettediverge/palette-schema';
import { colorVisionModes, simulateVision } from './color-vision.ts';
import { opaque, paint, previewPairs, validateTokens } from './contrast.ts';
import { tokenFromHex } from './generation.ts';

// 允許缺角色：不完整的來源也能比較，缺少的部分標為不可比較而不是當成沒有差異。
type Side = { mode: Mode; tokens: Partial<Record<TokenRole, { hex: string }>> };
type Theme = Side | Pick<ThemePair, 'dark' | 'light'>;
type Measured = { foreground: TokenRole; background: TokenRole; state: ContrastResult['state']; ratio: number };
type Worst = Pick<Measured, 'background' | 'ratio'>;
export type RoleDifference = {
  role: TokenRole; before?: string; after?: string;
  // 任一側透明時註明合成底色與畫面上的實際顏色；canvas 為模式畫布。
  over?: TokenRole | 'canvas'; shown?: { before: string; after: string };
  difference?: { color: number; lightness: number; chroma: number };
  reason?: 'missing-role' | 'missing-base';
};
export type ComparedSide = {
  mode: Mode; status: 'compared';
  roles: RoleDifference[];
  contrast: { foreground: TokenRole; background: TokenRole; state: ContrastResult['state']; required: 3 | 4.5; before: number | null; after: number | null; change: number | null }[];
  worst: { foreground: TokenRole; state: ContrastResult['state']; before: Worst | null; after: Worst | null; change: number | null }[];
  summary: {
    changed: TokenRole[];
    lowestText: { before: Measured; after: Measured } | null;
    charts: { vision: typeof colorVisionModes[number]; before: TokenRole[][]; after: TokenRole[][]; added: TokenRole[][]; removed: TokenRole[][] }[] | null;
  };
};
export type SideComparison = ComparedSide | { mode: Mode; status: 'missing'; missing: 'base' | 'other' };

const toRgb = converter('rgb');
const toOklab = converter('oklab');
const toOklch = converter('oklch');
const requiredPairs = previewPairs.map((pair, index) => ({ ...pair, index })).filter(({ required }) => required > 0);

// 角色在固定預覽中緊鄰的底層，由上到下；前景取第一個相鄰底色，填色取它在色對中的底層。
function layersBehind(role: TokenRole): readonly TokenRole[] {
  const pair = previewPairs.find(({ foreground }) => foreground === role);
  return pair && !(projectSurfaces as readonly string[]).includes(role) ? [pair.background, ...pair.behind] : previewPairs.find(({ background }) => background === role)!.behind;
}

// 畫面上的實際顏色：逐層往下找到不透明底色再合成；途中缺任何一層就無法得知，回傳 undefined。
function displayed({ mode, tokens }: Side, role: TokenRole): Rgb | undefined {
  const stack = [tokens[role]!.hex];
  for (const layer of layersBehind(role)) {
    if (opaque(stack[stack.length - 1])) break;
    if (!tokens[layer]) return undefined;
    stack.push(tokens[layer].hex);
  }
  return stack.reduceRight((below, hex) => paint(toRgb(hex)!, below), toRgb(mode === 'light' ? lightPreviewCanvas : previewCanvas)!);
}

// 逐角色比較實際色值；透明色一律比較合成後的顏色，並註明底色。
function roleDifference(base: Side, other: Side, role: TokenRole): RoleDifference {
  const [before, after] = [base.tokens[role]?.hex, other.tokens[role]?.hex];
  const entry = { role, ...(before && { before }), ...(after && { after }) };
  if (!before || !after) return { ...entry, reason: 'missing-role' };
  const translucent = !opaque(before) || !opaque(after);
  const over = translucent ? { over: layersBehind(role)[0] ?? 'canvas' as const } : {};
  const [left, right] = [displayed(base, role), displayed(other, role)];
  if (!left || !right) return { ...entry, ...over, reason: 'missing-base' };
  const [a, b] = [toOklab(left)!, toOklab(right)!];
  return {
    ...entry, ...over, ...(translucent && { shown: { before: formatHex(left), after: formatHex(right) } }),
    difference: { color: Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b), lightness: b.l - a.l, chroma: toOklch(right)!.c - toOklch(left)!.c },
  };
}

// 沿用固定預覽的對比計算；缺角色時以占位色計算後把受影響的列標為 null，不讓占位值外流。
// 每條疊層路徑各自往下找到第一個不透明色即可判定；被遮住的圖層缺值不影響結果。
function requiredRatios({ mode, tokens }: Side): (number | null)[] {
  const filled = Object.fromEntries(tokenRoles.map((role) => [role, tokenFromHex(tokens[role]?.hex ?? '#000000')])) as Palette['tokens'];
  const checks = validateTokens(filled, mode);
  return requiredPairs.map(({ index, foreground, background, behind, additionalUnderlays = [] }) => {
    const known = [behind, ...additionalUnderlays].every((under) => {
      const path = [background, ...under];
      const end = path.findIndex((role) => !tokens[role] || opaque(tokens[role].hex));
      return end < 0 || tokens[path[end]];
    });
    return tokens[foreground] && known ? checks[index].ratio : null;
  });
}

// 同模式的完整比較。摘要只從明細與色覺模擬挑出數值，不合併成單一好壞分數。
function compareSide(base: Side, other: Side): ComparedSide {
  const roles = tokenRoles.map((role) => roleDifference(base, other, role));
  const [left, right] = [requiredRatios(base), requiredRatios(other)];
  const contrast = requiredPairs.map(({ foreground, background, state, required }, index) => {
    const [before, after] = [left[index], right[index]];
    return { foreground, background, state, required: required as 3 | 4.5, before, after, change: before === null || after === null ? null : after - before };
  });
  // 任一底色缺值時最差值未知，整項標為不可比較。
  const lowest = (rows: typeof contrast, key: 'before' | 'after'): Measured | null => rows.some((row) => row[key] === null) ? null
    : rows.map(({ foreground, background, state, [key]: ratio }) => ({ foreground, background, state, ratio: ratio! }))
      .reduce((worst, row) => row.ratio < worst.ratio ? row : worst);
  const groups = Map.groupBy(contrast, ({ foreground, state }) => `${foreground}/${state}`);
  const worst = [...groups.values()].map((rows) => {
    const [before, after] = (['before', 'after'] as const).map((key) => {
      const row = lowest(rows, key);
      return row && { background: row.background, ratio: row.ratio };
    });
    return { foreground: rows[0].foreground, state: rows[0].state, before, after, change: before && after ? after.ratio - before.ratio : null };
  });
  const texts = contrast.filter(({ required }) => required === 4.5);
  const [before, after] = [lowest(texts, 'before'), lowest(texts, 'after')];
  const drawn = [...projectSurfaces, ...chartRoles];
  const charted = [base, other].every(({ tokens }) => drawn.every((role) => tokens[role]));
  const has = (pairs: TokenRole[][], [a, b]: TokenRole[]) => pairs.some(([x, y]) => x === a && y === b);
  return {
    mode: base.mode, status: 'compared', roles, contrast, worst,
    summary: {
      changed: roles.filter((entry) => entry.before !== entry.after).map(({ role }) => role),
      lowestText: before && after ? { before, after } : null,
      charts: charted ? colorVisionModes.map((vision) => {
        const [old, next] = [base, other].map(({ tokens }) => simulateVision(
          Object.fromEntries(tokenRoles.map((role) => [role, tokens[role] ?? { hex: '#000000' }])) as Palette['tokens'], vision, base.mode).similar as TokenRole[][]);
        return { vision, before: old, after: next, added: next.filter((pair) => !has(old, pair)), removed: old.filter((pair) => !has(next, pair)) };
      }) : null,
    },
  };
}

// 比較兩個候選：單一主題或雙主題都分側處理，只比同模式；缺少的一側標明缺在哪一邊，兩邊都沒有的模式不列出。
export function compareThemes(base: Theme, other: Theme): SideComparison[] {
  const side = (theme: Theme, mode: Mode): Side | undefined => 'dark' in theme ? theme[mode] : theme.mode === mode ? theme : undefined;
  return (['dark', 'light'] as const).flatMap((mode): SideComparison[] => {
    const [left, right] = [side(base, mode), side(other, mode)];
    if (left && right) return [compareSide(left, right)];
    return left || right ? [{ mode, status: 'missing', missing: left ? 'other' : 'base' }] : [];
  });
}
