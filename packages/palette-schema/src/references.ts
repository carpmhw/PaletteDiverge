import { z } from 'zod';
import { ContractError, hexSchema, locksSchema, modeSchema, tokenRoles } from './index.ts';
import type { Locks } from './index.ts';

// 風格資料庫只給腳本、測試與之後的介面讀取；獨立成子路徑，避免打包進離線 CLI。
const tokenRoleSchema = z.enum(tokenRoles);
const opaqueHexSchema = hexSchema.refine((hex) => hex.length === 7, { message: 'Reference colors must use opaque #RRGGBB.' });
const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const referenceSourceSchema = z.strictObject({
  id: slugSchema,
  title: z.string().min(1),
  url: z.url().optional(),
  revision: z.string().regex(/^[\da-f]{40}$/).optional(),
  license: z.string().min(1),
  notice: z.string().regex(/^[\w.-]+(?:\/[\w.-]+)*$/).optional(),
  note: z.string().min(1),
});
const referenceVersionSchema = z.strictObject({
  version: z.enum(['original', 'suggested']),
  mode: modeSchema,
  path: z.string().regex(/^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/),
  locks: z.string().regex(/^[a-z0-9-]+\.json$/).optional(),
  anchors: z.string().regex(/^[a-z0-9-]+\.json$/).optional(),
  accentStrategy: z.enum(['lock', 'anchor']),
  primary: opaqueHexSchema,
  seed: z.string().min(1),
  count: z.int().min(1).max(32),
  rationale: z.string().min(1),
  adjustments: z.array(z.strictObject({
    role: tokenRoleSchema, from: opaqueHexSchema.nullable(), to: opaqueHexSchema.nullable(), reason: z.string().min(1),
  })),
}).superRefine((version, ctx) => {
  if (!version.locks && !version.anchors) ctx.addIssue({ code: 'custom', message: 'Provide locks or anchors.' });
  if (version.accentStrategy === 'anchor' && !version.anchors) {
    ctx.addIssue({ code: 'custom', path: ['anchors'], message: 'Anchor strategy requires an anchors file.' });
  }
});
const referenceStyleSchema = z.strictObject({
  id: slugSchema,
  name: z.string().min(1),
  scenario: z.string().min(1),
  source: z.strictObject({ ref: slugSchema, document: z.url().optional() }),
  colors: z.array(z.strictObject({ name: z.string().min(1), hex: opaqueHexSchema, role: tokenRoleSchema.optional() })).min(1),
  versions: z.array(referenceVersionSchema).min(1),
}).superRefine((style, ctx) => {
  const keys = style.versions.map(({ version, mode }) => `${version}/${mode}`);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['versions'], message: 'Each version and mode pair must be unique.' });
  if (!style.versions.some(({ version }) => version === 'suggested')) {
    ctx.addIssue({ code: 'custom', path: ['versions'], message: 'Provide a suggested version.' });
  }
});
// 擴充風格資料庫與舊 index.json 分開，舊消費端不必遷移；深淺變體掛在同一風格 ID 下，不重複計數。
// 這裡只驗證結構與交叉參照，檔案存在與內容由讀取端（擁有 I/O 的一方）檢查。
export const referenceCatalogSchema = z.strictObject({
  schemaVersion: z.literal(1),
  sources: z.array(referenceSourceSchema).min(1),
  styles: z.array(referenceStyleSchema).min(1),
}).superRefine((catalog, ctx) => {
  const sources = new Set(catalog.sources.map(({ id }) => id));
  if (sources.size !== catalog.sources.length) ctx.addIssue({ code: 'custom', path: ['sources'], message: 'Source IDs must be unique.' });
  const ids = catalog.styles.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: ['styles'], message: 'Style IDs must be unique.' });
  // 建議值與原版相同時可沿用原資料夾，但不同風格不得共用同一資料夾。
  const owners = new Map<string, string>();
  for (const { id, versions } of catalog.styles) {
    for (const { path } of versions) {
      if ((owners.get(path) ?? id) !== id) ctx.addIssue({ code: 'custom', path: ['styles'], message: `Path ${path} belongs to another style.` });
      owners.set(path, id);
    }
  }
  for (const [index, { source }] of catalog.styles.entries()) {
    if (!sources.has(source.ref)) ctx.addIssue({ code: 'custom', path: ['styles', index, 'source', 'ref'], message: `Unknown source ${source.ref}.` });
  }
});
export type ReferenceCatalog = z.infer<typeof referenceCatalogSchema>;
export type ReferenceStyle = z.infer<typeof referenceStyleSchema>;
export type ReferenceVersion = z.infer<typeof referenceVersionSchema>;

// 風格資料庫的唯一解析入口；CLI、腳本與測試讀同一份規則。
export function parseReferenceCatalog(input: unknown): ReferenceCatalog {
  const parsed = referenceCatalogSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

// 鎖色檔與 CLI --locks 同格式；未知角色在這裡被拒絕。
export function parseLocksFile(input: unknown): Locks {
  const parsed = locksSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}
