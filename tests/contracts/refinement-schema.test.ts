import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { canonicalJson, explore, exploreThemes, importPalette, importThemePair } from '../../packages/color-engine/src/index.ts';
import { historySchema, tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { ThemePair } from '../../packages/palette-schema/src/index.ts';
import { parseRefinementRequest, refinementGroups, refinementTextRoles } from '../../packages/palette-schema/src/refinement.ts';

const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
const example = async (name: string) => JSON.parse(await readFile(new URL(`../../examples/explorer/${name}`, import.meta.url), 'utf8')) as unknown;
const dark = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes[0]);
const { pairs: [pair] } = json(exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 })) as { pairs: ThemePair[] };
const base = { schemaVersion: 1, source: dark, roles: ['surface', 'background'], action: { kind: 'regenerate' } };

describe('精修請求 v1', () => {
  it('單側：補齊目標側、seed 與預算，角色去重並依固定順序排列，讓選取順序不影響結果', () => {
    expect(parseRefinementRequest({ ...base, roles: ['surface', 'background', 'surface'] })).toEqual({
      ...base, target: 'dark', roles: ['background', 'surface'], locks: [], seed: '20261205', candidates: 512, count: 6, minDistance: 0.04,
    });
  });

  it('雙側：必須指明要調整哪一側，seed 取自該側', () => {
    expect(() => parseRefinementRequest({ ...base, source: pair })).toThrow(/target/);
    const source = { ...pair, light: { ...pair.light, seed: 'light-seed' } };
    expect(parseRefinementRequest({ ...base, source, target: 'light' })).toMatchObject({ target: 'light', seed: 'light-seed' });
    expect(() => parseRefinementRequest({ ...base, target: 'light' })).toThrow(/does not match/);
  });

  it('只保留選取範圍內的鎖定；全數鎖定時沒有可動角色，直接拒絕', () => {
    expect(parseRefinementRequest({ ...base, locks: ['text', 'surface'] }).locks).toEqual(['surface']);
    expect(() => parseRefinementRequest({ ...base, locks: ['surface', 'background'] })).toThrow(/Every selected role is locked/);
  });

  it.each([
    ['未知角色', { roles: ['background', 'accentText'] }],
    ['未知鎖定角色', { locks: ['navText'] }],
    ['沒有角色', { roles: [] }],
    ['未知動作', { action: { kind: 'invert' } }],
    ['重生不接受微調參數', { action: { kind: 'regenerate', lightness: 0.1 } }],
    ['微調沒有任何增量', { action: { kind: 'adjust', lightness: 0 } }],
    ['微調超出範圍', { action: { kind: 'adjust', temperature: 200 } }],
    ['修正文字只接受文字角色', { action: { kind: 'repair-text' }, roles: ['text', 'surfaceHover'] }],
    ['預算超出範圍', { candidates: 4097 }],
    ['未知欄位', { mode: 'dark' }],
    ['未知版本', { schemaVersion: 2 }],
  ])('拒絕%s', (_, change) => {
    expect(() => parseRefinementRequest({ ...base, ...change })).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('微調省略的增量視為 0', () => {
    expect(parseRefinementRequest({ ...base, action: { kind: 'adjust', chroma: -0.02 } }).action)
      .toEqual({ kind: 'adjust', lightness: 0, chroma: -0.02, temperature: 0 });
  });

  it('群組互不重疊並涵蓋全部角色；可修正的文字角色都在群組內', () => {
    const grouped = Object.values(refinementGroups).flat();
    expect([...grouped].sort()).toEqual([...tokenRoles].sort());
    expect(grouped).toEqual(expect.arrayContaining([...refinementTextRoles]));
  });

  it('既有 palette、pair 與 history 金樣仍可讀，並可直接作為精修來源', async () => {
    const palette = importPalette(await example('palette.json'));
    const theme = importThemePair(await example('theme-pair.json'));
    expect(historySchema.parse(await example('history.json')).entries.length).toBeGreaterThan(0);
    expect(parseRefinementRequest({ ...base, source: json(palette) }).source).toEqual(json(palette));
    expect(parseRefinementRequest({ ...base, source: json(theme), target: 'dark' }).source).toEqual(json(theme));
  });
});
