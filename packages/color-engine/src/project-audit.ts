import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { converter } from 'culori';
import type { Rgb } from 'culori';
import { ContractError } from '@palettediverge/palette-schema';
import type { ContrastResult, Mode, ProjectSurface, TokenRole } from '@palettediverge/palette-schema';
import { parseAuditReview } from '@palettediverge/palette-schema/project-audit';
import type { AuditReport, AuditReview, AuditSide } from '@palettediverge/palette-schema/project-audit';
import { readProjectCss } from '@palettediverge/palette-schema/project-css';
import type { ProjectCssDocument, ProjectCssEntry } from '@palettediverge/palette-schema/project-css';
import { contrastUsage, enhancedText, opaque, paint, previewPairs, projectContrast } from './contrast.ts';
import { engineVersion } from './exploration.ts';

// 草稿的模式可能仍待確認，因此不是可執行的審閱清單。
export type ProjectCssInventory = ProjectCssDocument & {
  schemaVersion: 1; source: { sha256: string };
  review: Pick<AuditReview, 'schemaVersion' | 'source'> & { entries: (Omit<AuditReview['entries'][number], 'mode'> & { mode: AuditReview['entries'][number]['mode'] | null })[] };
};
type Color = AuditSide['colors'][number];
type Backdrop = { layers: (TokenRole | 'canvas')[] } | { missing: TokenRole | 'canvas' };

const similarDistance = 0.02;
const similarLimit = 200;
const toRgb = converter('rgb');
const toOklab = converter('oklab');
const requiredPairs = previewPairs.filter(({ required }) => required > 0);
// 沿用固定預覽的疊層作為預設底層；background 之下只有畫布。只當前景的角色沒有單一底色，不列入。
const defaultOver = new Map(previewPairs.map(({ background, behind }) => [background, behind[0] as ProjectSurface | undefined]));
// 選擇器清單會讓同一筆宣告出現在多個作用域；計數與重複只看宣告本身，否則常見寫法會被當成重複。
const declared = <Item extends Pick<ProjectCssEntry, 'line' | 'column'>>(items: readonly Item[]) => [...new Map(items.toReversed().map((item) => [`${item.line}:${item.column}`, item])).values()].reverse();
const position = ({ line, column, scope, name }: Pick<ProjectCssEntry, 'line' | 'column' | 'scope' | 'name'>) => ({ line, column, scope, name });
const keyOf = ({ line, column, scope }: Pick<ProjectCssEntry, 'line' | 'column' | 'scope'>) => `${line}:${column}:${scope}`;

// 雜湊取自原始位元組，換行或編碼的改動也視為不同來源。
export function hashSource(input: Uint8Array): string {
  return bytesToHex(sha256(input));
}

// 第一步只列清單：來源有任何改動都會讓舊的審閱清單失效。
export function inventoryProjectCss(input: Uint8Array): ProjectCssInventory {
  const document = readProjectCss(input);
  const source = { sha256: hashSource(input) };
  return {
    schemaVersion: 1, source, ...document,
    review: { schemaVersion: 1, source, entries: document.entries.map((entry) => ({ ...position(entry), mode: entry.mode ?? null, ...(entry.role && { role: entry.role }) })) },
  };
}

// 找出同模式中距離小於門檻的色值。以 OKLab 分格只比較相鄰格，避免大量變數兩兩相比；
// 只保留最接近的一批並計入省略數，輸出不會隨輸入平方成長。
function findSimilar(points: readonly { color: Color; over?: ProjectSurface | 'canvas'; lab: readonly number[] }[]) {
  const cells = new Map<string, number[]>();
  const found: { left: number; right: number; distance: number }[] = [];
  let total = 0;
  let cutoff = similarDistance;
  // 相同距離時依來源順序，結果才不受分格走訪順序影響。
  const trim = () => {
    found.sort((a, b) => a.distance - b.distance || a.left - b.left || a.right - b.right);
    if (found.length > similarLimit) {
      found.length = similarLimit;
      cutoff = found[similarLimit - 1].distance;
    }
  };
  for (const [right, { lab, over }] of points.entries()) {
    const [l, a, b] = lab;
    const [x, y, z] = lab.map((value) => Math.floor(value / similarDistance));
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -1; dz <= 1; dz += 1) {
      for (const left of cells.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
        const other = points[left];
        // 不透明色疊在任何底色上都不變，可與任何一色比較；兩個半透明色須有相同底色。
        if (over && other.over && over !== other.over) continue;
        const raw = Math.sqrt((l - other.lab[0]) ** 2 + (a - other.lab[1]) ** 2 + (b - other.lab[2]) ** 2);
        if (raw >= similarDistance) continue;
        total += 1;
        // 不同 JavaScript 引擎的立方根末位不一；排序與輸出只取六位小數，CLI 與瀏覽器的順序才一致。
        const distance = Math.round(raw * 1e6) / 1e6;
        if (distance > cutoff) continue;
        found.push({ left, right, distance });
        if (found.length >= similarLimit * 20) trim();
      }
    }
    const cell = `${x},${y},${z}`;
    const members = cells.get(cell);
    if (members) members.push(right);
    else cells.set(cell, [right]);
  }
  trim();
  const shown = ({ color }: typeof points[number]) => ({ ...position(color), hex: color.hex });
  return {
    similar: found.map(({ left, right, distance }) => {
      const over = points[left].over ?? points[right].over;
      return { left: shown(points[left]), right: shown(points[right]), ...(over && { over }), distance };
    }),
    similarOmitted: total - found.length,
  };
}

// 沿引用找到每個變數最終取值的宣告，才能分辨共用同一定義與碰巧同值。
// 引用只指向同作用域且值已確定的名稱；沿途一併記下結果，長引用鏈不會重走。
function findOrigins(entries: readonly ProjectCssEntry[]) {
  const first = new Map<string, ProjectCssEntry>();
  for (const entry of entries) if (!first.has(`${entry.scope} ${entry.name}`)) first.set(`${entry.scope} ${entry.name}`, entry);
  const origins = new Map<string, string>();
  for (const entry of entries) {
    const trail: string[] = [];
    let current = entry;
    while (current.reference && !origins.has(keyOf(current))) {
      trail.push(keyOf(current));
      current = first.get(`${current.scope} ${current.reference}`)!;
    }
    const origin = origins.get(keyOf(current)) ?? `${current.line}:${current.column}`;
    for (const key of [...trail, keyOf(current)]) origins.set(key, origin);
  }
  return origins;
}

// 單一模式的證據。只計算兩端與所有可見底層都已確認的色對，其餘標出缺哪一項，不以預設色代替。
function auditSide(mode: Mode, colors: Color[], canvas: string | undefined, origins: ReadonlyMap<string, string>): AuditSide {
  const roles = new Map<TokenRole, Color>();
  for (const color of colors) {
    if (!color.role) continue;
    const other = roles.get(color.role);
    if (other && (other.hex !== color.hex || other.over !== color.over)) {
      throw new ContractError('INVALID_INPUT', `${mode} ${color.role} has conflicting colors: line ${other.line} ${other.name} and line ${color.line} ${color.name}. Keep one or ignore the other.`);
    }
    roles.set(color.role, other ?? color);
  }
  // 由上到下找到第一個不透明的圖層；途中缺任何一層就無法得知實際顏色。
  const backdrop = (start: TokenRole): Backdrop => {
    const layers: TokenRole[] = [];
    for (let role: TokenRole | undefined = start; role;) {
      if (layers.includes(role)) throw new ContractError('INVALID_INPUT', `${mode} ${role} is layered over itself. Review the "over" values.`);
      const color = roles.get(role);
      if (!color) return { missing: role };
      layers.push(role);
      if (opaque(color.hex)) return { layers };
      role = color.over ?? defaultOver.get(role);
    }
    return canvas ? { layers: [...layers, 'canvas'] } : { missing: 'canvas' };
  };
  const paintLayers = (layers: readonly (TokenRole | 'canvas')[]) => layers.reduceRight<Rgb | undefined>((below, layer) => {
    const color = toRgb(layer === 'canvas' ? canvas! : roles.get(layer)!.hex)!;
    return below ? paint(color, below) : color;
  }, undefined)!;
  // 色對與相近色反覆用到相同底色；各角色只找一次圖層、合成一次。
  const backdrops = new Map([...defaultOver.keys()].map((role) => {
    const found = backdrop(role);
    return [role, 'layers' in found ? { layers: found.layers, color: paintLayers(found.layers) } : found] as const;
  }));

  const checks: AuditSide['checks'] = [];
  const unverified: AuditSide['unverified'] = [];
  for (const { foreground, background: usual, state, required: threshold } of requiredPairs) {
    const front = roles.get(foreground);
    if (!front && !roles.has(usual)) continue;
    const required = threshold as 3 | 4.5;
    const usage = contrastUsage({ foreground, background: usual, state, required, ratio: 1, pass: true } satisfies ContrastResult) as 'text' | 'fill' | 'border';
    // 半透明填色與審閱指定的底層相鄰，須和那個表面比較；沿用預設表面會漏掉實際看不見的按鈕。
    // 換掉原本的底色而不另加一項，同一個失敗才不會重複計數。
    const background = usage === 'fill' && front?.over && !opaque(front.hex) ? front.over : usual;
    const under = backdrops.get(background)!;
    if (!front || 'missing' in under) {
      unverified.push({ foreground, background, state, usage, required, missing: [...(front ? [] : [foreground]), ...('missing' in under ? [under.missing] : [])] });
      continue;
    }
    const ratio = projectContrast(front.hex, under.color);
    checks.push({
      foreground, background, state, usage, foregroundHex: front.hex, backgroundHex: roles.get(background)!.hex, layers: under.layers,
      ratio, required, pass: ratio >= required, ...(usage === 'text' && { enhanced: enhancedText(ratio) }),
    });
  }

  const withoutBackdrop: AuditSide['withoutBackdrop'] = [];
  const points = new Map<string, Parameters<typeof findSimilar>[0][number]>();
  for (const color of colors) {
    const translucent = !opaque(color.hex);
    const over = translucent ? color.over ?? (color.role === 'background' ? 'canvas' : color.role && defaultOver.get(color.role)) : undefined;
    const under = over === 'canvas' ? canvas && { color: toRgb(canvas)! } : over && backdrops.get(over)!;
    if (translucent && (!under || 'missing' in under)) {
      withoutBackdrop.push(position(color));
      continue;
    }
    // 相同色值已列為重複，近似只比較第一次出現的位置。
    const key = `${color.hex}/${over ?? ''}`;
    if (points.has(key)) continue;
    const front = toRgb(color.hex)!;
    const { l, a, b } = toOklab(under && 'color' in under ? paint(front, under.color) : front)!;
    points.set(key, { color, ...(over && { over }), lab: [l, a, b] });
  }

  return {
    colors,
    unmapped: declared(colors.filter(({ role }) => !role)).map(position),
    duplicates: [...Map.groupBy(declared(colors), ({ hex }) => hex)].filter(([, members]) => members.length > 1)
      .map(([hex, members]) => ({ hex, shared: new Set(members.map((member) => origins.get(keyOf(member)))).size === 1, members: members.map(position) })),
    ...findSimilar([...points.values()]),
    withoutBackdrop: declared(withoutBackdrop), checks, unverified,
    suggestions: checks.filter(({ pass }) => !pass).map(({ foreground, background, state }) => ({ foreground, background, state, action: 'increase-lightness-separation' as const })),
  };
}

// 依已確認的審閱清單產生報告。CLI 與 Explorer 都從原始位元組走同一入口，順序只取決於來源位置；
// 不修改來源、不合併顏色，也不給整站合格的結論。
export function auditProjectCss(input: Uint8Array, reviewInput: unknown): AuditReport {
  const review = parseAuditReview(reviewInput);
  const { source, entries, skipped } = inventoryProjectCss(input);
  if (review.source.sha256 !== source.sha256) {
    throw new ContractError('INVALID_INPUT', 'The CSS changed since this review. List the variables again and review them.');
  }
  const known = new Map(entries.map((entry) => [keyOf(entry), entry]));
  for (const entry of review.entries) {
    if (known.get(keyOf(entry))?.name !== entry.name) {
      throw new ContractError('INVALID_INPUT', `Line ${entry.line}: ${entry.name} (${entry.scope}) is not in the CSS. List the variables again and review them.`);
    }
  }
  const choices = new Map(review.entries.map((entry) => [keyOf(entry), entry]));
  const reviewed = entries.map((entry) => ({ entry, choice: choices.get(keyOf(entry)) }));
  const canvas = review.canvas ?? {};
  const origins = findOrigins(entries);
  const sides: AuditReport['sides'] = {};
  for (const mode of ['dark', 'light'] as const) {
    const colors = reviewed.flatMap(({ entry, choice }): Color[] => choice?.mode === mode || choice?.mode === 'both' ? [{
      ...position(entry), hex: entry.hex, ...(entry.reference && { reference: entry.reference }),
      ...(choice.role && { role: choice.role }), ...(choice.over && { over: choice.over }),
    }] : []);
    if (colors.length) sides[mode] = auditSide(mode, colors, canvas[mode], origins);
  }
  // 有角色的以角色比對，沒有角色的退回變數名稱；兩側都沒有的項目無從得知，不列出。
  const missingCounterparts = (['dark', 'light'] as const).flatMap((mode) => {
    const missing = mode === 'dark' ? 'light' : 'dark';
    const [roles, variables] = [new Set(sides[missing]?.colors.map(({ role }) => role)), new Set(sides[missing]?.colors.map(({ name }) => name))];
    return declared((sides[mode]?.colors ?? []).filter(({ role, name }) => role ? !roles.has(role) : !variables.has(name)))
      .map((color) => ({ ...position(color), mode, missing, ...(color.role && { role: color.role }) } as const));
  });
  const unreviewed = reviewed.filter(({ choice }) => !choice).map(({ entry }) => position(entry));
  const all = Object.values(sides);
  const total = (count: (side: AuditSide) => number) => all.reduce((sum, side) => sum + count(side), 0);
  const [checked, failed, unverified, unmapped] = [
    total(({ checks }) => checks.length), total(({ suggestions }) => suggestions.length), total((side) => side.unverified.length), total((side) => side.unmapped.length),
  ];
  return {
    schemaVersion: 1, engineVersion,
    source: { ...source, origin: review.source.origin ?? null, license: review.source.license ?? null },
    canvas, sides, missingCounterparts, unreviewed,
    ignored: reviewed.filter(({ choice }) => choice?.mode === 'ignore').map(({ entry }) => position(entry)),
    skipped: skipped.map(({ line, column, reason, name, scope }) => ({ line, column, reason, ...(name && { name }), ...(scope && { scope }) })),
    summary: {
      outcome: failed ? 'failed' : checked ? 'no-known-failures' : 'nothing-checked',
      checked, failed, unverified, unmapped, unreviewed: unreviewed.length, missingCounterparts: missingCounterparts.length, skipped: skipped.length,
      // 間距、字型等非色彩變數（value）不影響完整度；其他略過項目可能是沒核對到的顏色。
      complete: checked > 0 && !unverified && !unmapped && !unreviewed.length && !missingCounterparts.length
        && !total(({ withoutBackdrop }) => withoutBackdrop.length) && skipped.every(({ reason }) => reason === 'value'),
    },
  };
}
