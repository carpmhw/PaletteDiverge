import { converter } from 'culori';
import type { Oklch, Rgb } from 'culori';
import { ContractError, lightPreviewCanvas, previewCanvas, requestSchema } from '@palettediverge/palette-schema';
import type { ExplorationRequest, IntegrationReport, Mode, Palette, ProjectPalette, ThemePair, TokenRole } from '@palettediverge/palette-schema';
import { parseCounterpartRequest } from '@palettediverge/palette-schema/counterpart';
import type {
  CounterpartFeature, CounterpartReport, CounterpartRequest, CounterpartResult, CounterpartStrategy,
} from '@palettediverge/palette-schema/counterpart';
import { formatRatio, paint, projectContrast } from './contrast.ts';
import { candidateDiagnostics, collectCandidates, distance, engineVersion, restorePalette } from './exploration.ts';
import { inspectProjectPalette, neutralChroma, projectReport } from './project-integration.ts';
import { canonicalHash, paletteIdentity } from './reproducibility.ts';
import { updateThemePair } from './theme-pairing.ts';

const toOklch = converter('oklch');
const toRgb = converter('rgb');

// v1 初始校準值（design.md 決策 3）；變更權重須同步設計與金樣，報告逐筆寫出實際使用的權重。
export const counterpartWeights = Object.freeze({
  brand: { accentHue: 30, backgroundTemperature: 20, surfaceLayering: 15, accentRelation: 15, textContrast: 10, borderStrength: 10 },
  strict: { accentHue: 30, backgroundTemperature: 20, surfaceLayering: 15, accentRelation: 15, textContrast: 10, borderStrength: 10 },
  similar: { accentHue: 10, backgroundTemperature: 25, surfaceLayering: 20, accentRelation: 20, textContrast: 15, borderStrength: 10 },
} satisfies Record<CounterpartStrategy, Record<CounterpartFeature, number>>);
for (const weights of Object.values(counterpartWeights)) Object.freeze(weights);
// 各特徵的正規化跨度取其值域：色相最短弧 180°、彩度 0.4、明度差絕對值 1、對比 1–21 取 20。
const spans = { degrees: 180, chroma: 0.4, lightness: 1, ratio: 20 } as const;

type Colors = Partial<Record<TokenRole, string>>;
type Measured = {
  accent?: Oklch; background?: Oklch; secondary?: Oklch;
  surfaceStep?: number; text?: number; border?: number;
};
type Feature = CounterpartResult['features'][CounterpartFeature] & {};
export type CounterpartMatch = Pick<CounterpartResult, 'score' | 'evaluated' | 'features' | 'skipped'>;

// 依預覽的實際疊層量測：背景疊在模式畫布、表面疊在背景、主色疊在表面、次要色疊在背景，
// 缺背景時只讓畫布承接表面，保留背景缺值，避免替未提供的角色評分。
function measure(mode: Mode, colors: Colors): Measured {
  const canvas = toRgb(mode === 'light' ? lightPreviewCanvas : previewCanvas)!;
  const over = (hex: string | undefined, base: Rgb | undefined) => hex && base ? paint(toRgb(hex)!, base) : undefined;
  const background = over(colors.background, canvas);
  const surface = over(colors.surface, background ?? canvas);
  const lab = (color: Rgb | undefined) => color && toOklch(color)!;
  return {
    background: lab(background),
    accent: lab(over(colors.accent, surface ?? background ?? canvas)),
    secondary: lab(over(colors.accentSecondary, background ?? canvas)),
    surfaceStep: background && surface ? Math.abs(toOklch(surface)!.l - toOklch(background)!.l) : undefined,
    text: background && colors.text ? projectContrast(colors.text, background) : undefined,
    border: surface && colors.borderSubtle ? projectContrast(colors.borderSubtle, surface) : undefined,
  };
}

// 兩個色相的最短弧，結果介於 0–180°。
function hueArc(left: number, right: number) {
  const delta = Math.abs(left - right) % 360;
  return Math.min(delta, 360 - delta);
}

// 色相類特徵：任一側近中性時色相不存在，改比彩度差，不虛構角度。
function hueFeature(source: Oklch, target: Oklch): Omit<Feature, 'weight'> {
  if (source.c < neutralChroma || target.c < neutralChroma) {
    return { source: source.c, target: target.c, unit: 'chroma', deviation: Math.min(1, Math.abs(source.c - target.c) / spans.chroma) };
  }
  return { source: source.h ?? 0, target: target.h ?? 0, unit: 'degrees', deviation: Math.min(1, hueArc(source.h ?? 0, target.h ?? 0) / spans.degrees) };
}

// 以固定側為基準比較一個新側：只計可比的特徵，按策略權重取加權平均偏差並換成 0–100 相似度；
// 沒有任何可比項時分數為 null，不顯示為滿分。分數只描述相似度，對比與專案規則已在之前判定。
export function counterpartMatch(strategy: CounterpartStrategy, source: { mode: Mode; colors: Colors }, target: { mode: Mode; colors: Colors }): CounterpartMatch {
  const weights = counterpartWeights[strategy];
  const left = measure(source.mode, source.colors);
  const right = measure(target.mode, target.colors);
  const features: CounterpartMatch['features'] = {};
  const skipped: CounterpartMatch['skipped'] = {};
  const scalar = (feature: CounterpartFeature, a: number | undefined, b: number | undefined, unit: 'lightness' | 'ratio') => {
    if (a === undefined || b === undefined) skipped[feature] = 'missing';
    else features[feature] = { source: a, target: b, unit, weight: weights[feature], deviation: Math.min(1, Math.abs(a - b) / spans[unit]) };
  };
  for (const [feature, a, b] of [['accentHue', left.accent, right.accent], ['backgroundTemperature', left.background, right.background]] as const) {
    if (!a || !b) skipped[feature] = 'missing';
    else features[feature] = { ...hueFeature(a, b), weight: weights[feature] };
  }
  scalar('surfaceLayering', left.surfaceStep, right.surfaceStep, 'lightness');
  const pairs = [left.accent, left.secondary, right.accent, right.secondary];
  if (pairs.some((color) => !color)) skipped.accentRelation = 'missing';
  else if (pairs.some((color) => color!.c < neutralChroma)) skipped.accentRelation = 'neutral';
  else {
    const [a, b] = [hueArc(left.accent!.h ?? 0, left.secondary!.h ?? 0), hueArc(right.accent!.h ?? 0, right.secondary!.h ?? 0)];
    features.accentRelation = { source: a, target: b, unit: 'degrees', weight: weights.accentRelation, deviation: Math.min(1, Math.abs(a - b) / spans.degrees) };
  }
  scalar('textContrast', left.text, right.text, 'ratio');
  scalar('borderStrength', left.border, right.border, 'ratio');
  const scored = Object.values(features);
  const weight = scored.reduce((total, entry) => total + entry.weight, 0);
  const deviation = scored.reduce((total, entry) => total + entry.weight * entry.deviation, 0);
  return { score: scored.length ? 100 * (1 - deviation / weight) : null, evaluated: scored.length, features, skipped };
}

const colorsOf = ({ tokens }: Pick<Palette, 'tokens'>): Colors => Object.fromEntries(Object.entries(tokens).map(([role, { hex }]) => [role, hex]));

// 固定來源：依最終 HEX 重建識別與對比（保留來源引擎版本），不採信檔案中的通過旗標或 ID。
// 必要色對或適用的專案規則不合格就停止，不調整任何角色；專案設定未涵蓋該模式時標為不適用。
export function verifyCounterpartSource(request: CounterpartRequest): { kept: Palette; project?: ProjectPalette } {
  const raw = 'pairId' in request.source ? (request.source as ThemePair)[request.keep] : request.source as Palette;
  const kept = restorePalette(raw);
  const project = request.integration && inspectProjectPalette(kept, request.integration);
  const failures = [
    ...kept.contrast.filter(({ pass }) => !pass)
      .map(({ foreground, background, state, ratio, required }) => `${foreground} / ${background} (${state}) ${formatRatio(ratio)} < ${required}`),
    ...(project?.checks ?? []).filter(({ pass }) => !pass).map(({ id, foreground, background }) => `${id}: ${foreground}${background ? ` / ${background}` : ''}`),
  ];
  if (failures.length) {
    throw new ContractError('VALIDATION_FAILED', `The kept ${kept.mode} palette fails ${failures.join(', ')}. It is not adjusted; choose a palette that passes.`);
  }
  return { kept, ...(project && { project }) };
}

// 目標模式的取樣請求：沿用來源的 harmony 與 seed，策略只決定主色怎麼引導。
// brand 以原主色為參考色（取色相與彩度，亮度由引擎配合模式），strict 鎖定原 HEX，similar 自由取樣。
// 專案設定原樣傳入：只涵蓋另一模式時，目標側由 collectCandidates 標為不適用而不會被拒絕。
function targetRequest(request: CounterpartRequest, kept: Palette): ExplorationRequest {
  const accent = kept.tokens.accent.hex;
  return requestSchema.parse({
    schemaVersion: 1, mode: request.keep === 'dark' ? 'light' : 'dark', seed: request.seed,
    candidates: request.candidates, count: request.count, minDistance: request.minDistance,
    harmony: kept.harmony, exclude: request.exclude, integration: request.integration,
    ...(request.strategy === 'brand' && { anchors: [accent] }),
    ...(request.strategy === 'strict' && { locks: { accent } }),
  });
}

export type CounterpartOutcome = {
  pairs: ThemePair[]; diagnostics: ThemePair['diagnostics']; report: CounterpartReport; integration?: IntegrationReport;
};

// 依分數由高到低挑選，未評分者排最後，同分保留取樣原序（輸入順序）；
// 每輪剔除與已選新側距離不足者。只比新側：固定側相同，若參與距離則第二組起皆為零。
export function selectCounterparts<T extends { palette: Pick<Palette, 'fingerprint'>; match: Pick<CounterpartMatch, 'score'> }>(
  candidates: readonly T[], count: number, minDistance: number,
) {
  const ranked = candidates.map((candidate, order) => ({ candidate, order }))
    .sort((left, right) => (right.candidate.match.score ?? -1) - (left.candidate.match.score ?? -1) || left.order - right.order);
  const selected: T[] = [];
  let rejectedBySelection = 0;
  for (const { candidate } of ranked) {
    if (selected.length >= count) break;
    if (selected.some(({ palette }) => distance(palette.fingerprint, candidate.palette.fingerprint) < minDistance)) {
      rejectedBySelection++;
      continue;
    }
    selected.push(candidate);
  }
  return { selected, rejectedBySelection };
}

// 使用者入口：解析未知請求一次，再交給核心流程。
export function recommendCounterparts(input: unknown): CounterpartOutcome {
  return recommendCounterpartRequest(parseCounterpartRequest(input));
}

// 只生成新側：先過對比、專案規則與（同模式）歷史排除，再依相似度排序與逐輪去重。
// 不足額時不降門檻也不換策略，診斷保留失敗色對與合格部分。
export function recommendCounterpartRequest(request: CounterpartRequest): CounterpartOutcome {
  const { kept } = verifyCounterpartSource(request);
  const target = targetRequest(request, kept);
  const collected = collectCandidates(target);
  const source = { mode: kept.mode, colors: colorsOf(kept) };
  const { selected, rejectedBySelection } = selectCounterparts(collected.eligible.map(({ palette }) => ({
    palette, match: counterpartMatch(request.strategy, source, { mode: palette.mode, colors: colorsOf(palette) }),
  })), request.count, request.minDistance);
  const targetDiagnostics = candidateDiagnostics(target, collected, selected.length, rejectedBySelection, 'counterparts');
  if (request.strategy === 'strict' && selected.length < request.count) {
    targetDiagnostics.warnings.push(`Strict keeps accent ${kept.tokens.accent.hex} unchanged; to allow more results choose the brand or similar strategy.`);
  }
  const keptDiagnostics = {
    generated: 1, valid: 1, rejectedContrast: 0, rejectedSimilarity: 0, requested: 1, returned: 1,
    warnings: [`Kept the selected ${kept.mode} palette ${kept.id}; it was revalidated, not regenerated.`],
  };
  const diagnostics = (kept.mode === 'dark'
    ? { dark: keptDiagnostics, light: targetDiagnostics } : { dark: targetDiagnostics, light: keptDiagnostics }) as ThemePair['diagnostics'];
  const anchors = target.anchors ?? [];
  const pairs = selected.map(({ palette }) => updateThemePair({ schemaVersion: 1, strategy: 'paired', anchors, engineVersion, diagnostics },
    kept.mode === 'dark' ? kept : palette, kept.mode === 'dark' ? palette : kept));
  const report: CounterpartReport = {
    schemaVersion: 1, engineVersion, strategy: request.strategy, keep: kept.mode, target: target.mode,
    weights: { ...counterpartWeights[request.strategy] },
    source: { id: kept.id, mode: kept.mode, tokenHash: kept.tokenHash, seed: kept.seed, engineVersion: kept.engineVersion },
    settings: {
      seed: request.seed, candidates: request.candidates, count: request.count, minDistance: request.minDistance,
      ...(request.integration && { profileHash: canonicalHash(request.integration) }),
      excluded: (request.exclude ?? []).filter(({ mode }) => mode === target.mode).length,
    },
    results: pairs.map(({ pairId, dark, light }, index) => ({
      rank: index + 1, pairId, dark: { id: dark.id, tokenHash: dark.tokenHash }, light: { id: light.id, tokenHash: light.tokenHash },
      ...selected[index].match,
    })),
    diagnostics: targetDiagnostics,
  };
  const integration = request.integration && projectReport(request.integration, pairs.flatMap(({ dark, light }) => [dark, light]), {
    [kept.mode]: request.integration.modes[kept.mode] ? { status: 'checked', rejectedConstraint: 0, failures: [] } : { status: 'not-applicable' },
    [target.mode]: collected.project,
  }, collected.adjustments);
  return { pairs, diagnostics, report, ...(integration && { integration }) };
}

// 直接編輯 HEX 可能留下舊識別；查詢時只重算兩側身分，不修改配對或重跑推薦。
export function findCounterpartEvidence(pair: Pick<ThemePair, 'pairId' | 'dark' | 'light'>, report: CounterpartReport): CounterpartResult | undefined {
  for (const mode of ['dark', 'light'] as const) {
    const side = pair[mode];
    const identity = paletteIdentity(mode, colorsOf(side), side.engineVersion);
    if (side.mode !== mode || side.id !== identity.id || side.tokenHash !== identity.tokenHash) return undefined;
  }
  return report.results.find(({ pairId, dark, light }) => pairId === pair.pairId
    && dark.id === pair.dark.id && dark.tokenHash === pair.dark.tokenHash
    && light.id === pair.light.id && light.tokenHash === pair.light.tokenHash);
}
