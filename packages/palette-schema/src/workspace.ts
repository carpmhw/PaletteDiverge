import { z } from 'zod';
import { harmonySchema, hexSchema, locksSchema, modeSchema, pairingSchema, paletteSchema, requestSchema, styleProfileSchema, themePairSchema } from './index.ts';
import type { Palette, ThemePair } from './index.ts';

// Explorer 本機工作區：只存在瀏覽器，獨立成子路徑，不進離線 CLI。
// 嚴格的歷史 v1 不為此擴充；兩者只共用色票格式，任何欄位都不寫回歷史。
export const workspaceSchemaVersion = 1;
// 快照內容另有版號：升版只影響快照本體，資料庫結構、專案與版本紀錄不變。
export const snapshotSchemaVersion = 2;
const name = (limit: number) => z.string().trim().min(1).max(limit);
const themeModeSchema = z.enum(['dark', 'light', 'both']);
const styleReferenceSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });
const themeSchema = z.union([paletteSchema, themePairSchema]);

// snapshotAt 讓啟動時只讀專案清單就能提示恢復，不必載入可能很大的快照本體。
export const projectSchema = z.strictObject({
  schemaVersion: z.literal(1), id: z.uuid(), name: name(80), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), snapshotAt: z.iso.datetime().optional(),
});
export type Project = z.infer<typeof projectSchema>;

export const versionDetailsSchema = z.strictObject({
  name: name(120), tags: z.array(name(40)).max(20), favorite: z.boolean(), note: z.string().max(4000),
});
export type VersionDetails = z.infer<typeof versionDetailsSchema>;

// 整理資料與色票本體分開存放：搜尋只讀這一份，開啟或比較時才讀色票。模式、主色與 seed 是可重算的搜尋摘要。
export const projectVersionSchema = versionDetailsSchema.extend({
  schemaVersion: z.literal(1), id: z.uuid(), projectId: z.uuid(), sourceId: z.uuid().optional(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), style: styleReferenceSchema.optional(),
  modes: z.array(modeSchema).min(1).max(2), accents: z.array(hexSchema).min(1).max(2), seeds: z.array(z.string().min(1)).min(1).max(2),
});
export type ProjectVersion = z.infer<typeof projectVersionSchema>;

// 由色票取出搜尋摘要；雙主題依深、淺順序各留一份。
export function versionFacts(theme: Palette | ThemePair): Pick<ProjectVersion, 'modes' | 'accents' | 'seeds'> {
  const sides = 'pairId' in theme ? [theme.dark, theme.light] : [theme];
  return { modes: sides.map(({ mode }) => mode), accents: sides.map(({ tokens }) => tokens.accent.hex), seeds: sides.map(({ seed }) => seed) };
}

export type VersionFilter = { name?: string; tag?: string; favorite?: boolean; mode?: 'dark' | 'light' | 'both'; style?: string; accent?: string };

// 條件取交集，空白條件不限制；呼叫端先限定專案。深色或淺色包含有該側的雙主題，both 只留配對。
export function searchVersions(versions: readonly ProjectVersion[], filter: VersionFilter): ProjectVersion[] {
  const [title, tag, accent] = [filter.name, filter.tag, filter.accent].map((value) => value?.trim().toLowerCase() ?? '');
  const hex = accent.replace(/^#/, '');
  return versions.filter((version) => (!title || version.name.toLowerCase().includes(title))
    && (!tag || version.tags.some((entry) => entry.toLowerCase().includes(tag)))
    && (!filter.favorite || version.favorite)
    && (!filter.mode || (filter.mode === 'both' ? version.modes.length === 2 : version.modes.includes(filter.mode)))
    && (!filter.style || version.style?.id === filter.style)
    && (!hex || version.accents.some((entry) => entry.startsWith(hex, 1))));
}

const generationSettings = { seed: z.string().min(1), candidates: z.int().min(1).max(4096), count: z.int().min(1).max(32), harmony: harmonySchema };
// 批次請求不收專案設定與排除資料；嚴格物件會拒絕混入的欄位。
const batchRequestSchema = requestSchema.omit({ integration: true, exclude: true });
const hashSchema = z.string().regex(/^[\da-f]{64}$/);

// 外部檔案只留雜湊，用來核對重新提供的是否為同一份；內容、檔名與路徑都不保存。
export const externalLimitsSchema = z.strictObject({
  project: z.strictObject({ hash: hashSchema, modes: z.array(modeSchema).min(1).max(2) }).optional(),
  design: z.strictObject({ hash: hashSchema }).optional(),
});
export type ExternalLimits = z.infer<typeof externalLimitsSchema>;

// omitted 列出原請求中刻意不保存的限制，還原後不可把這份請求當成完整的重現參數。
const batchV1Schema = z.strictObject({
  count: z.int().nonnegative(), style: styleReferenceSchema.optional(),
  request: z.discriminatedUnion('mode', [batchRequestSchema, batchRequestSchema.extend({ mode: z.literal('both'), pairing: pairingSchema })]),
  omitted: z.array(z.enum(['integration', 'exclude', 'styleProfile'])),
});
// 產生這批色票的專案設定，與 external 的目前設定分開：未使用時省略，v1 沒有記錄的標為 unknown。
const batchSchema = batchV1Schema.extend({ project: z.union([z.strictObject({ hash: hashSchema }), z.literal('unknown')]).optional() });

// 快照白名單。新增欄位須升版；未知欄位一律拒絕，避免不該保存的內容悄悄寫入。
const snapshotFields = {
  savedAt: z.iso.datetime(),
  settings: z.strictObject({
    mode: themeModeSchema, pairing: pairingSchema, ...generationSettings,
    locks: locksSchema, anchors: z.array(hexSchema), attribution: z.strictObject({ source: z.string(), license: z.string() }).optional(), excludeRejected: z.boolean(),
  }),
  // 只有風格庫的風格可保存；文件來源的目標改列在 external.design。
  style: styleReferenceSchema.extend({
    approach: z.enum(['keep', 'extend', 'similar']), mode: themeModeSchema, locks: locksSchema, anchors: z.array(hexSchema), styleProfile: styleProfileSchema.optional(),
  }).optional(),
  external: externalLimitsSchema,
  candidates: z.array(themeSchema),
  inspected: z.int().nonnegative(),
  compared: z.array(z.int().nonnegative()).max(4),
  baseline: z.int().nonnegative().optional(),
};
export const snapshotSchema = z.strictObject({ schemaVersion: z.literal(snapshotSchemaVersion), ...snapshotFields, batch: batchSchema.optional() }).superRefine(({ candidates, batch, inspected, compared, baseline }, ctx) => {
  const inside = (index: number) => index < candidates.length;
  if (!inside(inspected) && (inspected !== 0 || candidates.length > 0)) ctx.addIssue({ code: 'custom', path: ['inspected'], message: 'Selected candidate does not exist.' });
  if (!compared.every(inside) || compared.some((index, position) => position > 0 && index <= compared[position - 1])) {
    ctx.addIssue({ code: 'custom', path: ['compared'], message: 'Compared candidates must exist and be listed once in order.' });
  }
  if (baseline !== undefined && !compared.includes(baseline)) ctx.addIssue({ code: 'custom', path: ['baseline'], message: 'Baseline must be a compared candidate.' });
  if (batch && batch.count > candidates.length) ctx.addIssue({ code: 'custom', path: ['batch', 'count'], message: 'Batch is larger than the candidate list.' });
  if (batch && batch.omitted.includes('integration') !== Boolean(batch.project)) ctx.addIssue({ code: 'custom', path: ['batch', 'project'], message: 'Project settings of the batch are inconsistent.' });
});
export type Snapshot = z.infer<typeof snapshotSchema>;

// 讀取時接受 v1，只在記憶體中轉成目前格式；v1 沒有批次的設定識別，標為未知而不以目前設定補猜。
const snapshotV1Schema = z.strictObject({ schemaVersion: z.literal(1), ...snapshotFields, batch: batchV1Schema.optional() });
export const savedSnapshotSchema = z.union([snapshotSchema, snapshotV1Schema.transform(({ batch, ...snapshot }): z.input<typeof snapshotSchema> => ({
  ...snapshot, schemaVersion: snapshotSchemaVersion, ...(batch && { batch: { ...batch, ...(batch.omitted.includes('integration') && { project: 'unknown' }) } }),
})).pipe(snapshotSchema)]);
// 有對應讀取方式的版號；其他版號視為較新或未知的格式，不當成損壞。
export const readableSnapshotVersions: readonly unknown[] = [1, snapshotSchemaVersion];

// 儲存的色票本體是外部資料；格式不符時回傳空值，由介面說明而不中斷其他版本。
export function parseSavedTheme(input: unknown): Palette | ThemePair | undefined {
  return themeSchema.safeParse(input).data;
}
