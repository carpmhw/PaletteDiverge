import { converter } from 'culori';
import type { Oklab } from 'culori';
import {
  distanceRoles, paletteSchema, parseExplorationRequest,
} from '@palettediverge/palette-schema';
import type {
  ExplorationRequest, ExplorationResult, Palette, PaletteFingerprint, TokenRole,
} from '@palettediverge/palette-schema';
import type { ContrastFailure, RuleFailure } from '@palettediverge/palette-schema/counterpart-diagnostics';
import manifest from '../package.json' with { type: 'json' };
import { validateTokens } from './contrast.ts';
import { candidatesFor, tokenFromHex } from './generation.ts';
import { paletteIdentity } from './reproducibility.ts';
import { adjustChartHues, checkedProjectDiagnostics, projectCheckColors, projectChecks, projectReport } from './project-integration.ts';
import type { ChartHueAdjustment } from './project-integration.ts';
import type { ModeIntegration, ProjectCheck, ProjectDiagnostics, StyleReport, StyleTargets } from '@palettediverge/palette-schema';
import { canonicalHash } from './reproducibility.ts';
import { compareStyleMatches, matchStyle } from './style-profile.ts';
import type { StyleMatch } from './style-profile.ts';

export const engineVersion = manifest.version;
const toLab = converter('oklab');
const weights = [0.30, 0.20, 0.25, 0.15, 0.10];

// 以最終 HEX 計算角色座標，可重用在整輪歷史排除與候選選取。
function vector(fingerprint: PaletteFingerprint): Oklab[] {
  return distanceRoles.map((role) => toLab(fingerprint.roles[role])!);
}

// 使用配色角色權重，不以任意平均候選所有顏色來代表視覺差異。
function vectorDistance(left: Oklab[], right: Oklab[]): number {
  return left.reduce((total, { l, a, b }, index) => {
    const other = right[index];
    return total + weights[index] * Math.hypot(l - other.l, a - other.a, b - other.b);
  }, 0);
}

// 目前的角色距離只在同一模式有意義，不給跨模式結果套用同一門檻。
export function distance(left: PaletteFingerprint, right: PaletteFingerprint): number {
  if (left.mode !== right.mode) throw new RangeError('Palette distance requires matching modes.');
  return vectorDistance(vector(left), vector(right));
}

type PaletteSource = Pick<Palette, 'schemaVersion' | 'mode' | 'seed' | 'strategy' | 'harmony'>;

// 色碼改變後重新產生 fingerprint、ID 與報告，匯入和手動編輯不可沿用舊的合格標記。
export function buildPalette(
  source: PaletteSource,
  tokens: Palette['tokens'],
  contrast = validateTokens(tokens, source.mode),
  version = engineVersion,
): Palette {
  const roles = Object.fromEntries(Object.entries(tokens).map(([role, value]) => [role, value.hex]));
  const { id, tokenHash } = paletteIdentity(source.mode, roles, version);
  return {
    schemaVersion: source.schemaVersion,
    mode: source.mode,
    seed: source.seed,
    strategy: source.strategy,
    harmony: source.harmony,
    id, tokenHash, engineVersion: version, tokens, contrast,
    fingerprint: {
      id, mode: source.mode,
      roles: {
        background: roles.background, surface: roles.surface, accent: roles.accent,
        accentSecondary: roles.accentSecondary, text: roles.text,
      },
    },
  };
}

// 匯入時以最終 HEX 為真值重建衍生欄位，保留來源引擎版本供稽核與重現。
export function importPalette(input: unknown): Palette {
  return restorePalette(paletteSchema.parse(input));
}

// 單主題及配對入口分別驗證結構，這裡只從可信的色碼重建衍生欄位。
export function restorePalette(palette: Palette): Palette {
  const tokens = Object.fromEntries(
    Object.entries(palette.tokens).map(([role, { hex }]) => [role, tokenFromHex(hex)]),
  ) as Record<TokenRole, Palette['tokens'][TokenRole]>;
  return buildPalette(palette, tokens, undefined, palette.engineVersion);
}

// 核心入口驗證未知值一次，再將所有預設與鎖定交給生成流程。
export function explore(input: unknown): ExplorationResult {
  return exploreRequest(parseExplorationRequest(input));
}

// 逐色對（含狀態）累計未通過的候選數，並留下取樣順序中的第一筆實例；一般生成與局部精修共用。
export function recordContrastFailures(failures: Map<string, ContrastFailure>, candidate: number, tokens: Palette['tokens'], failed: Palette['contrast']) {
  for (const { foreground, background, state, ratio, required } of failed) {
    const key = `${foreground} / ${background} / ${state}`;
    const known = failures.get(key);
    if (known) known.count++;
    else {
      failures.set(key, { foreground, background, state, count: 1, example: {
        candidate, foregroundHex: tokens[foreground].hex, backgroundHex: tokens[background].hex, ratio, required: required as 3 | 4.5,
      } });
    }
  }
}

// 同一規則可能有多列失敗；每個候選每條規則只計一次，並以第一列作為實例。
export function recordRuleFailures(failures: Map<string, RuleFailure>, candidate: number, tokens: Palette['tokens'], profile: ModeIntegration, failed: ProjectCheck[]) {
  for (const [id, check] of new Map([...failed].reverse().map((check) => [check.id, check]))) {
    const known = failures.get(id);
    if (known) known.count++;
    else {
      const { foreground, background, ratio, required, reason } = check;
      const { foregroundHex, backgroundHex } = projectCheckColors(check, tokens, profile);
      failures.set(id, { rule: id, count: 1, example: { candidate, foreground, foregroundHex, background, backgroundHex, ratio, required, reason } });
    }
  }
}

// 保留原取樣序號，讓雙主題能配回同一組品牌輸入，而不只靠事後比對色相。
// 有專案設定時才嘗試移開撞色的圖表色；adjustments 只記錄合格候選的調整，供報告追溯。
// rejections 逐色對（含狀態）與規則記下候選數及第一筆實例，並分開重複與歷史排除；只供診斷，不影響淘汰與既有計數。
export function collectCandidates(request: ExplorationRequest) {
  const history = (request.exclude ?? []).filter(({ mode }) => mode === request.mode).map(vector);
  const eligible: { index: number; palette: Palette; samples: Oklab[] }[] = [];
  const ids = new Set<string>();
  const failures = new Map<string, number>();
  const adjustments = new Map<string, ChartHueAdjustment[]>();
  const profile = request.integration?.modes[request.mode];
  let rejectedConstraint = 0;
  let rejectedContrast = 0;
  let duplicate = 0;
  let excluded = 0;
  const contrastFailures = new Map<string, ContrastFailure>();
  const ruleFailures = new Map<string, RuleFailure>();
  let index = -1;
  for (const generated of candidatesFor(request)) {
    index++;
    let tokens = generated;
    let adjusted: ChartHueAdjustment[] = [];
    let contrast: Palette['contrast'] | undefined;
    // 先移開撞色的圖表色並在調整後的值上重算對比；調整後仍有任何失敗就退回原色票，
    // 讓淘汰與診斷維持原本的計數（含原先失敗的 avoidHues 規則）。
    const adjustment = profile && adjustChartHues(generated, profile, request.locks);
    if (adjustment?.adjusted.length) {
      const adjustedContrast = validateTokens(adjustment.tokens, request.mode);
      if (adjustedContrast.every(({ pass }) => pass)
        && projectChecks({ mode: request.mode, tokens: adjustment.tokens }, profile!).checks.every(({ pass }) => pass)) {
        ({ tokens, adjusted } = adjustment);
        contrast = adjustedContrast;
      }
    }
    contrast ??= validateTokens(tokens, request.mode);
    const failed = contrast.filter((pair) => !pair.pass);
    if (failed.length > 0) {
      rejectedContrast++;
      for (const { foreground, background } of failed) {
        const key = `${foreground} / ${background}`;
        failures.set(key, (failures.get(key) ?? 0) + 1);
      }
      recordContrastFailures(contrastFailures, index, tokens, failed);
      continue;
    }
    if (profile) {
      const failedRules = projectChecks({ mode: request.mode, tokens }, profile).checks.filter(({ pass }) => !pass);
      if (failedRules.length) {
        rejectedConstraint++;
        recordRuleFailures(ruleFailures, index, tokens, profile, failedRules);
        continue;
      }
    }
    const palette = buildPalette(request, tokens, contrast);
    const samples = vector(palette.fingerprint);
    if (ids.has(palette.id)) {
      duplicate++;
      continue;
    }
    if (history.some((entry) => vectorDistance(samples, entry) < request.minDistance)) {
      excluded++;
      continue;
    }
    ids.add(palette.id);
    if (adjusted.length) adjustments.set(palette.id, adjusted);
    eligible.push({ index, palette, samples });
  }
  const project: ProjectDiagnostics = profile
    ? checkedProjectDiagnostics(new Map([...ruleFailures].map(([id, { count }]) => [id, count])), rejectedConstraint) : { status: 'not-applicable' };
  return {
    eligible, failures, rejectedContrast, rejectedSimilarity: duplicate + excluded, project, adjustments,
    rejections: { contrast: [...contrastFailures.values()], rules: ruleFailures, duplicate, history: excluded },
  };
}

// max-min 比較最接近的同模式距離；雙主題以兩側中更嚴格的距離篩選。
// 提供 scores（與 eligible 同序）時改為風格偏好：每輪剩下的都已通過距離門檻，
// 從中依可評估項數、偏差與原序挑下一組；未提供時完全沿用 max-min，結果不變。
export function selectCandidates<T extends { vectors: Oklab[][] }>(
  eligible: T[], count: number, minDistance: number, scores?: readonly Pick<StyleMatch, 'evaluated' | 'deviation'>[],
) {
  const selected: T[] = [];
  let rejectedSimilarity = 0;
  let remaining = eligible.map((entry, order) => ({ entry, nearest: Infinity, score: scores?.[order] }));
  while (remaining.length > 0 && selected.length < count) {
    let best = 0;
    for (let index = 1; index < remaining.length; index++) {
      const { score, nearest } = remaining[index];
      if (score ? compareStyleMatches(score, remaining[best].score!) < 0 : nearest > remaining[best].nearest) best = index;
    }
    const [{ entry }] = remaining.splice(best, 1);
    selected.push(entry);
    remaining = remaining.filter((candidate) => {
      for (const [mode, samples] of entry.vectors.entries()) {
        candidate.nearest = Math.min(candidate.nearest, vectorDistance(samples, candidate.entry.vectors[mode]));
      }
      if (candidate.nearest >= minDistance) return true;
      rejectedSimilarity++;
      return false;
    });
  }
  return { selected, rejectedSimilarity };
}

// 同一診斷格式分別描述因模式對比、歷史或組內距離而縮減的候選。
export function candidateDiagnostics(
  request: ExplorationRequest,
  { failures, rejectedContrast, rejectedSimilarity }: ReturnType<typeof collectCandidates>,
  returned: number,
  rejectedBySelection: number,
  unit = 'palettes',
): ExplorationResult['diagnostics'] {
  const warnings: string[] = [];
  if (returned < request.count) {
    const commonFailures = [...failures].sort((left, right) => right[1] - left[1])
      .slice(0, 4).map(([key, count]) => `${key} (${count})`).join(', ');
    const lockHint = request.locks ? ' Review locked colors shown in failing pairs.' : '';
    warnings.push(
      `Returned ${returned}/${request.count} ${unit} within the candidate budget.`
      + (commonFailures ? ` Frequent contrast failures: ${commonFailures}.${lockHint}` : ''),
    );
  }
  return {
    generated: request.candidates,
    valid: request.candidates - rejectedContrast,
    rejectedContrast,
    rejectedSimilarity: rejectedSimilarity + rejectedBySelection,
    requested: request.count,
    returned,
    warnings,
  };
}

// 報告列出所選色票的實測與偏差，順序與輸出一致；profileHash 讓重播時能確認用的是同一份設定。
export function styleReport(profile: NonNullable<ExplorationRequest['styleProfile']>, entries: readonly { palette: Palette; match: StyleMatch }[]): StyleReport {
  return {
    schemaVersion: 1, profileHash: canonicalHash(profile),
    palettes: entries.map(({ palette: { id, mode, tokenHash }, match }) => ({ id, mode, tokenHash, ...match })),
  };
}

// 每組合格候選對單側目標的比較結果；只在啟用風格設定時計算。
export function styleMatches(targets: StyleTargets | undefined, palettes: readonly Palette[]) {
  return targets && palettes.map((palette) => matchStyle(targets, palette));
}

// 單主題維持原始選取順序，並沿用雙主題使用的對比、排除與多樣性規則。
// 風格設定只影響從合格候選中挑選的順序，不改變取樣、對比、專案規則或歷史排除。
export function exploreRequest(request: ExplorationRequest): ExplorationResult {
  const candidates = collectCandidates(request);
  const eligible = candidates.eligible.map(({ palette, samples }) => ({ palette, vectors: [samples] }));
  const matches = styleMatches(request.styleProfile?.modes[request.mode], candidates.eligible.map(({ palette }) => palette));
  const selection = selectCandidates(eligible.map((entry, order) => ({ ...entry, order })), request.count, request.minDistance, matches);
  const palettes = selection.selected.map(({ palette }) => palette);
  return {
    palettes,
    diagnostics: candidateDiagnostics(request, candidates, selection.selected.length, selection.rejectedSimilarity),
    ...(request.integration && { integration: projectReport(request.integration, palettes, { [request.mode]: candidates.project }, candidates.adjustments) }),
    ...(request.styleProfile && { style: styleReport(request.styleProfile, selection.selected.map(({ palette, order }) => ({ palette, match: matches![order] }))) }),
  };
}
