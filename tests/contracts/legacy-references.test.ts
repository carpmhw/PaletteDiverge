import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadReferenceCatalog, referencesRoot, runRecipe } from '../../scripts/reference-catalog.ts';

type GoldenRecipe = {
  id: string; version: string; mode: string; path: string; count: number;
  locks: Record<string, string> | null; anchors: string[] | null;
  palettes: { tokenHash: string; tokens: Record<string, string> }[];
};
// 替換現行配方前凍結的舊十組：catalog 條目原樣、鎖色與參考色檔內容，以及 seed 20261211 的輸出。
const golden = JSON.parse(await readFile(new URL('../fixtures/legacy-reference-golden.json', import.meta.url), 'utf8')) as {
  seed: string; source: { id: string }; styles: { id: string }[]; recipes: GoldenRecipe[];
};
const legacy = await loadReferenceCatalog(referencesRoot, 'legacy-catalog.json');
const current = await loadReferenceCatalog();
const key = ({ id, version, mode }: { id: string; version: string; mode: string }) => `${id}/${version}/${mode}`;

describe('舊十組相容索引', () => {
  it('相容索引原樣保留舊來源與十組條目，只含未標示授權、不可打包的來源', () => {
    expect(legacy.catalog.sources).toEqual([golden.source]);
    expect(legacy.catalog.sources.every(({ distribution }) => distribution === undefined)).toBe(true);
    expect(legacy.catalog.styles).toEqual(golden.styles);
    expect(legacy.catalog.legacy).toBeUndefined();
  });

  it('相容索引出現可打包的來源時拒絕讀取', async () => {
    const root = await mkdtemp(join(tmpdir(), 'palette-legacy-'));
    const raw = JSON.parse(await readFile(new URL('legacy-catalog.json', referencesRoot), 'utf8'));
    raw.sources[0] = { ...raw.sources[0], distribution: 'bundle', notice: 'licenses/awesome-design-md.txt' };
    await writeFile(join(root, 'legacy-catalog.json'), JSON.stringify(raw));
    await expect(loadReferenceCatalog(pathToFileURL(`${root}/`), 'legacy-catalog.json')).rejects.toThrow('must not contain bundled sources');
  });

  it('原版與建議版的路徑、鎖色、參考色、組數與順序和凍結時相同', () => {
    expect(legacy.recipes.map(({ style, version }) => key({ id: style.id, version: version.version, mode: version.mode })))
      .toEqual(golden.recipes.map(key));
    for (const [index, recipe] of legacy.recipes.entries()) {
      const frozen = golden.recipes[index];
      expect(recipe.version.path).toBe(frozen.path);
      expect(recipe.version.count).toBe(frozen.count);
      expect(recipe.locks ?? null).toEqual(frozen.locks);
      expect(recipe.anchors ?? null).toEqual(frozen.anchors);
    }
  });

  it.each(golden.recipes.map((recipe) => ({ name: key(recipe), recipe })))('$name 以同引擎與參數重現 HEX、雜湊與順序', ({ recipe }) => {
    const found = legacy.recipes.find(({ style, version }) => key({ id: style.id, version: version.version, mode: version.mode }) === key(recipe))!;
    const { palettes } = runRecipe(found);
    expect(palettes.map(({ tokenHash, tokens }) => ({
      tokenHash, tokens: Object.fromEntries(Object.entries(tokens).map(([role, { hex }]) => [role, hex])),
    }))).toEqual(recipe.palettes);
  });

  it('現行索引列出被替換的十組並指向相容索引，兩份索引的同 ID 不共用路徑', () => {
    expect(current.catalog.legacy).toEqual({ catalog: 'legacy-catalog.json', replaced: golden.styles.map(({ id }) => id) });
    const legacyPaths = new Set(legacy.recipes.map(({ version }) => version.path));
    for (const id of current.catalog.legacy!.replaced) {
      expect(current.catalog.styles.some((style) => style.id === id)).toBe(true);
    }
    expect(current.recipes.some(({ version }) => legacyPaths.has(version.path))).toBe(false);
  });
});
