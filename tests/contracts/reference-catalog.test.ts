import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseReferenceCatalog } from '../../packages/palette-schema/src/references.ts';
import { loadReferenceCatalog, measureRecipe, referencesRoot, runRecipe } from '../../scripts/reference-catalog.ts';

const raw = JSON.parse(await readFile(new URL('catalog.json', referencesRoot), 'utf8'));
const { catalog, recipes } = await loadReferenceCatalog();
const clone = () => structuredClone(raw);
const report = JSON.parse(await readFile(new URL('quality-report.json', referencesRoot), 'utf8')) as {
  recipes: { id: string; version: string; mode: string; alternatives: { shortfalls: { seed: string }[] } }[];
};

// 以暫存目錄組出最小資料庫，驗證讀取端對缺檔與鎖色內容的檢查。
async function fixture(locks: unknown, files = true) {
  const root = await mkdtemp(join(tmpdir(), 'palette-references-'));
  const style = {
    id: 'sample', name: '樣本', scenario: '測試', source: { ref: 'local' },
    colors: [{ name: 'accent', hex: '#0055cc', role: 'accent' }],
    versions: [{ version: 'suggested', mode: 'light', path: 'sample', locks: 'locks.json', accentStrategy: 'lock',
      primary: '#0055cc', seed: '1', count: 1, rationale: '測試', adjustments: [] }],
  };
  await writeFile(join(root, 'catalog.json'), JSON.stringify({ schemaVersion: 1, sources: [{ id: 'local', title: '本機', license: '未標示', note: '測試' }], styles: [style] }));
  if (files) {
    await mkdir(join(root, 'sample'));
    await writeFile(join(root, 'sample', 'locks.json'), JSON.stringify(locks));
  }
  return pathToFileURL(`${root}/`);
}

describe('風格資料庫 catalog v1', () => {
  it('舊索引外另有 catalog，原十組各有原版與建議版', () => {
    const originals = ['precise-dark', 'monochrome', 'fintech-grid', 'warm-document', 'airy-gallery',
      'industrial-hardware', 'dark-glass', 'dot-matrix', 'mood-pastel', 'swiss-functional'];
    for (const id of originals) {
      const style = catalog.styles.find((entry) => entry.id === id)!;
      expect(style.versions.map(({ version }) => version)).toEqual(['original', 'suggested']);
      expect(style.versions[0].path).toBe(id);
      expect(style.source.ref).toBe('community-atlas');
    }
  });

  it('合計 30–40 個不同風格 ID，其中新增 20–30 組', () => {
    const ids = new Set(catalog.styles.map(({ id }) => id));
    expect(ids.size).toBe(catalog.styles.length);
    expect(ids.size).toBeGreaterThanOrEqual(30);
    expect(ids.size).toBeLessThanOrEqual(40);
    const added = catalog.styles.filter(({ source }) => source.ref !== 'community-atlas').length;
    expect(added).toBeGreaterThanOrEqual(20);
    expect(added).toBeLessThanOrEqual(30);
  });

  it('新增樣本可追溯固定版本與授權，舊資料標為未標示', async () => {
    const sources = new Map(catalog.sources.map((source) => [source.id, source]));
    expect(sources.get('community-atlas')).toMatchObject({ license: '未標示' });
    expect(sources.get('community-atlas')).not.toHaveProperty('url');
    const external = sources.get('awesome-design-md')!;
    expect(external).toMatchObject({ license: 'MIT', notice: 'licenses/awesome-design-md.txt' });
    expect(await readFile(new URL(external.notice!, referencesRoot), 'utf8')).toContain('Permission is hereby granted');
    const listing = await readFile(new URL('SOURCES.md', referencesRoot), 'utf8');
    for (const style of catalog.styles.filter(({ source }) => source.ref === 'awesome-design-md')) {
      expect(style.source.document).toContain(`/blob/${external.revision}/design-md/`);
      expect(listing).toContain(`[\`${style.id}\`](${style.id}/)`);
      expect(listing).toContain(style.source.document);
      const dataset = JSON.parse(await readFile(new URL(`${style.id}/anchors.json`, referencesRoot), 'utf8'));
      expect(dataset).toMatchObject({ license: 'MIT', source: expect.stringContaining('衍生，非官方配色') });
    }
  });

  it('拒絕重複 ID、未知來源與無效角色', () => {
    const duplicate = clone();
    duplicate.styles.push(duplicate.styles[0]);
    expect(() => parseReferenceCatalog(duplicate)).toThrow(/Style IDs must be unique/);
    const unknown = clone();
    unknown.styles[0].source.ref = 'missing-source';
    expect(() => parseReferenceCatalog(unknown)).toThrow(/Unknown source/);
    const role = clone();
    role.styles[0].colors[0].role = 'headline';
    expect(() => parseReferenceCatalog(role)).toThrow();
    const noSuggested = clone();
    noSuggested.styles[0].versions = noSuggested.styles[0].versions.filter(({ version }: { version: string }) => version === 'original');
    expect(() => parseReferenceCatalog(noSuggested)).toThrow(/suggested version/);
  });

  it('讀取端拒絕缺檔、鎖色的無效角色與和策略不符的鎖色', async () => {
    await expect(loadReferenceCatalog(await fixture({}, false))).rejects.toThrow('Missing reference file: sample/locks.json');
    await expect(loadReferenceCatalog(await fixture({ headline: '#000000' }))).rejects.toThrow();
    await expect(loadReferenceCatalog(await fixture({ background: '#ffffff' }))).rejects.toThrow(/accentStrategy lock/);
    await expect(loadReferenceCatalog(await fixture({ accent: '#0055cc' }))).resolves.toMatchObject({ recipes: [{ locks: { accent: '#0055cc' } }] });
  });

  it.each(recipes.map((recipe) => ({ key: `${recipe.style.id}/${recipe.version.version}/${recipe.version.mode}`, recipe })))(
    '$key 以建議 seed 足額生成、保留鎖色且全部色對合格', ({ recipe }) => {
      const { palettes } = runRecipe(recipe);
      expect(palettes).toHaveLength(recipe.version.count);
      for (const palette of palettes) {
        expect(palette.contrast.every(({ pass }) => pass)).toBe(true);
        for (const [role, hex] of Object.entries(recipe.locks ?? {})) expect(palette.tokens[role as keyof typeof palette.tokens].hex).toBe(hex);
      }
    },
  );

  // 完整矩陣由 check:references 執行；這裡抽兩個種子確認報告記錄的不足原因可重現。
  it('品質報告的不足原因可用相同種子重現', () => {
    const recipe = recipes.find(({ style, version }) => style.id === 'monochrome' && version.version === 'original')!;
    const recorded = report.recipes.find(({ id, version }) => id === 'monochrome' && version === 'original')!;
    const { alternatives } = measureRecipe(recipe, recipe.version.count, ['1', '2']);
    expect(alternatives.shortfalls).toEqual(recorded.alternatives.shortfalls.filter(({ seed }) => seed === '1' || seed === '2'));
    expect(alternatives.shortfalls[0]).toMatchObject({ reason: 'similarity' });
  });
});
