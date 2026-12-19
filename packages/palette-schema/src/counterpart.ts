import { z } from 'zod';
import {
  ContractError, exclusionSchema, integrationProfileSchema, modeSchema, paletteSchema, themePairSchema,
} from './index.ts';
import type { Mode, Palette, ThemePair } from './index.ts';

// 推薦另一模式（counterpart）v1：固定使用者選定的一側，只為相反模式取樣、評分與去重。
// 請求與報告各自版本化；報告不進色票、配對雜湊或歷史，憑 pairId、雙側 ID 與 token hash 對回配對。
export const counterpartStrategies = ['brand', 'strict', 'similar'] as const;
export const counterpartStrategySchema = z.enum(counterpartStrategies);
export type CounterpartStrategy = z.infer<typeof counterpartStrategySchema>;
export const counterpartFeatures = [
  'accentHue', 'backgroundTemperature', 'surfaceLayering', 'accentRelation', 'textContrast', 'borderStrength',
] as const;
export const counterpartFeatureSchema = z.enum(counterpartFeatures);
export type CounterpartFeature = z.infer<typeof counterpartFeatureSchema>;

const tokenHashSchema = z.string().regex(/^[\da-f]{64}$/);
const idSchema = z.string().min(1);

const requestFields = z.strictObject({
  schemaVersion: z.literal(1),
  // 交換檔原樣進來，引擎再依最終 HEX 重建；這裡只確認形狀，不採信其中的通過旗標。
  source: z.union([themePairSchema, paletteSchema]),
  keep: modeSchema.optional(),
  strategy: counterpartStrategySchema.default('brand'),
  seed: z.string().min(1).optional(),
  candidates: z.int().min(1).max(4096).default(512),
  count: z.int().min(1).max(32).default(6),
  minDistance: z.number().min(0).default(0.06),
  integration: integrationProfileSchema.optional(),
  exclude: exclusionSchema.optional(),
});

// 解析後保留側與 seed 一律明確寫出：manifest 存的就是可直接重播的完整設定。
// 配對沒指明保留側、或單色票的保留側與其模式不符都屬輸入錯誤，不自行猜測。
export const counterpartRequestSchema = requestFields.superRefine((request, ctx) => {
  if ('pairId' in request.source) {
    if (!request.keep) ctx.addIssue({ code: 'custom', path: ['keep'], message: 'Choose the side to keep (dark or light) for a theme pair.' });
  } else if (request.keep && request.keep !== request.source.mode) {
    ctx.addIssue({ code: 'custom', path: ['keep'], message: `keep ${request.keep} does not match the palette mode ${request.source.mode}.` });
  }
}).transform((request) => {
  const keep: Mode = request.keep ?? (request.source as Palette).mode;
  const kept = 'pairId' in request.source ? (request.source as ThemePair)[keep] : request.source as Palette;
  return { ...request, keep, seed: request.seed ?? kept.seed };
});
export type CounterpartRequest = z.output<typeof counterpartRequestSchema>;

const diagnosticsSchema = themePairSchema.shape.diagnostics.shape.dark;
const sideSchema = z.strictObject({ id: idSchema, tokenHash: tokenHashSchema });
// unit 說明比較依據：色相以度、近中性改比彩度（角度不適用）、層次比明度差、文字與邊框比對比值。
const featureSchema = z.strictObject({
  source: z.number(), target: z.number(), deviation: z.number().min(0).max(1), weight: z.number().positive(),
  unit: z.enum(['degrees', 'chroma', 'lightness', 'ratio']),
});
const resultSchema = z.strictObject({
  rank: z.int().positive(),
  pairId: idSchema, dark: sideSchema, light: sideSchema,
  // 未取整的相似度分數（0–100）；沒有任何可比項時為 null，排在有分數者之後，不顯示為滿分。
  score: z.number().min(0).max(100).nullable(),
  evaluated: z.int().nonnegative(),
  features: z.partialRecord(counterpartFeatureSchema, featureSchema),
  skipped: z.partialRecord(counterpartFeatureSchema, z.enum(['neutral', 'missing'])),
}).superRefine((result, ctx) => {
  if ((result.score === null) !== (result.evaluated === 0) || Object.keys(result.features).length !== result.evaluated) {
    ctx.addIssue({ code: 'custom', path: ['evaluated'], message: 'evaluated must count the scored features; only an unscored result has a null score.' });
  }
});
export const counterpartReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  engineVersion: z.string().min(1),
  strategy: counterpartStrategySchema,
  keep: modeSchema,
  target: modeSchema,
  weights: z.partialRecord(counterpartFeatureSchema, z.number().positive()),
  source: z.strictObject({ id: idSchema, mode: modeSchema, tokenHash: tokenHashSchema, seed: z.string().min(1), engineVersion: z.string().min(1) }),
  settings: z.strictObject({
    seed: z.string().min(1), candidates: z.int().positive(), count: z.int().positive(), minDistance: z.number().min(0),
    profileHash: tokenHashSchema.optional(), excluded: z.int().nonnegative(),
  }),
  results: z.array(resultSchema),
  // 只描述新生成的一側；固定側的來源驗證記在配對自己的診斷。
  diagnostics: diagnosticsSchema,
}).superRefine((report, ctx) => {
  if (report.keep === report.target) ctx.addIssue({ code: 'custom', path: ['target'], message: 'target must be the opposite of keep.' });
  if (report.source.mode !== report.keep) ctx.addIssue({ code: 'custom', path: ['source', 'mode'], message: 'source mode must equal keep.' });
});
export type CounterpartReport = z.infer<typeof counterpartReportSchema>;
export type CounterpartResult = CounterpartReport['results'][number];

// CLI、Skill 與後續 Worker 共用的唯一解析入口；欄位錯誤以 zod 路徑指明，呼叫端回傳輸入錯誤。
export function parseCounterpartRequest(input: unknown): CounterpartRequest {
  const parsed = counterpartRequestSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

// 讀取保存的推薦報告；結構不符時視為輸入錯誤，呼叫端不得引用其中的分數。
export function parseCounterpartReport(input: unknown): CounterpartReport {
  const parsed = counterpartReportSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}
