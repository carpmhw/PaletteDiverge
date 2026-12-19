import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseReferenceCatalog, parseStyleLibrary } from '../../packages/palette-schema/src/references.ts';
import { loadReferenceCatalog, referencesRoot } from '../../scripts/reference-catalog.ts';
import { buildStyleLibrary } from '../../scripts/style-library.ts';
import { styleProfileFromColors } from '../../packages/color-engine/src/index.ts';

type FixtureOptions = { distribution?: 'bundle' | 'local'; notice?: boolean; locks?: boolean };

// 兩個來源各一組風格：bundle 來源與另一個可設定散布狀態的來源，用來核對篩選與缺檔處理。
async function fixture({ distribution, notice = true, locks = true }: FixtureOptions) {
  const root = await mkdtemp(join(tmpdir(), 'palette-library-'));
  const style = (id: string, ref: string) => ({
    id, name: id, scenario: '測試', source: { ref }, colors: [{ name: 'accent', hex: '#0055cc', role: 'accent' }],
    versions: [{ version: 'suggested', mode: 'light', path: id, locks: 'locks.json', accentStrategy: 'lock',
      primary: '#0055cc', seed: '1', count: 1, rationale: '測試', adjustments: [] }],
  });
  await writeFile(join(root, 'catalog.json'), JSON.stringify({
    schemaVersion: 1,
    sources: [
      { id: 'open', title: '開放', license: 'MIT', notice: 'licenses/open.txt', note: '測試', distribution: 'bundle' },
      { id: 'other', title: '其他', license: '未標示', note: '測試', ...(distribution && { distribution, notice: 'licenses/open.txt' }) },
    ],
    styles: [style('open-style', 'open'), style('other-style', 'other')],
  }));
  await mkdir(join(root, 'licenses'));
  if (notice) await writeFile(join(root, 'licenses', 'open.txt'), 'MIT License\n');
  for (const id of ['open-style', 'other-style']) {
    await mkdir(join(root, id));
    if (locks || id === 'other-style') await writeFile(join(root, id, 'locks.json'), JSON.stringify({ accent: '#0055cc' }));
  }
  return pathToFileURL(`${root}/`);
}

describe('Explorer 靜態風格庫', () => {
  it('收入現行 30 組，鎖色、參考色與授權全文和 catalog 檔案一致，不含相容索引的舊配方', async () => {
    const library = await buildStyleLibrary();
    const { catalog, recipes } = await loadReferenceCatalog();
    expect(library.sources.map(({ id }) => id)).toEqual(['awesome-design-md']);
    expect(library.sources[0].notice).toBe(await readFile(new URL('licenses/awesome-design-md.txt', referencesRoot), 'utf8'));
    expect(library.styles.map(({ id }) => id)).toEqual(catalog.styles.map(({ id }) => id));
    expect(new Set(library.styles.map(({ id }) => id)).size).toBe(30);
    const legacy = await loadReferenceCatalog(referencesRoot, 'legacy-catalog.json');
    const legacyLocks = legacy.recipes.map(({ locks }) => JSON.stringify(locks));
    expect(library.styles.every(({ versions }) => versions.length === 1 && !legacyLocks.includes(JSON.stringify(versions[0].locks)))).toBe(true);
    expect(JSON.stringify(library)).not.toContain('未標示');
    for (const style of library.styles) {
      const recipe = recipes.find((entry) => entry.style.id === style.id)!;
      expect(style.versions[0].locks).toEqual(recipe.locks);
      expect(style.versions[0].anchors?.colors).toEqual(recipe.anchors);
      expect(style.versions[0].anchors?.source).toContain('衍生，非官方配色');
      const colors = Object.fromEntries(style.colors.filter(({ role }) => role).map(({ role, hex }) => [role, hex]));
      expect(style.versions[0].profile).toEqual(styleProfileFromColors(style.versions[0].mode, colors));
    }
    expect(parseStyleLibrary(JSON.parse(JSON.stringify(library)))).toEqual(library);
  });

  it('未標示或 local 的來源不進入建置資源', async () => {
    for (const distribution of [undefined, 'local'] as const) {
      const library = await buildStyleLibrary(await fixture({ distribution }));
      expect(library.styles.map(({ id }) => id)).toEqual(['open-style']);
      expect(library.sources.map(({ id }) => id)).toEqual(['open']);
    }
    expect((await buildStyleLibrary(await fixture({ distribution: 'bundle' }))).styles).toHaveLength(2);
  });

  it('缺少授權通知或配方檔時建置失敗，不輸出部分資料', async () => {
    await expect(buildStyleLibrary(await fixture({ notice: false }))).rejects.toThrow('Missing reference file: licenses/open.txt');
    await expect(buildStyleLibrary(await fixture({ locks: false }))).rejects.toThrow('Missing reference file: open-style/locks.json');
  });

  it('bundle 來源必須附授權通知；風格庫拒絕未知來源與策略不符的鎖色', async () => {
    const catalog = JSON.parse(await readFile(new URL('catalog.json', referencesRoot), 'utf8'));
    const source = catalog.sources.find(({ id }: { id: string }) => id === 'awesome-design-md');
    delete source.notice;
    expect(() => parseReferenceCatalog(catalog)).toThrow(/license notice/);
    const library = JSON.parse(JSON.stringify(await buildStyleLibrary()));
    expect(() => parseStyleLibrary({ ...library, sources: [] })).toThrow(/Unknown source/);
    const locked = library.styles.find(({ versions }: { versions: { accentStrategy: string }[] }) => versions[0].accentStrategy === 'lock');
    delete locked.versions[0].locks.accent;
    expect(() => parseStyleLibrary(library)).toThrow(/accentStrategy/);
  });
});
