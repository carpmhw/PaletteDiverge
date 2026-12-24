import { z } from 'zod';
import { ContractError, harmonySchema, hexSchema, modeSchema, tokenRoles } from './index.ts';
import { counterpartStrategySchema } from './counterpart.ts';

// 推薦診斷 v1：獨立於推薦報告 v1，說明「為什麼不足」；不進色票、配對雜湊或歷史，也不影響排名。
const hashSchema = z.string().regex(/^[\da-f]{64}$/);
const idSchema = z.string().min(1);
const count = z.int().nonnegative();
const ratio = z.number().min(1).max(21);
const stateSchema = z.enum(['default', 'hover', 'active', 'selected', 'focus']);

// 產生診斷或替代建議時的完整輸入識別；hash 不同代表來源、限制或 seed 已變，舊建議不得再引用。
export const counterpartInputSchema = z.strictObject({
  hash: hashSchema,
  strategy: counterpartStrategySchema,
  keep: modeSchema,
  target: modeSchema,
  source: z.strictObject({
    id: idSchema, tokenHash: hashSchema, seed: z.string().min(1), harmony: harmonySchema, engineVersion: z.string().min(1), accent: hexSchema,
  }),
  settings: z.strictObject({
    seed: z.string().min(1), candidates: z.int().positive(), count: z.int().positive(), minDistance: z.number().min(0),
    profileHash: hashSchema.optional(),
    // 只計適用於新側模式的排除資料；有資料時另附雜湊供核對。
    excluded: count, excludeHash: hashSchema.optional(),
  }),
});
export type CounterpartInput = z.infer<typeof counterpartInputSchema>;

// 預檢只列取樣前就知道顏色的檢查。conflict 表示固定條件互斥；pending 表示另一側是尚未取樣的表面，不推測結果。
const preflightCheckSchema = z.strictObject({
  // 必要色對為 contrast，專案規則沿用專案報告的規則 ID。
  rule: idSchema,
  foreground: idSchema, foregroundHex: hexSchema,
  background: idSchema.optional(), backgroundHex: hexSchema.optional(),
  state: stateSchema.optional(),
  basis: z.enum(['fixed-value', 'luminance-bound', 'avoided-hue']),
  status: z.enum(['met', 'conflict', 'pending']),
  ratio: ratio.optional(), required: z.union([z.literal(3), z.literal(4.5)]).optional(),
  reason: z.string().optional(),
});
export const strictPreflightSchema = z.strictObject({
  accent: hexSchema, target: modeSchema,
  outcome: z.enum(['infeasible', 'unknown']),
  checks: z.array(preflightCheckSchema),
}).superRefine((preflight, ctx) => {
  if ((preflight.outcome === 'infeasible') !== preflight.checks.some(({ status }) => status === 'conflict')) {
    ctx.addIssue({ code: 'custom', path: ['outcome'], message: 'outcome is infeasible only when a check conflicts.' });
  }
});
export type StrictPreflight = z.infer<typeof strictPreflightSchema>;

// count 是未通過該色對或規則的候選數；同一候選可同時列入多項，因此各項不可相加。example 為取樣順序中的第一筆。
export const contrastFailureSchema = z.strictObject({
  foreground: z.enum(tokenRoles), background: z.enum(tokenRoles), state: stateSchema, count: z.int().positive(),
  example: z.strictObject({ candidate: count, foregroundHex: hexSchema, backgroundHex: hexSchema, ratio, required: z.union([z.literal(3), z.literal(4.5)]) }),
});
export type ContrastFailure = z.infer<typeof contrastFailureSchema>;
export const ruleFailureSchema = z.strictObject({
  rule: idSchema, count: z.int().positive(),
  example: z.strictObject({
    candidate: count, foreground: idSchema, foregroundHex: hexSchema.optional(), background: idSchema.optional(), backgroundHex: hexSchema.optional(),
    ratio: ratio.optional(), required: z.union([z.literal(3), z.literal(4.5)]).optional(), reason: z.string().optional(),
  }),
});
export type RuleFailure = z.infer<typeof ruleFailureSchema>;
const samplingSchema = z.strictObject({
  budget: z.int().positive(),
  contrast: z.strictObject({ rejected: count, failures: z.array(contrastFailureSchema) }),
  project: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('checked'), rejected: count, failures: z.array(ruleFailureSchema) }),
    z.strictObject({ status: z.literal('not-applicable') }),
  ]),
  // duplicate 為相同色票、history 為接近排除資料、selection 為與已選結果太近。
  similarity: z.strictObject({ duplicate: count, history: count, selection: count }),
  eligible: count, returned: count, unselected: count,
}).superRefine(({ budget, contrast, project, similarity, eligible, returned, unselected }, ctx) => {
  const rejectedByRules = project.status === 'checked' ? project.rejected : 0;
  if (budget !== contrast.rejected + rejectedByRules + similarity.duplicate + similarity.history + eligible) {
    ctx.addIssue({ code: 'custom', path: ['budget'], message: 'budget must equal rejected plus eligible candidates.' });
  }
  if (eligible !== returned + similarity.selection + unselected) {
    ctx.addIssue({ code: 'custom', path: ['eligible'], message: 'eligible must equal returned, too similar and unselected candidates.' });
  }
  if (contrast.failures.some((failure) => failure.count > contrast.rejected)
    || (project.status === 'checked' && project.failures.some((failure) => failure.count > project.rejected))) {
    ctx.addIssue({ code: 'custom', path: ['contrast'], message: 'A failure count cannot exceed the rejected candidates.' });
  }
});

export const counterpartDiagnosticsSchema = z.strictObject({
  schemaVersion: z.literal(1), engineVersion: z.string().min(1),
  input: counterpartInputSchema,
  // 只有嚴格策略有預檢。
  preflight: strictPreflightSchema.optional(),
  sampling: samplingSchema,
  // colorDifference 為新主色與原主色的 OKLab 色差；嚴格結果固定為 0。
  results: z.array(z.strictObject({ pairId: idSchema, accent: hexSchema, colorDifference: z.number().min(0) })),
});
export type CounterpartDiagnostics = z.infer<typeof counterpartDiagnosticsSchema>;

// 主色替代建議 v1：固定色相、只調明度的有界搜尋。與嚴格結果分開保存，strategy 固定標為 accent-lightness，不得當成 strict。
const suggestionSideSchema = z.strictObject({ id: idSchema, tokenHash: hashSchema });
export const accentSuggestionReportSchema = z.strictObject({
  schemaVersion: z.literal(1), engineVersion: z.string().min(1),
  input: counterpartInputSchema,
  strategy: z.literal('accent-lightness'),
  original: hexSchema,
  search: z.strictObject({
    // 明度步距、總試算上限與每個主色的取樣數；每次預檢一個主色或評估一個候選各算一次。
    step: z.number().positive(), limit: z.int().positive(), candidatesPerAccent: z.int().positive(), trials: count,
    accents: count, infeasible: count, sampled: count,
    // filled 已達要求組數；range 已試完整個明度範圍；limit 因試算上限提前停止。
    stopped: z.enum(['filled', 'range', 'limit']),
  }),
  suggestions: z.array(z.strictObject({
    rank: z.int().positive(), pairId: idSchema, dark: suggestionSideSchema, light: suggestionSideSchema,
    accent: hexSchema, colorDifference: z.number().positive(), lightnessChange: z.number(), candidate: count,
    // 新主色參與的必要色對與專案規則實測；配對內另有完整對比。
    checks: z.array(z.strictObject({
      rule: idSchema, foreground: idSchema, background: idSchema, state: stateSchema.optional(), ratio, required: z.union([z.literal(3), z.literal(4.5)]),
    })),
  })),
}).superRefine(({ search }, ctx) => {
  if (search.trials > search.limit) ctx.addIssue({ code: 'custom', path: ['search', 'trials'], message: 'trials cannot exceed limit.' });
});
export type AccentSuggestionReport = z.infer<typeof accentSuggestionReportSchema>;

// 讀取保存的替代建議；要引用時仍須另外核對輸入識別。
export function parseAccentSuggestions(input: unknown): AccentSuggestionReport {
  const parsed = accentSuggestionReportSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

// 讀取保存的診斷；結構或計數矛盾時視為輸入錯誤，不顯示其中的結論。
export function parseCounterpartDiagnostics(input: unknown): CounterpartDiagnostics {
  const parsed = counterpartDiagnosticsSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}
