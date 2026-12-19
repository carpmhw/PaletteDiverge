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
  it('原十組沿用 ID 與模式，現行版只有新目錄下的建議版', async () => {
    const legacy = await loadReferenceCatalog(referencesRoot, 'legacy-catalog.json');
    expect(catalog.legacy!.replaced).toEqual(legacy.catalog.styles.map(({ id }) => id));
    for (const old of legacy.catalog.styles) {
      const style = catalog.styles.find((entry) => entry.id === old.id)!;
      expect(style.name).toBe(old.name);
      expect(style.versions.map(({ version, mode, path }) => ({ version, mode, path })))
        .toEqual([{ version: 'suggested', mode: old.versions[0].mode, path: `refreshed/${old.id}` }]);
      expect(style.source.ref).toBe('awesome-design-md');
    }
  });

  it('現行索引恰有 30 個不同風格 ID，全部來自可散布的固定版本來源', () => {
    const ids = new Set(catalog.styles.map(({ id }) => id));
    expect(ids.size).toBe(catalog.styles.length);
    expect(ids.size).toBe(30);
    expect(catalog.sources.map(({ id, license, distribution }) => ({ id, license, distribution })))
      .toEqual([{ id: 'awesome-design-md', license: 'MIT', distribution: 'bundle' }]);
  });

  it('原二十組的條目、鎖色與參考色和替換前相同', async () => {
    const frozen = JSON.parse(await readFile(new URL('../fixtures/added-styles-golden.json', import.meta.url), 'utf8')) as
      { style: { id: string; versions: { path: string }[] }; locks: unknown; anchors: unknown }[];
    expect(frozen).toHaveLength(20);
    for (const { style, locks, anchors } of frozen) {
      expect(raw.styles.find(({ id }: { id: string }) => id === style.id)).toEqual(style);
      const path = style.versions[0].path;
      expect(JSON.parse(await readFile(new URL(`${path}/locks.json`, referencesRoot), 'utf8'))).toEqual(locks);
      expect(JSON.parse(await readFile(new URL(`${path}/anchors.json`, referencesRoot), 'utf8'))).toEqual(anchors);
    }
  });

  it('每組可追溯固定版本與授權，現行資料不引用舊檔或未標示授權', async () => {
    const sources = new Map(catalog.sources.map((source) => [source.id, source]));
    const external = sources.get('awesome-design-md')!;
    expect(external).toMatchObject({ license: 'MIT', notice: 'licenses/awesome-design-md.txt' });
    expect(await readFile(new URL(external.notice!, referencesRoot), 'utf8')).toContain('Permission is hereby granted');
    const listing = await readFile(new URL('SOURCES.md', referencesRoot), 'utf8');
    const legacyPaths = new Set((await loadReferenceCatalog(referencesRoot, 'legacy-catalog.json')).recipes.map(({ version }) => version.path));
    for (const style of catalog.styles) {
      const { path } = style.versions[0];
      expect(legacyPaths.has(path)).toBe(false);
      expect(style.source.document).toContain(`/blob/${external.revision}/design-md/`);
      expect(listing).toContain(`[\`${style.id}\`](${path}/)`);
      expect(listing).toContain(style.source.document);
      const dataset = JSON.parse(await readFile(new URL(`${path}/anchors.json`, referencesRoot), 'utf8'));
      expect(dataset).toMatchObject({ license: 'MIT', source: expect.stringContaining('衍生，非官方配色') });
    }
    // 跨文件的工業硬體：第二來源的顏色與調整紀錄都標出 zapier 的固定版本網址。
    const industrial = catalog.styles.find(({ id }) => id === 'industrial-hardware')!;
    const zapier = `https://github.com/VoltAgent/awesome-design-md/blob/${external.revision}/design-md/zapier/DESIGN.md`;
    expect(industrial.colors.find(({ role }) => role === 'accent')!.name).toBe('primary（zapier）');
    expect(industrial.versions[0].adjustments.find(({ role }) => role === 'accent')!.reason).toContain(zapier);
    expect(listing).toContain(zapier);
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
    const recipe = recipes.find(({ style }) => style.id === 'precise-dark')!;
    const recorded = report.recipes.find(({ id }) => id === 'precise-dark')!;
    const { alternatives } = measureRecipe(recipe, recipe.version.count, ['1', '2']);
    expect(alternatives.shortfalls).toEqual(recorded.alternatives.shortfalls.filter(({ seed }) => seed === '1' || seed === '2'));
    expect(alternatives.shortfalls.length).toBeGreaterThan(0);
  });
});
