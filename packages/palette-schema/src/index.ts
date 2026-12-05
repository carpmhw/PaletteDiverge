import { z } from 'zod';

export const modeSchema = z.enum(['dark', 'light']);
export const harmonySchema = z.enum(['any', 'mono', 'analogous', 'complementary', 'split', 'triadic', 'free']);
export const strategySchema = z.enum(['diverse', 'image', 'manual']);
export const distanceRoles = ['background', 'surface', 'accent', 'accentSecondary', 'text'] as const;
export const chartRoles = ['chart1', 'chart2', 'chart3', 'chart4'] as const;
export const previewCanvas = '#000000';
export const tokenRoles = [
  'background', 'surface', 'surfaceRaised', 'surfaceHover', 'text', 'textMuted', 'textDisabled',
  'borderSubtle', 'borderInteractive', 'accent', 'accentHover', 'accentActive', 'onAccent',
  'accentSecondary', 'onAccentSecondary', 'focusRing', 'link', 'success', 'warning', 'danger',
  'info', 'onSuccess', 'onWarning', 'onDanger', 'onInfo', ...chartRoles,
] as const;

export const hexSchema = z.string().regex(/^#(?:[\da-f]{6}|[\da-f]{8})$/i).toLowerCase();
const idSchema = z.string().min(1);
const tokenHashSchema = z.string().regex(/^[\da-f]{64}$/);
const tokenRoleSchema = z.enum(tokenRoles);

export const fingerprintSchema = z.strictObject({
  id: idSchema,
  mode: modeSchema,
  roles: z.record(z.enum(distanceRoles), hexSchema),
});
export const exclusionSchema = z.array(fingerprintSchema);

export const requestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seed: z.string().min(1),
  mode: modeSchema,
  candidates: z.int().min(1).max(4096).default(512),
  count: z.int().min(1).max(32).default(12),
  strategy: strategySchema.default('diverse'),
  harmony: harmonySchema.default('any'),
  gamut: z.literal('srgb').default('srgb'),
  locks: z.partialRecord(tokenRoleSchema, hexSchema).optional(),
  anchors: z.array(hexSchema).optional(),
  exclude: exclusionSchema.optional(),
  minDistance: z.number().min(0).default(0.06),
});

export const contrastResultSchema = z.strictObject({
  foreground: tokenRoleSchema,
  background: tokenRoleSchema,
  state: z.enum(['default', 'hover', 'active', 'selected', 'focus']),
  ratio: z.number().min(1).max(21),
  required: z.union([z.literal(0), z.literal(3), z.literal(4.5)]),
  pass: z.boolean(),
  suggestion: z.string().optional(),
});

export const paletteSchema = z.strictObject({
  id: idSchema,
  schemaVersion: z.literal(1),
  engineVersion: z.string().min(1),
  mode: modeSchema,
  seed: z.string().min(1),
  strategy: strategySchema,
  harmony: harmonySchema,
  tokens: z.record(tokenRoleSchema, z.strictObject({
    hex: hexSchema,
    oklch: z.string().regex(/^oklch\([\d.]+ [\d.]+ [\d.]+(?: \/ [\d.]+)?\)$/),
  })),
  tokenHash: tokenHashSchema,
  contrast: z.array(contrastResultSchema),
  fingerprint: fingerprintSchema,
});

export const resultSchema = z.strictObject({
  palettes: z.array(paletteSchema),
  diagnostics: z.strictObject({
    generated: z.int().nonnegative(),
    valid: z.int().nonnegative(),
    rejectedContrast: z.int().nonnegative(),
    rejectedSimilarity: z.int().nonnegative(),
    requested: z.int().positive(),
    returned: z.int().nonnegative(),
    warnings: z.array(z.string()),
  }),
});

export type Mode = z.infer<typeof modeSchema>;
export type Harmony = z.infer<typeof harmonySchema>;
export type TokenRole = z.infer<typeof tokenRoleSchema>;
export type PaletteFingerprint = z.infer<typeof fingerprintSchema>;
export type ExplorationRequest = z.infer<typeof requestSchema>;
export type ContrastResult = z.infer<typeof contrastResultSchema>;
export type Palette = z.infer<typeof paletteSchema>;
export type ExplorationResult = z.infer<typeof resultSchema>;

export class ContractError extends Error {
  readonly code: 'INVALID_INPUT' | 'MODE_NOT_SUPPORTED';

  // 各入口共用穩定錯誤代碼，避免解析顯示文字來判斷錯誤類型。
  constructor(code: ContractError['code'], message: string) {
    super(message);
    this.code = code;
    this.name = 'ContractError';
  }
}

// 先驗證資料形狀再判斷 v1 能力，保留未來模式而不誤把非法請求當成尚未支援。
export function parseExplorationRequest(input: unknown): ExplorationRequest & { mode: 'dark' } {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  if (parsed.data.mode !== 'dark') {
    throw new ContractError('MODE_NOT_SUPPORTED', 'Light mode is not supported by engine v1.');
  }
  if (parsed.data.strategy === 'image') {
    throw new ContractError('INVALID_INPUT', 'Image extraction is not supported by engine v1.');
  }
  return { ...parsed.data, mode: 'dark' };
}
