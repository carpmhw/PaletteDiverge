import { z } from 'zod';
import { contrastFailureSchema, ruleFailureSchema } from './counterpart-diagnostics.ts';
import { chartRoles, ContractError, integrationProfileSchema, modeSchema, paletteSchema, themePairSchema, tokenRoles } from './index.ts';
import type { Mode, Palette, ThemePair, TokenRole } from './index.ts';

// 局部精修 v1：以既有色票為底，只改動選取且未鎖定的角色。請求與報告不進色票、配對雜湊或歷史。
// 群組只是選取的捷徑，請求一律寫出實際角色；accents 供使用者在受主色牽制時明確擴大範圍。
export const refinementGroups = {
  surfaces: ['background', 'surface', 'surfaceRaised', 'surfaceHover'],
  text: ['text', 'textMuted', 'textDisabled', 'borderSubtle', 'borderInteractive', 'focusRing', 'link'],
  charts: chartRoles,
  status: ['success', 'warning', 'danger', 'info', 'onSuccess', 'onWarning', 'onDanger', 'onInfo'],
  accents: ['accent', 'accentHover', 'accentActive', 'onAccent', 'accentSecondary', 'onAccentSecondary'],
} as const satisfies Record<string, readonly TokenRole[]>;
export type RefinementGroup = keyof typeof refinementGroups;

// 以 4.5 門檻驗證的前景；文字修正只能調整這些角色，不得改動底色補救。
export const refinementTextRoles = [
  'text', 'textMuted', 'link', 'onAccent', 'onAccentSecondary', 'onSuccess', 'onWarning', 'onDanger', 'onInfo',
] as const satisfies readonly TokenRole[];

const hashSchema = z.string().regex(/^[\da-f]{64}$/);
const idSchema = z.string().min(1);
const count = z.int().nonnegative();
const roleSchema = z.enum(tokenRoles);

export const refinementActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('regenerate') }),
  // 增量以 OKLCH 計；temperature 為朝暖色（正）或冷色（負）移動的色相角度。
  z.strictObject({
    kind: z.literal('adjust'),
    lightness: z.number().min(-0.5).max(0.5).default(0),
    chroma: z.number().min(-0.2).max(0.2).default(0),
    temperature: z.number().min(-90).max(90).default(0),
  }).refine(({ lightness, chroma, temperature }) => lightness !== 0 || chroma !== 0 || temperature !== 0, { message: 'Provide at least one adjustment.' }),
  z.strictObject({ kind: z.literal('repair-text') }),
]);
export type RefinementAction = z.output<typeof refinementActionSchema>;

const requestFields = z.strictObject({
  schemaVersion: z.literal(1),
  // 交換檔原樣進來，引擎再依最終 HEX 重建；這裡只確認形狀。
  source: z.union([themePairSchema, paletteSchema]),
  target: modeSchema.optional(),
  roles: z.array(roleSchema).min(1),
  locks: z.array(roleSchema).default([]),
  action: refinementActionSchema,
  seed: z.string().min(1).optional(),
  candidates: z.int().min(1).max(4096).default(512),
  count: z.int().min(1).max(32).default(6),
  // 草稿之間及與來源的最小差異：任一可動角色的 OKLab 距離須達此值。
  minDistance: z.number().min(0).default(0.04),
  integration: integrationProfileSchema.optional(),
});

// 解析後目標側、seed 與角色順序都明確固定，相同選取不因點選順序而得到不同結果。
export const refinementRequestSchema = requestFields.superRefine((request, ctx) => {
  if ('pairId' in request.source) {
    if (!request.target) ctx.addIssue({ code: 'custom', path: ['target'], message: 'Choose the target side (dark or light) of a theme pair.' });
  } else if (request.target && request.target !== request.source.mode) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: `target ${request.target} does not match the palette mode ${request.source.mode}.` });
  }
  if (request.roles.every((role) => request.locks.includes(role))) {
    ctx.addIssue({ code: 'custom', path: ['locks'], message: 'Every selected role is locked; unlock a role or select more.' });
  }
  if (request.action.kind === 'repair-text') {
    const other = request.roles.filter((role) => !(refinementTextRoles as readonly TokenRole[]).includes(role));
    if (other.length) ctx.addIssue({ code: 'custom', path: ['roles'], message: `Text repair cannot change ${other.join(', ')}.` });
  }
}).transform((request) => {
  const target: Mode = request.target ?? (request.source as Palette).mode;
  const side = 'pairId' in request.source ? (request.source as ThemePair)[target] : request.source as Palette;
  const roles = tokenRoles.filter((role) => request.roles.includes(role));
  return { ...request, target, roles, locks: roles.filter((role) => request.locks.includes(role)), seed: request.seed ?? side.seed };
});
export type RefinementRequest = z.output<typeof refinementRequestSchema>;

// 精修前就存在、且這次未涉及的失敗；草稿不因此被淘汰，但必須列出，不能寫成全部通過。
const unresolvedSchema = z.strictObject({
  mode: modeSchema, rule: idSchema, foreground: idSchema, background: idSchema.optional(),
  state: z.enum(['default', 'hover', 'active', 'selected', 'focus']).optional(),
  ratio: z.number().min(1).max(21).optional(), required: z.union([z.literal(3), z.literal(4.5)]).optional(), reason: z.string().optional(),
});
export type UnresolvedCheck = z.infer<typeof unresolvedSchema>;

export const refinementReportSchema = z.strictObject({
  schemaVersion: z.literal(1), engineVersion: idSchema,
  // hash 涵蓋來源實際色值與全部設定；不同就不得確認舊草稿。
  input: z.strictObject({
    hash: hashSchema, sourceId: idSchema, target: modeSchema, roles: z.array(roleSchema), locks: z.array(roleSchema), action: refinementActionSchema,
    settings: z.strictObject({ seed: idSchema, candidates: z.int().positive(), count: z.int().positive(), minDistance: z.number().min(0), profileHash: hashSchema.optional() }),
  }),
  // ready 有草稿；unchanged 合格但與來源相同或差異太小；blocked 沒有合格結果；limit 試算預算用盡，不代表無解。
  outcome: z.enum(['ready', 'unchanged', 'blocked', 'limit']),
  search: z.strictObject({ trials: count, eligible: count, similar: count, returned: count }),
  // 各項為未通過的候選數，同一候選可列入多項，不可相加。
  blocked: z.strictObject({ contrast: z.array(contrastFailureSchema), rules: z.array(ruleFailureSchema) }),
  unresolved: z.array(unresolvedSchema),
  // 微調時因近中性而未套用色相或彩度增量的角色。
  neutral: z.array(roleSchema),
  drafts: z.array(z.strictObject({
    rank: z.int().positive(), id: idSchema, tokenHash: hashSchema, pairId: idSchema.optional(), changed: z.array(roleSchema).min(1),
  })),
}).superRefine((report, ctx) => {
  if ((report.outcome === 'ready') !== report.drafts.length > 0 || report.drafts.length !== report.search.returned) {
    ctx.addIssue({ code: 'custom', path: ['outcome'], message: 'outcome is ready only when drafts were returned.' });
  }
});
export type RefinementReport = z.infer<typeof refinementReportSchema>;

// Worker 與後續入口共用的唯一解析入口；欄位錯誤以 zod 路徑指明。
export function parseRefinementRequest(input: unknown): RefinementRequest {
  const parsed = refinementRequestSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}
