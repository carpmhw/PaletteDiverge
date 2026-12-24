import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractImagePaletteFile } from '../../apps/cli/src/image.ts';
import { auditProjectCss, importPalette, importThemePair } from '../../packages/color-engine/src/index.ts';
import { exportMappedCss } from '../../packages/palette-export/src/index.ts';
import { hexSchema, historySchema, parseCssMapping, parseIntegrationProfile } from '../../packages/palette-schema/src/index.ts';

const examples = new URL('../../examples/explorer/', import.meta.url);
const json = async (name: string): Promise<unknown> => JSON.parse(await readFile(new URL(name, examples), 'utf8'));

// 範例檔是給 clone 儲存庫的人與 Agent 直接載入的；schema 改變而範例未更新時，這裡會先失敗。
describe('Explorer 範例檔可被各工具讀取', () => {
  it('色票與雙主題配對可匯入', async () => {
    expect(importPalette(await json('palette.json')).mode).toBe('dark');
    const pair = importThemePair(await json('theme-pair.json'));
    expect([pair.dark.mode, pair.light.mode]).toEqual(['dark', 'light']);
  });

  it('專案設定與 CSS 映射可解析，映射可套用到範例色票', async () => {
    const profile = parseIntegrationProfile(await json('project.json'));
    expect(Object.keys(profile.modes).sort()).toEqual(['dark', 'light']);
    const mapping = parseCssMapping(await json('mapping.json'));
    const pair = importThemePair(await json('theme-pair.json'));
    for (const palette of [importPalette(await json('palette.json')), pair.dark, pair.light]) {
      expect(exportMappedCss(palette, mapping).css).toContain(`[data-theme="${palette.mode}"]`);
    }
  });

  it('色彩資料集符合 Explorer 的限制', async () => {
    expect((await stat(new URL('color-dataset.json', examples))).size).toBeLessThanOrEqual(64 * 1024);
    const dataset = await json('color-dataset.json') as { colors: unknown[]; source: unknown; license: unknown };
    expect(dataset.colors.length).toBeGreaterThanOrEqual(1);
    expect(dataset.colors.length).toBeLessThanOrEqual(32);
    expect(hexSchema.array().parse(dataset.colors).every((color) => color.length === 7)).toBe(true);
    expect(typeof dataset.source).toBe('string');
    expect(typeof dataset.license).toBe('string');
  });

  it('歷史紀錄可匯入，且包含接受與拒絕各一筆', async () => {
    const history = historySchema.parse(await json('history.json'));
    expect(history.entries.map(({ status }) => status).sort()).toEqual(['accepted', 'rejected']);
  });

  it('既有網站 CSS 與審閱清單相符，健檢列出兩個已知失敗', async () => {
    const report = auditProjectCss(await readFile(new URL('site.css', examples)), await json('site-review.json'));
    expect(report.summary).toMatchObject({ outcome: 'failed', failed: 2 });
    expect(report.sides.light!.similar).toMatchObject([{ left: { name: '--surface' }, right: { name: '--card-tint' } }]);
  });

  it('取色圖片可取出 4 組參考色', async () => {
    const result = await extractImagePaletteFile(fileURLToPath(new URL('inspiration.png', examples)), { count: 4, seed: '20261205' });
    expect(result.anchors).toEqual(['#284760', '#f2bd73', '#3f8f6b', '#c2553d']);
  });
});
