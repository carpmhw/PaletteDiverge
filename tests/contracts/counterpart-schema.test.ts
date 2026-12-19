import { describe, expect, it } from 'vitest';
import { canonicalJson, explore, exploreThemes } from '../../packages/color-engine/src/index.ts';
import {
  counterpartFeatures, parseCounterpartReport, parseCounterpartRequest,
} from '../../packages/palette-schema/src/counterpart.ts';

const [palette] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1, candidates: 64 }).palettes;
const paired = exploreThemes({ schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', count: 1, candidates: 64 });
if (!('pairs' in paired)) throw new Error('Expected dual themes.');
const [pair] = paired.pairs;
const json = (value: unknown) => JSON.parse(canonicalJson(value));

describe('推薦請求 v1', () => {
  it('單色票自動以自身模式為保留側，補齊預設並沿用來源 seed', () => {
    const request = parseCounterpartRequest({ schemaVersion: 1, source: json(palette) });
    expect(request).toMatchObject({
      keep: 'dark', strategy: 'brand', seed: palette.seed, candidates: 512, count: 6, minDistance: 0.06,
    });
    expect(parseCounterpartRequest({ schemaVersion: 1, source: json(palette), keep: 'dark', strategy: 'strict', seed: 'other' }))
      .toMatchObject({ keep: 'dark', strategy: 'strict', seed: 'other' });
  });

  it('配對必須指明保留側，保留側的 seed 為預設', () => {
    expect(() => parseCounterpartRequest({ schemaVersion: 1, source: json(pair) })).toThrow(/Choose the side to keep/);
    expect(parseCounterpartRequest({ schemaVersion: 1, source: json(pair), keep: 'light' })).toMatchObject({ keep: 'light', seed: pair.light.seed });
  });

  it('拒絕與單色票模式矛盾的保留側、未知策略、未知欄位與超界數值', () => {
    const base = { schemaVersion: 1, source: json(palette) };
    expect(() => parseCounterpartRequest({ ...base, keep: 'light' })).toThrow(/does not match the palette mode dark/);
    expect(() => parseCounterpartRequest({ ...base, strategy: 'closest' })).toThrow(/strategy/);
    expect(() => parseCounterpartRequest({ ...base, mode: 'both' })).toThrow(/mode/);
    expect(() => parseCounterpartRequest({ ...base, schemaVersion: 2 })).toThrow(/schemaVersion/);
    for (const [field, value] of [['count', 0], ['count', 33], ['candidates', 4097], ['minDistance', -0.1], ['count', 1.5]] as const) {
      expect(() => parseCounterpartRequest({ ...base, [field]: value })).toThrow(new RegExp(field));
    }
    expect(() => parseCounterpartRequest({ ...base, source: { ...json(palette), mode: 'both' } })).toThrow();
    expect(() => parseCounterpartRequest({ schemaVersion: 1 })).toThrow(/source/);
  });
});

describe('推薦報告 v1', () => {
  const entry = {
    rank: 1, pairId: pair.pairId, dark: { id: pair.dark.id, tokenHash: pair.dark.tokenHash },
    light: { id: pair.light.id, tokenHash: pair.light.tokenHash }, score: 87.5, evaluated: 1,
    features: { accentHue: { source: 270, target: 268, deviation: 0.0111, weight: 30, unit: 'degrees' } },
    skipped: { accentRelation: 'neutral' },
  };
  const report = {
    schemaVersion: 1, engineVersion: '4.13.0', strategy: 'brand', keep: 'dark', target: 'light',
    weights: Object.fromEntries(counterpartFeatures.map((feature) => [feature, 10])),
    source: { id: pair.dark.id, mode: 'dark', tokenHash: pair.dark.tokenHash, seed: pair.dark.seed, engineVersion: pair.dark.engineVersion },
    settings: { seed: '20261205', candidates: 512, count: 6, minDistance: 0.06, excluded: 0 },
    results: [entry],
    diagnostics: pair.diagnostics.light,
  };

  it('接受有效報告，分數可為 null 表示未評分', () => {
    expect(parseCounterpartReport(report)).toEqual(report);
    expect(parseCounterpartReport({ ...report, results: [{ ...entry, score: null, evaluated: 0, features: {} }] }).results[0].score).toBeNull();
  });

  it('拒絕未知特徵、超界分數或偏差、與保留側相同的目標模式', () => {
    expect(() => parseCounterpartReport({ ...report, results: [{ ...entry, features: { hue: entry.features.accentHue } }] })).toThrow();
    expect(() => parseCounterpartReport({ ...report, results: [{ ...entry, score: 101 }] })).toThrow(/score/);
    expect(() => parseCounterpartReport({ ...report, results: [{ ...entry, features: { accentHue: { ...entry.features.accentHue, deviation: 1.2 } } }] })).toThrow();
    expect(() => parseCounterpartReport({ ...report, target: 'dark' })).toThrow(/opposite/);
    expect(() => parseCounterpartReport({ ...report, results: [{ ...entry, score: 50, evaluated: 0 }] })).toThrow(/evaluated/);
  });
});
