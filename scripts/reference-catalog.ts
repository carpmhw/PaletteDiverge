import { access, readFile } from 'node:fs/promises';
import {
  contrastRatio, distance, engineVersion, explore, formatRatio, generateCandidates, previewPairs,
} from '../packages/color-engine/src/index.ts';
import { collectCandidates } from '../packages/color-engine/src/exploration.ts';
import { parseAnchorsFile, parseExplorationRequest } from '../packages/palette-schema/src/index.ts';
import type { Locks, TokenRole } from '../packages/palette-schema/src/index.ts';
import { parseLocksFile, parseReferenceCatalog } from '../packages/palette-schema/src/references.ts';
import type { ReferenceCatalog, ReferenceStyle, ReferenceVersion } from '../packages/palette-schema/src/references.ts';

export const referencesRoot = new URL('../examples/references/', import.meta.url);
// 品質基準與舊範例相同：候選預算 512、組內距離 0.06；換種子固定比較 1–20。
export const baseline = { candidates: 512, minDistance: 0.06, alternativeSeeds: Array.from({ length: 20 }, (_, index) => String(index + 1)) };

export type Recipe = { style: ReferenceStyle; version: ReferenceVersion; locks?: Locks; anchors?: string[] };

// 讀取 JSON 時把缺檔轉成指出相對路徑的錯誤，讓資料庫維護者直接知道哪一筆壞了。
async function readJson(root: URL, path: string): Promise<unknown> {
  const url = new URL(path, root);
  await access(url).catch(() => { throw new Error(`Missing reference file: ${path}`); });
  return JSON.parse(await readFile(url, 'utf8'));
}

// 資料庫唯一的 I/O 邊界：結構交給共用 schema，這裡補檢查檔案存在、鎖色角色與策略是否一致。
// file 預設讀現行索引；讀 legacy 指向的相容索引時，任何可打包的來源都拒絕，相容資料永不進建置。
export async function loadReferenceCatalog(root = referencesRoot, file = 'catalog.json'): Promise<{ catalog: ReferenceCatalog; recipes: Recipe[] }> {
  const catalog = parseReferenceCatalog(await readJson(root, file));
  if (file !== 'catalog.json' && catalog.sources.some(({ distribution }) => distribution === 'bundle')) {
    throw new Error(`${file}: legacy catalogs must not contain bundled sources.`);
  }
  for (const { notice } of catalog.sources) {
    if (notice) await access(new URL(notice, root)).catch(() => { throw new Error(`Missing reference file: ${notice}`); });
  }
  const recipes: Recipe[] = [];
  for (const style of catalog.styles) {
    for (const version of style.versions) {
      const locks = version.locks ? parseLocksFile(await readJson(root, `${version.path}/${version.locks}`)) : undefined;
      const anchors = version.anchors ? parseAnchorsFile(await readJson(root, `${version.path}/${version.anchors}`)) : undefined;
      if ((version.accentStrategy === 'lock') !== Boolean(locks?.accent)) {
        throw new Error(`${style.id}/${version.version}: accentStrategy ${version.accentStrategy} does not match locks.accent.`);
      }
      recipes.push({ style, version, locks, anchors });
    }
  }
  return { catalog, recipes };
}

// 以配方的 mode／locks／anchors 生成；seed 與組數由呼叫端指定，方便換種子比較。
export function runRecipe({ version, locks, anchors }: Recipe, seed = version.seed, count = version.count) {
  return explore({
    schemaVersion: 1, mode: version.mode, seed, count, locks, anchors,
    candidates: baseline.candidates, minDistance: baseline.minDistance,
  });
}

const round = (value: number) => Math.round(value * 10000) / 10000;

// 組內最小成對距離；少於兩組時距離沒有意義，回傳 null 讓報告標成不適用。
function minimumDistance(palettes: ReturnType<typeof explore>['palettes']): number | null {
  let minimum: number | null = null;
  for (const [index, left] of palettes.entries()) {
    for (const right of palettes.slice(index + 1)) {
      const value = distance(left.fingerprint, right.fingerprint);
      minimum = minimum === null ? value : Math.min(minimum, value);
    }
  }
  return minimum === null ? null : round(minimum);
}

// 不足時區分是對比淘汰還是距離淘汰，對比原因列出最常失敗的色對與門檻，方便判斷要調哪個鎖色。
function shortfall(recipe: Recipe, seed: string, count: number, returned: number) {
  if (returned >= count) return null;
  const request = parseExplorationRequest({
    schemaVersion: 1, mode: recipe.version.mode, seed, count, locks: recipe.locks, anchors: recipe.anchors,
    candidates: baseline.candidates, minDistance: baseline.minDistance,
  });
  const { failures, rejectedContrast } = collectCandidates(request);
  const valid = request.candidates - rejectedContrast;
  const pairs = [...failures].sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1)).slice(0, 3)
    .map(([key, rejected]) => {
      const [foreground, background] = key.split(' / ') as [TokenRole, TokenRole];
      const required = Math.max(...previewPairs.filter((pair) => pair.foreground === foreground && pair.background === background)
        .map((pair) => pair.required));
      return { foreground, background, required, rejected };
    });
  return { returned, valid, reason: valid < count ? 'contrast' : 'similarity', pairs };
}

// 主色按鈕各狀態分列實際前景、背景、比值與門檻，不把單一狀態失敗概括成全部失敗。
function interactionPairs(palette: ReturnType<typeof explore>['palettes'][number]) {
  return palette.contrast
    .filter(({ foreground, background }) => background.startsWith('accent') && foreground === 'onAccent'
      || foreground.startsWith('accent') && foreground !== 'accentSecondary' && background === 'surface')
    .map(({ foreground, background, state, ratio, required, pass }) => ({
      state, foreground, background,
      foregroundHex: palette.tokens[foreground].hex, backgroundHex: palette.tokens[background].hex,
      ratio: formatRatio(ratio), required, pass,
    }));
}

// 原始強調色直接鎖定時，引擎會補出的懸停／按下狀態；逐一列出白字、黑字與對卡片的比值，
// 說明失敗出在哪個狀態，而非只說「鎖定失敗」。只取第一個候選，因為狀態色只由強調色與模式決定。
function sourceAccentChecks({ style, version, locks }: Recipe) {
  const accent = style.colors.find(({ role }) => role === 'accent');
  if (!accent) return null;
  const derived = new Set(['accentHover', 'accentActive', 'onAccent']);
  const surfaces = Object.fromEntries(Object.entries(locks ?? {}).filter(([role]) => !derived.has(role)));
  const [tokens] = generateCandidates({
    schemaVersion: 1, mode: version.mode, seed: version.seed, candidates: 1, locks: { ...surfaces, accent: accent.hex },
  });
  const [surface, ...underlay] = [tokens.surface.hex, tokens.background.hex, ...(version.mode === 'light' ? ['#ffffff'] : [])];
  return {
    hex: accent.hex,
    states: (['accent', 'accentHover', 'accentActive'] as const).map((role) => ({
      state: { accent: 'default', accentHover: 'hover', accentActive: 'active' }[role], role, hex: tokens[role].hex,
      whiteText: formatRatio(contrastRatio('#ffffff', tokens[role].hex, surface, ...underlay)),
      blackText: formatRatio(contrastRatio('#000000', tokens[role].hex, surface, ...underlay)),
      againstSurface: formatRatio(contrastRatio(tokens[role].hex, surface, ...underlay)),
      required: { text: 4.5, surface: 3 },
    })),
  };
}

// 由 token 的 oklch 字串換算 OKLab 歐氏距離，避免腳本另外依賴色彩函式庫。
function oklabDistance(left: string, right: string): number {
  const [a, b] = [left, right].map((value) => {
    const [l, c, h] = value.slice(6, -1).split(' ').map(Number);
    return [l, c * Math.cos(h * Math.PI / 180), c * Math.sin(h * Math.PI / 180)];
  });
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// 文字層次與錯誤狀態辨識：列出文字三階在卡片上的比值，以及主色與危險色的 OKLab 距離（只描述，不另訂門檻）。
function readability(palette: ReturnType<typeof explore>['palettes'][number]) {
  const ratio = (role: 'text' | 'textMuted' | 'textDisabled') =>
    palette.contrast.find(({ foreground, background }) => foreground === role && background === 'surface')!.ratio;
  return {
    text: { hex: palette.tokens.text.hex, onSurface: formatRatio(ratio('text')) },
    textMuted: { hex: palette.tokens.textMuted.hex, onSurface: formatRatio(ratio('textMuted')) },
    textDisabled: { hex: palette.tokens.textDisabled.hex, onSurface: formatRatio(ratio('textDisabled')) },
    accentDangerDistance: round(oklabDistance(palette.tokens.accent.oklch, palette.tokens.danger.oklch)),
  };
}

// 單一配方的完整量測：指定 seed 的合格與互動色對，加上換種子的足額率、零結果數、最小距離及不足原因。
// count 可覆寫，用來在建議版改組數時，以相同組數重算原版的換種子結果。
export function measureRecipe(recipe: Recipe, count = recipe.version.count, seeds = baseline.alternativeSeeds) {
  const { version, locks } = recipe;
  const published = runRecipe(recipe);
  const locksPreserved = (palettes: typeof published.palettes) => palettes.every((palette) =>
    Object.entries(locks ?? {}).every(([role, hex]) => palette.tokens[role as TokenRole].hex === hex));
  const alternatives = seeds.map((seed) => {
    const { palettes } = runRecipe(recipe, seed, count);
    if (!locksPreserved(palettes)) throw new Error(`${recipe.style.id}/${version.version}: seed ${seed} changed a locked color.`);
    return { seed, returned: palettes.length, minimumDistance: minimumDistance(palettes), shortfall: shortfall(recipe, seed, count, palettes.length) };
  });
  const distances = alternatives.map(({ minimumDistance: value }) => value).filter((value) => value !== null);
  const full = alternatives.filter(({ returned }) => returned >= count).length;
  return {
    id: recipe.style.id, version: version.version, mode: version.mode, path: version.path,
    published: {
      seed: version.seed, requested: version.count, returned: published.palettes.length,
      locksPreserved: locksPreserved(published.palettes),
      contrastPass: published.palettes.every(({ contrast }) => contrast.every(({ pass }) => pass)),
      minimumDistance: minimumDistance(published.palettes),
      shortfall: shortfall(recipe, version.seed, version.count, published.palettes.length),
      interaction: published.palettes[0] ? interactionPairs(published.palettes[0]) : [],
      readability: published.palettes[0] ? readability(published.palettes[0]) : null,
    },
    sourceAccent: sourceAccentChecks(recipe),
    alternatives: {
      seeds: `${seeds[0]}–${seeds.at(-1)}`, requested: count, full,
      zero: alternatives.filter(({ returned }) => returned === 0).length,
      fullRate: round(full / seeds.length),
      minimumDistance: distances.length ? Math.min(...distances) : null,
      shortfalls: alternatives.filter(({ shortfall: value }) => value).map(({ seed, shortfall: value }) => ({ seed, ...value! })),
    },
  };
}

// 報告標記引擎版本與基準參數；引擎升版後需重跑 check:references --write。
export function qualityReport(recipes: Recipe[]) {
  return {
    schemaVersion: 1, engineVersion,
    baseline: { candidates: baseline.candidates, minDistance: baseline.minDistance, alternativeSeeds: '1–20' },
    command: 'corepack pnpm check:references --write',
    recipes: recipes.map((recipe) => {
      const measured = measureRecipe(recipe);
      const original = recipe.version.version === 'suggested' && recipes.find(({ style, version }) =>
        style.id === recipe.style.id && version.version === 'original' && version.mode === recipe.version.mode);
      // 建議版改了組數時，另以相同組數重算原版，讓足額率可以直接比較。
      if (!original || original.version.count === recipe.version.count) return measured;
      return { ...measured, originalAtSameCount: measureRecipe(original, recipe.version.count).alternatives };
    }),
  };
}
