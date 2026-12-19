import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildPalette, canonicalJson, counterpartMatch, counterpartWeights, distance, explore, exploreThemes, findCounterpartEvidence, importThemePair,
  recommendCounterparts, rejectedFingerprints, restorePalette, selectCounterparts, updateThemePair, verifyCounterpartSource,
} from '../../packages/color-engine/src/index.ts';
import { mapToGamut, tokenFromHex } from '../../packages/color-engine/src/generation.ts';
import { parseCounterpartReport, parseCounterpartRequest } from '../../packages/palette-schema/src/counterpart.ts';
import { historySchema } from '../../packages/palette-schema/src/index.ts';
import type { Palette } from '../../packages/palette-schema/src/index.ts';

const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
// 第七組：一般探索 seed 20261205（預設 12 組）的第 7 組，深淺各一。
const seventh = (mode: 'dark' | 'light') => json(explore({ schemaVersion: 1, mode, seed: '20261205' }).palettes[6]);
const dark7 = seventh('dark');
const request = (source: unknown, extra: object = {}) => parseCounterpartRequest({ schemaVersion: 1, source, ...extra });
// 改一個角色的 HEX 但保留檔案中的舊 ID、雜湊與對比結果，模擬手動編輯或過期的通過旗標。
const edited = (palette: Palette, role: keyof Palette['tokens'], hex: string): Palette => ({
  ...palette, tokens: { ...palette.tokens, [role]: tokenFromHex(hex) },
});

const light7 = seventh('light');
const hueOf = (palette: Palette) => Number(palette.tokens.accent.oklch.slice(6, -1).split(' ')[2]);
const arc = (left: number, right: number) => Math.min(Math.abs(left - right) % 360, 360 - (Math.abs(left - right) % 360));

describe('三種策略只為相反模式取樣', () => {
  it.each(['dark', 'light'] as const)('%s 缺背景仍以表面合成主色及量測邊框', (mode) => {
    const colors = { surface: '#ffffff', accent: '#ff000080', borderSubtle: '#000000' };
    const target = { mode: mode === 'dark' ? 'light' as const : 'dark' as const, colors: { ...colors, background: '#000000' } };
    const result = counterpartMatch('brand', { mode, colors }, target);
    expect(result.features.accentHue?.deviation).toBe(0);
    expect(result.features.borderStrength?.deviation).toBe(0);
    expect(result.skipped).toMatchObject({ backgroundTemperature: 'missing', surfaceLayering: 'missing' });
    const bare = counterpartMatch('brand', { mode, colors: { accent: colors.accent } }, target);
    expect(bare.features.accentHue).toBeDefined();
    expect(bare.skipped.borderStrength).toBe('missing');
  });

  it.each(['brand', 'strict', 'similar'])('%s 修改報告權重不影響同程序重跑', (strategy) => {
    const source = strategy === 'strict'
      ? explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', locks: { accent: '#3f6fe6' } }).palettes[6] : dark7;
    const input = { schemaVersion: 1, source, strategy };
    const first = recommendCounterparts(input);
    const baseline = json(first);
    expect(first.pairs).toHaveLength(6);
    if (strategy === 'brand') expect(first.pairs[0].light.tokens.accent.hex).toBe('#006287');
    first.report.weights.textContrast = 1000;
    const replay = recommendCounterparts(input);
    expect(replay.report.weights).toEqual(baseline.report.weights);
    expect(json(replay)).toEqual(baseline);
  });

  it.each(['dark', 'light'] as const)('只改 %s 色碼而未更新識別也會撤下評分', (side) => {
    const { pairs: [pair], report } = recommendCounterparts({ schemaVersion: 1, source: dark7 });
    pair[side].tokens.accent.hex = '#123456';
    expect(findCounterpartEvidence(pair, report)).toBeUndefined();
  });

  it.each([['dark', dark7], ['light', light7]] as const)('固定%s第七組：品牌一致與相似風格皆足額，每組含同一來源與相反模式候選', (keep, source) => {
    const target = keep === 'dark' ? 'light' : 'dark';
    for (const strategy of ['brand', 'similar'] as const) {
      const result = recommendCounterparts({ schemaVersion: 1, source, strategy });
      expect(result.pairs).toHaveLength(6);
      expect(result.report).toMatchObject({ strategy, keep, target });
      for (const pair of result.pairs) {
        expect(pair[keep].id).toBe(source.id);
        expect(pair[keep].tokens).toEqual(source.tokens);
        expect(pair[target].mode).toBe(target);
        expect(pair[target].seed).toBe(source.seed);
        expect(pair.strategy).toBe('paired');
        expect(pair.anchors).toEqual(strategy === 'brand' ? [source.tokens.accent.hex] : []);
      }
      expect(canonicalJson(recommendCounterparts({ schemaVersion: 1, source, strategy }))).toBe(canonicalJson(result));
    }
    // 品牌一致由原主色引導色相：新側主色與來源色相相近。
    for (const pair of recommendCounterparts({ schemaVersion: 1, source }).pairs) {
      expect(arc(hueOf(pair[target]), hueOf(source))).toBeLessThan(20);
    }
  });

  it.each([['dark', dark7], ['light', light7]] as const)('固定%s第七組的嚴格策略零結果：不降級、說明失敗色對與替代策略', (_, source) => {
    const result = recommendCounterparts({ schemaVersion: 1, source, strategy: 'strict' });
    expect(result.pairs).toEqual([]);
    expect(result.report.results).toEqual([]);
    const target = result.report.target;
    expect(result.diagnostics[target]).toMatchObject({ requested: 6, returned: 0 });
    expect(result.diagnostics[target].warnings.join(' ')).toMatch(/Frequent contrast failures: .*accent/);
    expect(result.diagnostics[target].warnings.join(' ')).toContain(`Strict keeps accent ${source.tokens.accent.hex} unchanged`);
  });

  it.each(['dark', 'light'] as const)('嚴格策略在%s來源可行時，新側主色等於原 HEX', (mode) => {
    const source = json(explore({ schemaVersion: 1, mode, seed: '20261205', locks: { accent: '#3f6fe6' } }).palettes[6]);
    const result = recommendCounterparts({ schemaVersion: 1, source, strategy: 'strict' });
    expect(result.pairs).toHaveLength(6);
    for (const pair of result.pairs) {
      expect(pair.dark.tokens.accent.hex).toBe('#3f6fe6');
      expect(pair.light.tokens.accent.hex).toBe('#3f6fe6');
    }
    expect(result.diagnostics[result.report.keep].warnings[0]).toMatch(/revalidated, not regenerated/);
  });
});

describe('跨模式偏差與有效權重', () => {
  const oklch = (l: number, c: number, h: number) => mapToGamut({ mode: 'oklch', l, c, h }).hex;
  const darkBase = { background: oklch(0.2, 0.03, 250), surface: oklch(0.25, 0.03, 250), text: '#f0f0f0', borderSubtle: oklch(0.32, 0.03, 250) };
  const lightBase = { background: oklch(0.96, 0.03, 250), surface: oklch(0.91, 0.03, 250), text: '#202020', borderSubtle: oklch(0.84, 0.03, 250) };
  const match = (strategy: 'brand' | 'similar', source: object, target: object) =>
    counterpartMatch(strategy, { mode: 'dark', colors: { ...darkBase, ...source } }, { mode: 'light', colors: { ...lightBase, ...target } });

  it('色相取跨越 0° 的最短弧', () => {
    const { features } = match('brand', { accent: oklch(0.6, 0.15, 355) }, { accent: oklch(0.5, 0.15, 5) });
    expect(features.accentHue!.unit).toBe('degrees');
    expect(features.accentHue!.source).toBeGreaterThan(340);
    expect(features.accentHue!.target).toBeLessThan(20);
    expect(features.accentHue!.deviation).toBeCloseTo(arc(features.accentHue!.source, features.accentHue!.target) / 180, 10);
    expect(features.accentHue!.deviation).toBeLessThan(0.15);
  });

  it('近中性色不取色相：主色改比彩度差，主次關係標為 neutral', () => {
    const { features, skipped } = match('brand', { accent: '#808080', accentSecondary: oklch(0.7, 0.12, 120) },
      { accent: oklch(0.5, 0.15, 30), accentSecondary: oklch(0.5, 0.12, 120) });
    expect(features.accentHue).toMatchObject({ unit: 'chroma' });
    expect(features.accentHue!.source).toBeLessThan(0.02);
    expect(features.accentHue!.deviation).toBeCloseTo(Math.abs(features.accentHue!.source - features.accentHue!.target) / 0.4, 10);
    expect(skipped.accentRelation).toBe('neutral');
    expect(features.accentRelation).toBeUndefined();
  });

  it('透明色依實際表面合成後比較', () => {
    const surface = darkBase.surface;
    // 50% 紅色疊在表面上的 sRGB 結果（與預覽相同的線性混合）。
    const composite = `#${[1, 3, 5].map((at, index) => Math.round(Number.parseInt(surface.slice(at, at + 2), 16) / 2 + (index === 0 ? 255 : 0) / 2)
      .toString(16).padStart(2, '0')).join('')}`;
    const { features } = counterpartMatch('brand', { mode: 'dark', colors: { ...darkBase, accent: '#ff000080' } },
      { mode: 'dark', colors: { ...darkBase, accent: composite } });
    expect(features.accentHue!.deviation).toBeLessThan(0.01);
    expect(Math.abs(features.accentHue!.source - features.accentHue!.target)).toBeLessThan(2);
  });

  it('表面層次只比明度差的絕對值，容許深淺方向翻轉', () => {
    const { features } = match('brand', {}, {});
    expect(features.surfaceLayering!.unit).toBe('lightness');
    expect(features.surfaceLayering!.source).toBeCloseTo(features.surfaceLayering!.target, 1);
    expect(features.surfaceLayering!.deviation).toBeLessThan(0.02);
  });

  it('缺值明示並排除權重，無可比項時分數為 null', () => {
    const partial = counterpartMatch('brand', { mode: 'dark', colors: { accent: '#3366ff' } }, { mode: 'light', colors: { accent: '#3355dd' } });
    expect(partial.evaluated).toBe(1);
    expect(partial.skipped).toMatchObject({ backgroundTemperature: 'missing', surfaceLayering: 'missing', accentRelation: 'missing', textContrast: 'missing', borderStrength: 'missing' });
    expect(partial.score).toBeCloseTo(100 * (1 - partial.features.accentHue!.deviation), 10);
    expect(counterpartMatch('brand', { mode: 'dark', colors: {} }, { mode: 'light', colors: {} })).toMatchObject({ score: null, evaluated: 0 });
  });

  it('分數為有效權重的加權平均，策略只改權重', () => {
    const source = { accent: oklch(0.65, 0.15, 260), accentSecondary: oklch(0.7, 0.1, 140) };
    const target = { accent: oklch(0.45, 0.15, 300), accentSecondary: oklch(0.45, 0.1, 140) };
    for (const strategy of ['brand', 'similar'] as const) {
      const { features, score } = match(strategy, source, target);
      const entries = Object.entries(features);
      expect(entries).toHaveLength(6);
      for (const [feature, { weight }] of entries) expect(weight).toBe(counterpartWeights[strategy][feature as keyof typeof features]);
      const total = entries.reduce((sum, [, { weight }]) => sum + weight, 0);
      expect(score).toBeCloseTo(100 * (1 - entries.reduce((sum, [, { weight, deviation }]) => sum + weight * deviation, 0) / total), 10);
    }
    expect(match('brand', source, target).score).toBeLessThan(match('similar', source, target).score!);
  });

  it('同分保留取樣原序、未評分排最後，每輪剔除距離不足者', () => {
    const palettes = explore({ schemaVersion: 1, mode: 'light', seed: '20261205', count: 4, candidates: 128 }).palettes;
    const candidates = [90, null, 90, 95].map((score, index) => ({ palette: palettes[index], match: { score }, index }));
    expect(selectCounterparts(candidates, 4, 0.06).selected.map(({ index }) => index)).toEqual([3, 0, 2, 1]);
    const duplicated = [...candidates, { palette: palettes[3], match: { score: 94 }, index: 4 }];
    const { selected, rejectedBySelection } = selectCounterparts(duplicated, 5, 0.06);
    expect(selected.map(({ index }) => index)).toEqual([3, 0, 2, 1]);
    expect(rejectedBySelection).toBe(1);
    expect(selectCounterparts(duplicated, 2, 0.06).selected.map(({ index }) => index)).toEqual([3, 0]);
  });
});

describe('逐輪新側距離、排除與不足原因', () => {
  it('相同來源仍得多組：距離只比新側，彼此不低於門檻', () => {
    const { pairs } = recommendCounterparts({ schemaVersion: 1, source: dark7 });
    expect(pairs).toHaveLength(6);
    for (const [index, left] of pairs.entries()) {
      for (const right of pairs.slice(index + 1)) {
        expect(distance(left.dark.fingerprint, right.dark.fingerprint)).toBe(0);
        expect(distance(left.light.fingerprint, right.light.fingerprint)).toBeGreaterThanOrEqual(0.06);
      }
    }
  });

  it('歷史排除只作用於新側模式；來源模式的排除不影響結果', () => {
    const base = recommendCounterparts({ schemaVersion: 1, source: dark7 });
    const sameMode = recommendCounterparts({ schemaVersion: 1, source: dark7, exclude: [dark7.fingerprint] });
    expect(sameMode.pairs.map(({ pairId }) => pairId)).toEqual(base.pairs.map(({ pairId }) => pairId));
    expect(sameMode.report.settings.excluded).toBe(0);
    const first = base.pairs[0].light;
    const excluded = recommendCounterparts({ schemaVersion: 1, source: dark7, exclude: [dark7.fingerprint, first.fingerprint] });
    expect(excluded.report.settings.excluded).toBe(1);
    expect(excluded.pairs.map(({ light }) => light.id)).not.toContain(first.id);
    for (const { light } of excluded.pairs) expect(distance(light.fingerprint, first.fingerprint)).toBeGreaterThanOrEqual(0.06);
    expect(excluded.diagnostics.light.rejectedSimilarity).toBeGreaterThan(base.diagnostics.light.rejectedSimilarity);
  });

  it('專案限制只淘汰新側候選並記錄失敗規則', () => {
    const integration = { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0.08 } } } };
    const result = recommendCounterparts({ schemaVersion: 1, source: dark7, integration });
    expect(result.integration!.diagnostics.light).toMatchObject({ status: 'checked', failures: [{ id: 'maxChroma.accent' }] });
    for (const entry of result.integration!.palettes.filter(({ mode }) => mode === 'light')) expect(entry.checks.every(({ pass }) => pass)).toBe(true);
    expect(result.report.settings.profileHash).toMatch(/^[\da-f]{64}$/);
  });

  it('不足時分辨對比淘汰與距離淘汰，保留合格部分', () => {
    const budget = recommendCounterparts({ schemaVersion: 1, source: dark7, candidates: 3 });
    expect(budget.pairs.length).toBeLessThan(6);
    expect(budget.diagnostics.light.warnings[0]).toMatch(/^Returned \d\/6 counterparts within the candidate budget\./);
    const spread = recommendCounterparts({ schemaVersion: 1, source: dark7, minDistance: 10, candidates: 64 });
    expect(spread.pairs).toHaveLength(1);
    expect(spread.diagnostics.light.rejectedSimilarity).toBe(spread.diagnostics.light.valid - 1);
    expect(spread.report.results).toHaveLength(1);
  });
});

describe('凍結的權重與金樣', () => {
  // 第七組雙向，加上近中性主色與極端主色來源；權重或取樣改變時須先同步 design.md 再重寫此金樣。
  const golden = JSON.parse(readFileSync(new URL('../fixtures/counterpart-golden.json', import.meta.url), 'utf8')) as {
    weights: typeof counterpartWeights;
    cases: Record<string, { request: object; index: number; sourceTokenHash: string;
      strategies: Record<'brand' | 'strict' | 'similar', { target: string; score: number; evaluated: number; skipped: object }[]> }>;
  };

  it('權重與 v1 設計表一致', () => {
    expect(counterpartWeights).toEqual(golden.weights);
  });

  it.each(Object.entries(golden.cases))('%s 三種策略的新側、分數與順序符合金樣', (_, { request, index, sourceTokenHash, strategies }) => {
    const source = explore(request).palettes[index];
    expect(source.tokenHash).toBe(sourceTokenHash);
    for (const [strategy, expected] of Object.entries(strategies)) {
      const { pairs, report } = recommendCounterparts({ schemaVersion: 1, source, strategy });
      expect(report.results.map(({ score, evaluated, skipped }, rank) => ({
        target: pairs[rank][report.target].tokenHash, score: Number(score!.toFixed(6)), evaluated, skipped,
      }))).toEqual(expected);
    }
  });
});

describe('完整配對與獨立推薦依據', () => {
  const result = recommendCounterparts({ schemaVersion: 1, source: dark7 });

  it('推薦配對符合既有 ThemePair v1，可匯入重建出相同 pairId 與兩側識別', () => {
    expect(parseCounterpartReport(json(result.report))).toEqual(result.report);
    for (const pair of result.pairs) {
      const imported = importThemePair(json(pair));
      expect(imported).toEqual(pair);
      expect(pair.pairId).toBe(updateThemePair(pair, pair.dark, pair.light).pairId);
      expect(findCounterpartEvidence(imported, result.report)).toMatchObject({ pairId: pair.pairId });
    }
    expect(new Set(result.pairs.map(({ pairId }) => pairId)).size).toBe(6);
  });

  it('從既有配對推薦時不覆寫原配對，舊配對匯入後 pairId 不變', () => {
    const paired = exploreThemes({ schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', count: 1, candidates: 128 });
    if (!('pairs' in paired)) throw new Error('Expected dual themes.');
    const [original] = json(paired.pairs);
    const snapshot = canonicalJson(original);
    const recommended = recommendCounterparts({ schemaVersion: 1, source: original, keep: 'dark', count: 3 });
    expect(canonicalJson(original)).toBe(snapshot);
    expect(importThemePair(original).pairId).toBe(original.pairId);
    for (const pair of recommended.pairs) expect(pair.dark.id).toBe(original.dark.id);
  });

  it('可寫入歷史並交換，拒絕時兩側指紋各自回到自己的模式', () => {
    const entries = result.pairs.map((theme, index) => ({ id: `00000000-0000-4000-8000-00000000000${index}`, createdAt: '2026-12-19T00:00:00.000Z', status: 'rejected' as const, theme: json(theme) }));
    const history = historySchema.parse({ schemaVersion: 1, entries });
    const fingerprints = rejectedFingerprints(history);
    expect(fingerprints.filter(({ mode }) => mode === 'light').map(({ id }) => id)).toEqual(result.pairs.map(({ light }) => light.id));
    const again = recommendCounterparts({ schemaVersion: 1, source: dark7, exclude: fingerprints });
    expect(again.pairs.some(({ light }) => result.pairs.some((pair) => pair.light.id === light.id))).toBe(false);
  });

  it('任一側編輯後分數失效，不再引用推薦依據', () => {
    const [pair] = result.pairs;
    const light = restorePalette({ ...pair.light, tokens: { ...pair.light.tokens, chart1: tokenFromHex('#123456') } });
    const changed = updateThemePair(pair, pair.dark, light);
    expect(findCounterpartEvidence(changed, result.report)).toBeUndefined();
    expect(findCounterpartEvidence({ ...pair, light: { ...light, mode: 'light' as const } }, result.report)).toBeUndefined();
  });
});

describe('固定來源並依 HEX 重驗', () => {
  it('合格來源原樣保留 ID、雜湊與來源引擎版本', () => {
    const { kept } = verifyCounterpartSource(request(dark7));
    expect(kept.id).toBe(dark7.id);
    expect(kept.tokenHash).toBe(dark7.tokenHash);
    const legacy = json(buildPalette(dark7, dark7.tokens, undefined, '1.0.0'));
    const restored = verifyCounterpartSource(request(legacy)).kept;
    expect(restored.engineVersion).toBe('1.0.0');
    expect(restored.id).toBe(legacy.id);
    expect(restored.id).toMatch(/^dark-1\.0\.0-/);
  });

  it('手動編輯後以新色值重建識別，不沿用檔案中的舊 ID', () => {
    const changed = edited(dark7, 'chart1', '#ff8800');
    const { kept } = verifyCounterpartSource(request(changed));
    expect(kept.id).not.toBe(dark7.id);
    expect(kept.tokens.chart1.hex).toBe('#ff8800');
  });

  it('檔案標為通過但實際色值不合格時停止，列出失敗色對，不產生配對', () => {
    const stale = edited(dark7, 'text', dark7.tokens.background.hex);
    expect(stale.contrast.every(({ pass }) => pass)).toBe(true);
    expect(() => recommendCounterparts({ schemaVersion: 1, source: stale })).toThrow(/text \/ background \(default\) 1\.00 < 4\.5/);
    try {
      recommendCounterparts({ schemaVersion: 1, source: stale });
    } catch (error) {
      expect((error as { code: string }).code).toBe('VALIDATION_FAILED');
    }
  });

  it('專案設定只檢查涵蓋的模式：保留側不合格就停止，未涵蓋的一側標為不適用', () => {
    const failing = { schemaVersion: 1, modes: { dark: { maxChroma: { accent: 0.01 } } } };
    expect(() => request(dark7, { integration: failing })).not.toThrow();
    expect(() => recommendCounterparts({ schemaVersion: 1, source: dark7, integration: failing, count: 1 })).toThrow(/maxChroma\.accent/);
    const lightOnly = { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0.4 } } } };
    const result = recommendCounterparts({ schemaVersion: 1, source: dark7, integration: lightOnly, count: 2, candidates: 128 });
    expect(verifyCounterpartSource(request(dark7, { integration: lightOnly })).project).toMatchObject({ status: 'not-applicable', checks: [] });
    expect(result.integration!.diagnostics).toMatchObject({ dark: { status: 'not-applicable' }, light: { status: 'checked' } });
    for (const pair of result.pairs) {
      const [dark, light] = [pair.dark, pair.light].map(({ id }) => result.integration!.palettes.find((entry) => entry.id === id)!);
      expect(dark.status).toBe('not-applicable');
      expect(light.status).toBe('checked');
    }
  });

  it('從配對指定保留側，另一側不被沿用', () => {
    const paired = exploreThemes({ schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', count: 1, candidates: 128 });
    if (!('pairs' in paired)) throw new Error('Expected dual themes.');
    const [pair] = json(paired.pairs);
    expect(verifyCounterpartSource(request(pair, { keep: 'light' })).kept.id).toBe(pair.light.id);
    const result = recommendCounterparts({ schemaVersion: 1, source: pair, keep: 'light', count: 2, candidates: 128 });
    for (const { light } of result.pairs) expect(light.id).toBe(pair.light.id);
  });
});
