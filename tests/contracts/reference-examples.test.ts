import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { explore } from '../../packages/color-engine/src/index.ts';
import { parseAnchorsFile } from '../../packages/palette-schema/src/index.ts';

const references = new URL('../../examples/references/', import.meta.url);
const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(new URL(path, references), 'utf8'));
type Entry = { id: string; mode: 'dark' | 'light'; count: number; anchors: boolean };
const index = await json('index.json') as { seed: string; references: Entry[] };

// 範例宣稱的組數要真的生得出來；引擎改變而範例不再合格時，這裡會先失敗。
describe('風格參考範例可直接生成', () => {
  it('索引列出 10 組，鎖色存在，參考色為附出處的色彩資料集', async () => {
    expect(index.references).toHaveLength(10);
    for (const { id, anchors } of index.references) {
      expect(Object.keys(await json(`${id}/locks.json`) as object).length).toBeGreaterThan(0);
      if (!anchors) continue;
      const dataset = await json(`${id}/anchors.json`);
      expect(parseAnchorsFile(dataset)).toHaveLength(1);
      expect(dataset).toMatchObject({ source: '社群整理的科技產品設計語言圖鑑（強調色）', license: '未標示' });
    }
  });

  it.each(index.references)('$id 以 README 的指令生成宣稱的組數並保留鎖色', async ({ id, mode, count, anchors }) => {
    const locks = await json(`${id}/locks.json`) as Record<string, string>;
    const result = explore({ schemaVersion: 1, mode, seed: index.seed, count, locks,
      anchors: anchors ? parseAnchorsFile(await json(`${id}/anchors.json`)) : undefined });
    expect(result.palettes).toHaveLength(count);
    for (const palette of result.palettes) {
      for (const [role, hex] of Object.entries(locks)) expect(palette.tokens[role as keyof typeof palette.tokens].hex).toBe(hex);
    }
  });
});
