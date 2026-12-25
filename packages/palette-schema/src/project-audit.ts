import { z } from 'zod';
import { ContractError, hexSchema, modeSchema, projectSurfaces, tokenRoles } from './index.ts';
import { projectCssScopes, projectCssSkipReasons } from './project-css.ts';

// 專案配色健檢 v1：審閱清單記下使用者確認過的模式、角色與底層，報告記下依此算出的證據。
// 兩者只以 sha256 指向來源，不含 CSS 原文；清單與報告各自版本化，不影響 CSS 映射與 DESIGN.md 匯入。
const hashSchema = z.string().regex(/^[\da-f]{64}$/);
const roleSchema = z.enum(tokenRoles);
const surfaceSchema = z.enum(projectSurfaces);
const count = z.int().nonnegative();
const reference = {
  line: z.int().positive(), column: z.int().positive(), scope: z.enum(projectCssScopes), name: z.string().regex(/^--/),
};
// 畫布在所有表面之下，必須不透明才能算出實際顏色；不提供時不假設為黑或白。
const canvasSchema = z.partialRecord(modeSchema, hexSchema.refine((hex) => hex.length === 7, { message: 'The canvas must be an opaque #RRGGBB color.' }));

export const auditReviewSchema = z.strictObject({
  schemaVersion: z.literal(1),
  source: z.strictObject({ sha256: hashSchema, origin: z.string().min(1).max(200).optional(), license: z.string().min(1).max(200).optional() }),
  canvas: canvasSchema.optional(),
  // over 是緊鄰這個顏色下方的表面，只在顏色半透明時影響結果；未指定時填色與表面沿用固定預覽的疊層。
  entries: z.array(z.strictObject({
    ...reference, mode: z.enum(['dark', 'light', 'both', 'ignore']), role: roleSchema.optional(), over: surfaceSchema.optional(),
  })).min(1),
}).superRefine(({ entries }, ctx) => {
  const seen = new Set<string>();
  for (const [index, { line, column, scope }] of entries.entries()) {
    const key = `${line}:${column}:${scope}`;
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['entries', index], message: 'The same declaration is listed more than once.' });
    seen.add(key);
  }
});
export type AuditReview = z.infer<typeof auditReviewSchema>;

const referenceSchema = z.strictObject(reference);
const colorSchema = z.strictObject({ ...reference, hex: hexSchema });
const layerSchema = z.enum([...tokenRoles, 'canvas']);
const pair = {
  foreground: roleSchema, background: roleSchema, state: z.enum(['default', 'hover', 'active', 'selected', 'focus']),
};
const usageSchema = z.enum(['text', 'fill', 'border']);
const requiredSchema = z.union([z.literal(3), z.literal(4.5)]);
const sideSchema = z.strictObject({
  colors: z.array(colorSchema.extend({ reference: z.string().optional(), role: roleSchema.optional(), over: surfaceSchema.optional() })),
  unmapped: z.array(referenceSchema),
  // shared 表示各成員沿 var() 都指向同一筆宣告，並非分開寫下的重複色值。
  duplicates: z.array(z.strictObject({ hex: hexSchema, shared: z.boolean(), members: z.array(referenceSchema).min(2) })),
  similar: z.array(z.strictObject({ left: colorSchema, right: colorSchema, over: z.enum([...projectSurfaces, 'canvas']).optional(), distance: z.number().min(0) })),
  similarOmitted: count,
  withoutBackdrop: z.array(referenceSchema),
  checks: z.array(z.strictObject({
    ...pair, usage: usageSchema, foregroundHex: hexSchema, backgroundHex: hexSchema,
    // 由上到下列出底色實際看得到的圖層。
    layers: z.array(layerSchema).min(1),
    ratio: z.number().min(1).max(21), required: requiredSchema, pass: z.boolean(),
    enhanced: z.strictObject({ normal: z.boolean(), large: z.boolean() }).optional(),
  })),
  unverified: z.array(z.strictObject({ ...pair, usage: usageSchema, required: requiredSchema, missing: z.array(layerSchema).min(1) })),
  suggestions: z.array(z.strictObject({ ...pair, action: z.literal('increase-lightness-separation') })),
});
export const auditReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  engineVersion: z.string().min(1),
  source: z.strictObject({ sha256: hashSchema, origin: z.string().nullable(), license: z.string().nullable() }),
  canvas: canvasSchema,
  sides: z.partialRecord(modeSchema, sideSchema),
  missingCounterparts: z.array(z.strictObject({ ...reference, mode: modeSchema, missing: modeSchema, role: roleSchema.optional() })),
  unreviewed: z.array(referenceSchema),
  ignored: z.array(referenceSchema),
  skipped: z.array(z.strictObject({
    line: reference.line, column: reference.column, reason: z.enum(projectCssSkipReasons), name: z.string().optional(), scope: reference.scope.optional(),
  })),
  summary: z.strictObject({
    // 沒有「合格」：未失敗只代表已核對的色對沒有已知問題。
    outcome: z.enum(['failed', 'no-known-failures', 'nothing-checked']),
    checked: count, failed: count, unverified: count, unmapped: count, unreviewed: count, missingCounterparts: count, skipped: count, complete: z.boolean(),
  }),
});
export type AuditReport = z.infer<typeof auditReportSchema>;
export type AuditSide = z.infer<typeof sideSchema>;

// 審閱清單由使用者或 Agent 編輯，欄位錯誤以路徑指明；模式仍待確認（null）時也在這裡擋下。
export function parseAuditReview(input: unknown): AuditReview {
  const parsed = auditReviewSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}
