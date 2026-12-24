import { canonicalHash, restorePalette, updateThemePair } from '@palettediverge/color-engine';
import { modeSchema } from '@palettediverge/palette-schema';
import type { IntegrationProfile, Locks, Palette, ThemePair, ThemeRequest } from '@palettediverge/palette-schema';
import { readableSnapshotVersions, savedSnapshotSchema, snapshotSchema, snapshotSchemaVersion } from '@palettediverge/palette-schema/workspace';
import type { ExternalLimits, Snapshot } from '@palettediverge/palette-schema/workspace';
import type { Attribution } from './color-dataset.tsx';
import type { DesignOriginals, DesignPlan } from './design-import.tsx';
import type { StylePlan, StyleSettings } from './style-picker.tsx';

// 介面實際用到的風格欄位；快照還原時沒有完整的風格庫版本資料，因此不要求整份 StylePlan。
export type AppliedStyle = Pick<StylePlan, 'style' | 'approach' | 'mode' | 'locks' | 'anchors' | 'styleProfile'>;
export type Generation = {
  request: ThemeRequest; count: number; originals?: DesignOriginals; style?: AppliedStyle['style'];
  // 由快照還原時，原請求中沒有保存的限制。
  omitted?: NonNullable<Snapshot['batch']>['omitted'];
  // 由快照還原時，原請求使用的專案設定；本次生成的批次直接看 request.integration。
  project?: NonNullable<Snapshot['batch']>['project'];
};
export type SnapshotState = {
  settings: StyleSettings; mode: ThemeRequest['mode']; pairing: ThemePair['strategy'];
  locks: Locks; anchors: string[]; attribution?: Attribution; excludeRejected: boolean;
  style?: AppliedStyle | DesignPlan; integration?: IntegrationProfile; requirements: ExternalLimits;
  palettes: (Palette | ThemePair)[]; inspected: number; compared: number[]; baseline?: number; generation?: Generation;
};

// 只保留一般名稱與公開網址。含斜線的來源多半是本機路徑，無法確定時寧可遮蔽，原資料集不受影響。
function safeSource(source: string): string {
  const address = source.trim();
  if (/^https?:\/\/[^\s\\]+$/i.test(address) && URL.canParse(address)) return source;
  return /[\\/]|^file:/i.test(address) ? 'Missing' : source;
}

// 目前設定的識別：尚未解除的要求優先沿用；載入了不同的檔案並不代表原條件已補回。
export const currentProject = (requirements: ExternalLimits, integration?: IntegrationProfile): ExternalLimits['project'] => requirements.project ?? (integration && {
  hash: canonicalHash(integration), modes: modeSchema.options.filter((side) => integration.modes[side]),
});

// 產生這批色票的專案設定識別；沒有使用時為空，舊快照沒有記錄時為 unknown。
export const batchProject = ({ integration }: Pick<ThemeRequest, 'integration'>, saved: Generation['project']): Generation['project'] => integration ? { hash: canonicalHash(integration) } : saved;

// 逐欄挑出白名單內容。生成欄位尚未填妥（空白 seed、無效 HEX 等）時回傳空值，由介面請使用者先修正。
// 出處來自文件或看起來像路徑時改記為 Missing；授權一律保留，還原後的參考色仍看得到授權聲明。
export function captureSnapshot(state: SnapshotState, savedAt = new Date().toISOString()): Snapshot | undefined {
  const { settings, mode, pairing, anchors, attribution, excludeRejected, style, integration, requirements, generation, compared, baseline } = state;
  const locks = Object.fromEntries(Object.entries(state.locks).filter(([, hex]) => hex));
  const design = style && 'fileName' in style ? style : undefined;
  const library = style && 'style' in style ? style : undefined;
  const project = currentProject(requirements, integration);
  const documentTargets = requirements.design ?? (design?.styleProfile && design.mode === mode ? { hash: canonicalHash(design.styleProfile) } : undefined);
  let batch;
  if (generation) {
    const { integration: rules, exclude, styleProfile, ...request } = generation.request;
    const used = batchProject({ integration: rules }, generation.project);
    const fromDocument = Boolean(generation.originals && styleProfile);
    batch = {
      count: generation.count, ...(generation.style && { style: generation.style }),
      request: { ...request, ...(styleProfile && !fromDocument && { styleProfile }) },
      omitted: (['integration', 'exclude', 'styleProfile'] as const).filter((key) => generation.omitted?.includes(key)
        || (key === 'integration' ? used : key === 'exclude' ? exclude : fromDocument)),
      ...(used && { project: used }),
    };
  }
  return snapshotSchema.safeParse({
    schemaVersion: snapshotSchemaVersion, savedAt,
    settings: { mode, pairing, ...settings, locks, anchors, ...(attribution && { attribution: { source: attribution === design?.attribution ? 'Missing' : safeSource(attribution.source), license: attribution.license } }), excludeRejected },
    ...(library && { style: {
      ...library.style, approach: library.approach, mode: library.mode, locks: library.locks, anchors: library.anchors, ...(library.styleProfile && { styleProfile: library.styleProfile }),
    } }),
    external: { ...(project && { project }), ...(documentTargets && { design: documentTargets }) },
    candidates: state.palettes, ...(batch && { batch }), inspected: state.inspected, compared, ...(baseline !== undefined && compared.includes(baseline) && { baseline }),
  }).data;
}

export type RestoredSnapshot = { status: 'ready'; snapshot: Snapshot; candidates: (Palette | ThemePair)[] } | { status: 'version' | 'damaged' };

// 儲存內容可能來自較新的程式或已損壞，整份驗證通過才交給畫面。對比與指紋一律由色碼重算，
// 不沿用保存時的結論；重算後身分不同代表色值被改動，視為損壞。
export function restoreSnapshot(input: unknown): RestoredSnapshot {
  const parsed = savedSnapshotSchema.safeParse(input);
  if (!parsed.success) {
    const known = !(input && typeof input === 'object' && 'schemaVersion' in input) || readableSnapshotVersions.includes(input.schemaVersion);
    return { status: known ? 'damaged' : 'version' };
  }
  const sides = (theme: Palette | ThemePair) => 'pairId' in theme ? [theme.pairId, theme.dark.id, theme.dark.tokenHash, theme.light.id, theme.light.tokenHash] : [theme.id, theme.tokenHash];
  const candidates = parsed.data.candidates.map(restoreTheme);
  if (!candidates.every((theme, index) => sides(theme).join() === sides(parsed.data.candidates[index]).join())) return { status: 'damaged' };
  // 舊快照可能仍含本機路徑；這裡只遮蔽畫面與後續保存的內容，不改寫資料庫。
  const { attribution } = parsed.data.settings;
  const settings = attribution ? { ...parsed.data.settings, attribution: { ...attribution, source: safeSource(attribution.source) } } : parsed.data.settings;
  return { status: 'ready', snapshot: { ...parsed.data, settings }, candidates };
}

// 歷史、專案版本與快照共用：以色碼重建衍生欄位，不信任儲存的檢查結果。
export function restoreTheme(theme: Palette | ThemePair): Palette | ThemePair {
  return 'pairId' in theme ? updateThemePair(theme, restorePalette(theme.dark), restorePalette(theme.light)) : restorePalette(theme);
}
