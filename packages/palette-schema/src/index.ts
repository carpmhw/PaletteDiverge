import { z } from 'zod';

export const modeSchema = z.enum(['dark', 'light']);
export const harmonySchema = z.enum(['any', 'mono', 'analogous', 'complementary', 'split', 'triadic', 'free']);
export const strategySchema = z.enum(['diverse', 'image', 'manual']);
export const distanceRoles = ['background', 'surface', 'accent', 'accentSecondary', 'text'] as const;
export const chartRoles = ['chart1', 'chart2', 'chart3', 'chart4'] as const;
export const previewCanvas = '#000000';
export const lightPreviewCanvas = '#ffffff';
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
export const projectSurfaces = ['background', 'surface', 'surfaceRaised', 'surfaceHover'] as const;
const projectSurfaceSchema = z.enum(projectSurfaces);
const fillRoleSchema = z.enum(['accent', 'accentSecondary', 'success', 'warning', 'danger', 'info']);
const roleGroups = {
  '@accents': ['accent', 'accentHover', 'accentActive', 'accentSecondary', 'link', 'focusRing'],
  '@charts': chartRoles,
} as const;
// 群組在解析時就展開，引擎與 profileHash 只看得到實際角色。
// 僅在用到群組（長度因展開而改變）時去重，避免改變既有設定檔（即使含重複角色）的 profileHash。
const projectRoleList = z.array(z.enum([...tokenRoles, '@accents', '@charts'])).min(1).transform((entries) => {
  const roles = entries.flatMap((entry) => entry === '@accents' || entry === '@charts' ? roleGroups[entry] : [entry]);
  return roles.length === entries.length ? roles : [...new Set(roles)];
});
const hue = z.number().min(0).lt(360);
const chroma = z.number().min(0).max(1);
const avoidHueSchema = z.strictObject({
  id: idSchema, roles: projectRoleList, from: hue, to: hue, over: projectSurfaceSchema.optional(),
}).refine(({ from, to }) => from !== to, { message: 'Hue endpoints must differ.' });
const fixedColorSchema = z.strictObject({
  id: idSchema,
  hex: hexSchema.refine((hex) => hex.length === 7, { message: 'Fixed colors must use opaque HEX.' }),
  on: z.array(projectSurfaceSchema).min(1),
  minContrast: z.union([z.literal(3), z.literal(4.5)]),
  awayFrom: projectRoleList.optional(),
  minHueDistance: z.number().min(0).max(180).optional(),
  // 只描述規則；對比是否達標由引擎判定，本套件不含色彩運算。
  textOn: z.strictObject({
    color: z.union([tokenRoleSchema, hexSchema.refine((hex) => hex.length === 7, { message: 'Text colors must use opaque HEX.' })]),
    minContrast: z.union([z.literal(3), z.literal(4.5)]),
  }).optional(),
}).refine(({ awayFrom, minHueDistance }) => Boolean(awayFrom) === (minHueDistance !== undefined),
  { message: 'awayFrom and minHueDistance must be provided together.' });
const modeIntegrationSchema = z.strictObject({
  textUsage: z.partialRecord(fillRoleSchema, z.array(projectSurfaceSchema).min(1)).optional(),
  avoidHues: z.array(avoidHueSchema).min(1).optional(),
  maxChroma: z.partialRecord(tokenRoleSchema, z.union([chroma, z.strictObject({ limit: chroma, over: projectSurfaceSchema })])).optional(),
  fixedColors: z.array(fixedColorSchema).min(1).optional(),
  roleSet: z.literal('admin').optional(),
  // 不設預設值，避免既有設定檔的 profileHash 改變。
  accentUsage: z.enum(['strict', 'split']).optional(),
  // 填色上的替代文字色；不合格時由引擎退回色票的 on* 色，不改色票本身。
  onText: z.union([z.literal('tinted'), hexSchema.refine((hex) => hex.length === 7, { message: 'Text colors must use opaque HEX.' })]).optional(),
// 跨欄位限制：避免設定看似生效卻沒有任何檢查。accentUsage 只調整 textUsage.accent 的判定方式，本身不算規則。
}).superRefine((profile, ctx) => {
  if (!Object.entries(profile).some(([key, value]) => key !== 'accentUsage' && Object.keys(value).length > 0)) {
    ctx.addIssue({ code: 'custom', message: 'Provide at least one project rule.' });
  }
  if (profile.accentUsage === 'split' && !profile.textUsage?.accent) {
    ctx.addIssue({ code: 'custom', path: ['accentUsage'], message: 'accentUsage split requires textUsage.accent.' });
  }
  for (const key of ['avoidHues', 'fixedColors'] as const) {
    const rules = profile[key] ?? [];
    if (new Set(rules.map(({ id }) => id)).size !== rules.length) {
      ctx.addIssue({ code: 'custom', path: [key], message: 'Rule IDs must be unique within this mode.' });
    }
  }
});
export const integrationProfileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  modes: z.partialRecord(modeSchema, modeIntegrationSchema).refine(
    (modes) => Object.keys(modes).length > 0, { message: 'Provide a project profile for at least one mode.' },
  ),
});
export type IntegrationProfile = z.infer<typeof integrationProfileSchema>;
export type ModeIntegration = z.infer<typeof modeIntegrationSchema>;
export type ProjectSurface = z.infer<typeof projectSurfaceSchema>;

export const adminRoles = [
  'navBackground', 'navText', 'navTextMuted', 'navActive', 'navHover', 'surfaceSunken', 'accentSubtle',
  'successSubtle', 'successText', 'successBorder', 'warningSubtle', 'warningText', 'warningBorder',
  'dangerSubtle', 'dangerText', 'dangerBorder', 'infoSubtle', 'infoText', 'infoBorder',
] as const;
export const adminRoleSchema = z.enum(adminRoles);
export type AdminRole = z.infer<typeof adminRoleSchema>;
export const inkRoles = [
  'inkOnAccent', 'inkOnAccentSecondary', 'inkOnSuccess', 'inkOnWarning', 'inkOnDanger', 'inkOnInfo',
] as const;
export const derivedRoles = [...adminRoles, 'accentText', ...inkRoles] as const;
export const derivedRoleSchema = z.enum(derivedRoles);
export type DerivedRole = z.infer<typeof derivedRoleSchema>;
// CSS 映射與框架映射共用同一組來源規則：每個變數恰好取自一個角色或一個不透明固定色。
export const colorSourceShape = {
  role: z.union([tokenRoleSchema, derivedRoleSchema]).optional(),
  hex: hexSchema.refine((hex) => hex.length === 7, { message: 'Fixed colors must use opaque HEX.' }).optional(),
};
// 兩種映射的 refine 共用；role 與 hex 都缺或都有時皆不成立。
export function hasOneColorSource({ role, hex }: { role?: string; hex?: string }): boolean {
  return Boolean(role) !== Boolean(hex);
}
const cssVariableSchema = z.strictObject({
  name: z.string().regex(/^--[A-Za-z0-9_-]+$/),
  ...colorSourceShape,
}).refine(hasOneColorSource, { message: 'Provide exactly one source: role or hex.' });
const modeMappingSchema = z.strictObject({
  variables: z.array(cssVariableSchema).min(1).refine(
    (variables) => new Set(variables.map(({ name }) => name)).size === variables.length,
    { message: 'CSS variable names must be unique within a mode.' },
  ),
});
export const cssMappingSchema = z.strictObject({
  schemaVersion: z.literal(1),
  selector: z.enum(['data-theme', 'root-data-theme']).default('data-theme'),
  modes: z.partialRecord(modeSchema, modeMappingSchema).refine(
    (modes) => Object.keys(modes).length > 0, { message: 'Provide a mapping for at least one mode.' },
  ),
});
export type CssMapping = z.infer<typeof cssMappingSchema>;
const projectCheckSchema = z.strictObject({
  id: idSchema,
  foreground: idSchema,
  background: idSchema.optional(),
  state: z.enum(['default', 'hover', 'active', 'selected', 'focus']).optional(),
  usage: z.enum(['text', 'fill', 'border', 'decor']).optional(),
  ratio: z.number().min(1).max(21).optional(),
  required: z.union([z.literal(3), z.literal(4.5)]).optional(),
  pass: z.boolean(),
  reason: z.string().optional(),
  hex: hexSchema.optional(),
});
const projectPaletteSchema = z.strictObject({
  id: idSchema, mode: modeSchema, tokenHash: tokenHashSchema,
  status: z.enum(['checked', 'not-applicable']),
  checks: z.array(projectCheckSchema),
  // 各類衍生角色可各自出現；後台角色仍須整組提供，讀取端以 navBackground 判斷是否可套用。
  derivedTokens: z.partialRecord(derivedRoleSchema, hexSchema).refine(
    (tokens) => adminRoles.every((role) => role in tokens) || !adminRoles.some((role) => role in tokens),
    { message: 'Admin roles must be provided as a complete set.' },
  ).optional(),
});
const projectDiagnosticsSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('checked'), rejectedConstraint: z.int().nonnegative(),
    failures: z.array(z.strictObject({ id: idSchema, count: z.int().positive() })) }),
  z.strictObject({ status: z.literal('not-applicable') }),
]);
export const integrationReportSchema = z.strictObject({
  schemaVersion: z.literal(1), profileHash: tokenHashSchema, palettes: z.array(projectPaletteSchema),
  diagnostics: z.partialRecord(modeSchema, projectDiagnosticsSchema),
});
export type IntegrationReport = z.infer<typeof integrationReportSchema>;
export type ProjectPalette = z.infer<typeof projectPaletteSchema>;
export type ProjectCheck = z.infer<typeof projectCheckSchema>;
export type ProjectDiagnostics = z.infer<typeof projectDiagnosticsSchema>;

export const fingerprintSchema = z.strictObject({
  id: idSchema,
  mode: modeSchema,
  roles: z.record(z.enum(distanceRoles), hexSchema),
});
export const exclusionSchema = z.array(fingerprintSchema);
// CLI 的 --locks 檔與 Explorer 匯入的鎖色檔共用同一格式；未知角色會被拒絕。
export const locksSchema = z.partialRecord(tokenRoleSchema, hexSchema);
export type Locks = z.infer<typeof locksSchema>;

// 風格特徵 v1：各項皆為選用目標，數值範圍即其可能值域；色相與色相距離以度表示。
// 規則凍結於 v1，新增或改變特徵須升版，舊版讀取器會因 schemaVersion 拒絕而非默默忽略。
export const styleFeatures = [
  'backgroundHue', 'backgroundChroma', 'surfaceLightness', 'borderContrast', 'textContrast', 'accentChroma', 'accentHueDistance',
] as const;
export type StyleFeature = typeof styleFeatures[number];
export const styleTargetsSchema = z.strictObject({
  backgroundHue: z.number().min(0).lt(360).optional(),
  backgroundChroma: z.number().min(0).max(0.4).optional(),
  surfaceLightness: z.number().min(-1).max(1).optional(),
  borderContrast: z.number().min(1).max(21).optional(),
  textContrast: z.number().min(1).max(21).optional(),
  accentChroma: z.number().min(0).max(0.4).optional(),
  accentHueDistance: z.number().min(0).max(180).optional(),
}).refine((targets) => Object.keys(targets).length > 0, { message: 'Provide at least one target.' });
export const styleProfileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  modes: z.partialRecord(modeSchema, styleTargetsSchema).refine(
    (modes) => Object.keys(modes).length > 0, { message: 'Provide targets for at least one mode.' },
  ),
});
export type StyleProfile = z.infer<typeof styleProfileSchema>;
export type StyleTargets = NonNullable<StyleProfile['modes']['dark']>;

export const requestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seed: z.string().min(1),
  mode: modeSchema,
  candidates: z.int().min(1).max(4096).default(512),
  count: z.int().min(1).max(32).default(12),
  strategy: strategySchema.default('diverse'),
  harmony: harmonySchema.default('any'),
  gamut: z.literal('srgb').default('srgb'),
  locks: locksSchema.optional(),
  anchors: z.array(hexSchema).optional(),
  exclude: exclusionSchema.optional(),
  minDistance: z.number().min(0).default(0.06),
  integration: integrationProfileSchema.optional(),
  styleProfile: styleProfileSchema.optional(),
});
export const pairingSchema = z.enum(['paired', 'independent']);
export const themeRequestSchema = z.discriminatedUnion('mode', [
  requestSchema,
  requestSchema.extend({ mode: z.literal('both'), pairing: pairingSchema.default('paired') }),
]);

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

const diagnosticsSchema = z.strictObject({
    generated: z.int().nonnegative(),
    valid: z.int().nonnegative(),
    rejectedContrast: z.int().nonnegative(),
    rejectedSimilarity: z.int().nonnegative(),
    requested: z.int().positive(),
    returned: z.int().nonnegative(),
    warnings: z.array(z.string()),
});
// 風格比較報告與色票分開保存：分數不進 token hash 或歷史 fingerprint，憑 id、模式與 token hash 對回色票。
const styleFeatureSchema = z.enum(styleFeatures);
const styleMatchSchema = z.strictObject({
  id: idSchema, mode: modeSchema, tokenHash: tokenHashSchema,
  evaluated: z.int().nonnegative(),
  deviation: z.number().min(0).max(1).nullable(),
  features: z.partialRecord(styleFeatureSchema, z.strictObject({ target: z.number(), actual: z.number(), deviation: z.number().min(0).max(1) })),
  skipped: z.partialRecord(styleFeatureSchema, z.enum(['neutral', 'missing'])),
  reason: z.string().optional(),
});
export const styleReportSchema = z.strictObject({
  schemaVersion: z.literal(1), profileHash: tokenHashSchema, palettes: z.array(styleMatchSchema),
});
export type StyleReport = z.infer<typeof styleReportSchema>;
export type StyleReportEntry = z.infer<typeof styleMatchSchema>;

export const resultSchema = z.strictObject({
  palettes: z.array(paletteSchema),
  diagnostics: diagnosticsSchema,
  integration: integrationReportSchema.optional(),
  style: styleReportSchema.optional(),
});

export const pairDiagnosticsSchema = z.strictObject({
  dark: diagnosticsSchema,
  light: diagnosticsSchema,
});

export const themePairSchema = z.strictObject({
  schemaVersion: z.literal(1),
  pairId: idSchema,
  strategy: pairingSchema,
  dark: paletteSchema.extend({ mode: z.literal('dark') }),
  light: paletteSchema.extend({ mode: z.literal('light') }),
  anchors: z.array(hexSchema),
  seeds: z.strictObject({ dark: z.string().min(1), light: z.string().min(1) }),
  engineVersion: z.string().min(1),
  diagnostics: pairDiagnosticsSchema,
});

export const historyStatusSchema = z.enum(['accepted', 'rejected', 'saved']);
export const historyEntrySchema = z.strictObject({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  status: historyStatusSchema,
  theme: z.union([paletteSchema, themePairSchema]),
});
export const historySchema = z.strictObject({
  schemaVersion: z.literal(1),
  entries: z.array(historyEntrySchema).refine(
    (entries) => new Set(entries.map(({ id }) => id)).size === entries.length,
    { message: 'History entry IDs must be unique.' },
  ),
});
export type History = z.infer<typeof historySchema>;
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
export type HistoryStatus = z.infer<typeof historyStatusSchema>;

export type Mode = z.infer<typeof modeSchema>;
export type Harmony = z.infer<typeof harmonySchema>;
export type TokenRole = z.infer<typeof tokenRoleSchema>;
export type PaletteFingerprint = z.infer<typeof fingerprintSchema>;
export type ExplorationRequest = z.infer<typeof requestSchema>;
export type ContrastResult = z.infer<typeof contrastResultSchema>;
export type Palette = z.infer<typeof paletteSchema>;
export type ExplorationResult = z.infer<typeof resultSchema>;
export type ThemeRequest = z.infer<typeof themeRequestSchema>;
export type ThemePair = z.infer<typeof themePairSchema>;

export class ContractError extends Error {
  readonly code: 'INVALID_INPUT' | 'MODE_NOT_SUPPORTED' | 'VALIDATION_FAILED';

  // 各入口共用穩定錯誤代碼，避免解析顯示文字來判斷錯誤類型。
  constructor(code: ContractError['code'], message: string) {
    super(message);
    this.code = code;
    this.name = 'ContractError';
  }
}

// 風格設定檔單獨讀取時的入口；欄位錯誤以 zod 路徑指明，呼叫端回傳輸入錯誤而不退回一般生成。
export function parseStyleProfile(input: unknown): StyleProfile {
  const parsed = styleProfileSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

// 請求的每個模式都必須有目標；缺一側就無法比較，直接拒絕而不是只排序其中一側。
function requireStyleModes(profile: StyleProfile | undefined, modes: readonly Mode[]) {
  const missing = profile && modes.find((mode) => !profile.modes[mode]);
  if (missing) throw new ContractError('INVALID_INPUT', `Style profile has no targets for ${missing}.`);
}

// 專案設定能否用於某個生成模式：單一模式須有該側規則；雙主題各側依自己是否涵蓋判定，
// 設定至少涵蓋一側（schema 保證），所以雙主題一定可用。CLI、Worker 與 Explorer 套用前共用這條規則。
export function projectProfileApplies(profile: IntegrationProfile, mode: ThemeRequest['mode']): boolean {
  return mode === 'both' || Boolean(profile.modes[mode]);
}

// 專案設定可用於驗證及匯出，不必為了讀取設定建立生成請求。
export function parseIntegrationProfile(input: unknown): IntegrationProfile {
  const parsed = integrationProfileSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

const anchorDatasetSchema = z.object({
  colors: z.array(hexSchema.refine((hex) => hex.length === 7, { message: 'Dataset colors must use opaque #RRGGBB.' })).min(1).max(32),
}).transform(({ colors }) => colors);

// 參考色檔可為 HEX 陣列，或 Explorer 色彩資料集物件以便同一份檔案保留出處；
// 資料集的 colors 沿用 Explorer 匯入限制，source／license 只供人閱讀，這裡不讀。
// 先依形狀選 schema 而不用 union，錯誤訊息才會指出 colors 的具體問題。
export function parseAnchorsFile(input: unknown): string[] {
  const parsed = (Array.isArray(input) ? z.array(hexSchema) : anchorDatasetSchema).safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

// CSS 映射僅接受結構化變數與已知角色，避免把原始 CSS 當成輸入格式。
export function parseCssMapping(input: unknown): CssMapping {
  const parsed = cssMappingSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

// 驗證單主題請求；雙主題編排與後續的圖片策略不能混入這個入口。
export function parseExplorationRequest(input: unknown): ExplorationRequest {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  if (parsed.data.strategy === 'image') {
    throw new ContractError('INVALID_INPUT', 'Image extraction is not supported.');
  }
  if (parsed.data.integration && !projectProfileApplies(parsed.data.integration, parsed.data.mode)) {
    throw new ContractError('INVALID_INPUT', `Project profile does not apply to ${parsed.data.mode}.`);
  }
  requireStyleModes(parsed.data.styleProfile, [parsed.data.mode]);
  return parsed.data;
}

// CLI 與 Explorer 共用外部入口，單主題仍交由原始契約解析。
export function parseThemeRequest(input: unknown): ThemeRequest {
  const parsed = themeRequestSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  if (parsed.data.strategy === 'image') throw new ContractError('INVALID_INPUT', 'Image extraction is not supported.');
  if (parsed.data.integration && !projectProfileApplies(parsed.data.integration, parsed.data.mode)) {
    throw new ContractError('INVALID_INPUT', `Project profile does not apply to ${parsed.data.mode}.`);
  }
  if (parsed.data.mode === 'both' && parsed.data.pairing === 'independent' && parsed.data.anchors?.length) {
    throw new ContractError('INVALID_INPUT', 'Shared anchors require paired mode.');
  }
  requireStyleModes(parsed.data.styleProfile, parsed.data.mode === 'both' ? ['dark', 'light'] : [parsed.data.mode]);
  return parsed.data;
}
