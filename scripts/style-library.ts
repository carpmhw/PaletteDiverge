import { readFile } from 'node:fs/promises';
import { styleProfileFromColors } from '../packages/color-engine/src/index.ts';
import { parseStyleLibrary } from '../packages/palette-schema/src/references.ts';
import type { StyleLibrary } from '../packages/palette-schema/src/references.ts';
import { loadReferenceCatalog, referencesRoot } from './reference-catalog.ts';

// 由 catalog 產生 Explorer 的靜態風格庫：只收 distribution 為 bundle 的來源，鎖色、參考色與授權全文直接內嵌。
// 缺檔或內容無效時沿用讀取端的錯誤讓建置失敗，不靜默略過；未標示或 local 的來源連同其風格完全不輸出。
export async function buildStyleLibrary(root = referencesRoot): Promise<StyleLibrary> {
  const { catalog, recipes } = await loadReferenceCatalog(root);
  const sources = await Promise.all(catalog.sources.filter(({ distribution }) => distribution === 'bundle').map(async (source) => ({
    id: source.id, title: source.title, url: source.url, revision: source.revision, license: source.license, note: source.note,
    notice: await readFile(new URL(source.notice!, root), 'utf8'),
  })));
  const allowed = new Set(sources.map(({ id }) => id));
  const styles = [];
  for (const { id, name, scenario, source, colors } of catalog.styles.filter((style) => allowed.has(style.source.ref))) {
    const versions = [];
    for (const { version, locks, anchors } of recipes.filter(({ style }) => style.id === id)) {
      // 參考色檔的出處欄位只供人閱讀，原樣帶到 Explorer 顯示；顏色已由讀取端以共用 schema 驗證。
      const dataset = version.anchors
        ? JSON.parse(await readFile(new URL(`${version.path}/${version.anchors}`, root), 'utf8')) as { source?: string; license?: string }
        : undefined;
      versions.push({
        version: version.version, mode: version.mode, accentStrategy: version.accentStrategy, primary: version.primary,
        seed: version.seed, count: version.count, rationale: version.rationale, adjustments: version.adjustments, locks: locks ?? {},
        profile: styleProfileFromColors(version.mode, Object.fromEntries(colors.filter(({ role }) => role).map(({ role, hex }) => [role, hex]))),
        ...(anchors && { anchors: { colors: anchors, source: dataset?.source ?? 'Missing', license: dataset?.license ?? 'Missing' } }),
      });
    }
    styles.push({ id, name, scenario, source, colors, versions });
  }
  return parseStyleLibrary({ schemaVersion: 1, sources, styles });
}
