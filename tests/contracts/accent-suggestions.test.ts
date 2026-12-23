import { describe, expect, it } from 'vitest';
import {
  acceptAccentSuggestion, canonicalJson, distance, explore, importThemePair, inspectProjectPalette, recommendCounterparts, suggestAccents,
} from '../../packages/color-engine/src/index.ts';
import { mapToGamut, tokenFromHex } from '../../packages/color-engine/src/generation.ts';
import { parseCounterpartRequest } from '../../packages/palette-schema/src/counterpart.ts';
import { parseAccentSuggestions } from '../../packages/palette-schema/src/counterpart-diagnostics.ts';
import { integrationProfileSchema } from '../../packages/palette-schema/src/index.ts';
import type { Mode, Palette } from '../../packages/palette-schema/src/index.ts';

const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
// 由 token 的 oklch 字串取回座標，色差另以極座標展開計算，不借用搜尋內的比較函式。
const oklch = (hex: string) => {
  const [l, c, h] = tokenFromHex(hex).oklch.slice(6, -1).split(' ').map(Number);
  return { l, c, h };
};
const seventh = (mode: Mode) => json(explore({ schemaVersion: 1, mode, seed: '20261205' }).palettes[6]);
const dark7 = seventh('dark');
const light7 = seventh('light');
const locked = (accent: string, mode: Mode) => json(explore({ schemaVersion: 1, mode, seed: '20261205', locks: { accent } }).palettes[0]);
const request = (source: Palette, extra: object = {}) => parseCounterpartRequest({ schemaVersion: 1, source, strategy: 'strict', ...extra });
const difference = (left: string, right: string) => {
  const [a, b] = [left, right].map((hex) => {
    const { l, c, h } = oklch(hex);
    return [l, c * Math.cos(h * Math.PI / 180), c * Math.sin(h * Math.PI / 180)];
  });
  return Math.hypot(...a.map((value, index) => value - b[index]));
};
const hueGap = (left: string, right: string) => {
  const gap = Math.abs(oklch(left).h - oklch(right).h) % 360;
  return Math.min(gap, 360 - gap);
};

describe('主色明度替代搜尋', () => {
  it.each([[dark7, 'light', -1], [light7, 'dark', 1]] as const)('嚴格零結果的%#：另列合格配對，固定側與原主色不變', (source, target, direction) => {
    const before = canonicalJson(source);
    const { report, pairs } = suggestAccents(request(source));
    expect(canonicalJson(source)).toBe(before);
    expect(pairs).toHaveLength(6);
    expect(report).toMatchObject({ strategy: 'accent-lightness', original: source.tokens.accent.hex, search: { limit: 4096, stopped: 'filled' } });
    for (const [index, pair] of pairs.entries()) {
      const suggestion = report.suggestions[index];
      const accent = pair[target].tokens.accent.hex;
      expect(pair[source.mode].id).toBe(source.id);
      expect(pair[source.mode].tokens).toEqual(source.tokens);
      expect(pair[target].contrast.every(({ pass }) => pass)).toBe(true);
      expect(suggestion).toMatchObject({ rank: index + 1, pairId: pair.pairId, accent });
      expect(accent).not.toBe(source.tokens.accent.hex);
      expect(suggestion.colorDifference).toBeCloseTo(difference(accent, source.tokens.accent.hex), 6);
      expect(Math.sign(suggestion.lightnessChange)).toBe(direction);
      expect(hueGap(accent, source.tokens.accent.hex)).toBeLessThan(3);
      expect(suggestion.checks.length).toBeGreaterThan(0);
      for (const { ratio, required } of suggestion.checks) expect(ratio).toBeGreaterThanOrEqual(required);
      // 配對檔本身就標明是調色方案，單獨匯入或存入歷史仍看得出來。
      expect(pair.diagnostics[target].warnings.join(' ')).toContain(`Accent adjusted from ${source.tokens.accent.hex} to ${accent}`);
      expect(pair.diagnostics[target].warnings.join(' ')).toContain('not a strict result');
      expect(importThemePair(json(pair))).toEqual(pair);
    }
    expect(parseAccentSuggestions(json(report))).toEqual(json(report));
  });

  it('依色差、再依取樣序排序，新側彼此仍須達到距離門檻', () => {
    const { report, pairs } = suggestAccents(request(dark7, { count: 12, minDistance: 0.1 }));
    const order = report.suggestions.map(({ colorDifference, candidate }) => [colorDifference, candidate]);
    expect(order).toEqual([...order].sort(([a, i], [b, j]) => a - b || i - j));
    for (const [index, left] of pairs.entries()) {
      for (const right of pairs.slice(index + 1)) expect(distance(left.light.fingerprint, right.light.fingerprint)).toBeGreaterThanOrEqual(0.1);
    }
  });

  it('第一名是搜尋格點中最近的合格主色：更接近的格點改用嚴格鎖色都沒有結果', () => {
    const { report: { suggestions: [nearest], original } } = suggestAccents(request(light7));
    const base = oklch(original);
    const { l } = oklch(nearest.accent);
    // 以既有嚴格策略獨立驗證：原主色與建議值之間取三個明度，鎖定後都無法通過。
    for (const share of [0.25, 0.5, 0.9]) {
      const { hex } = mapToGamut({ mode: 'oklch', l: base.l + (l - base.l) * share, c: base.c, h: base.h });
      expect(explore({ schemaVersion: 1, mode: 'dark', seed: light7.seed, harmony: light7.harmony, locks: { accent: hex } }).palettes, hex).toEqual([]);
    }
  });

  it('相同輸入重跑結果完全相同', () => {
    expect(canonicalJson(suggestAccents(request(dark7)))).toBe(canonicalJson(suggestAccents(request(dark7))));
  });

  it('近中性主色只調明度並維持無彩', () => {
    const { report } = suggestAccents(request(locked('#fcfdff', 'dark')));
    expect(report.suggestions).toHaveLength(6);
    for (const { accent } of report.suggestions) expect(accent).toMatch(/^#([\da-f]{2})\1\1$/);
  });

  it('#rrggbbff 寫法視為同一個不透明主色，不把原色當成建議', () => {
    for (const accent of ['#3f6fe6', '#008cb5']) {
      const plain = suggestAccents(request(locked(accent, 'dark'))).report;
      const { report } = suggestAccents(request(locked(`${accent}ff`, 'dark')));
      expect(report.suggestions.map((entry) => entry.accent)).toEqual(plain.suggestions.map((entry) => entry.accent));
      expect(report.suggestions.map((entry) => entry.accent)).not.toContain(accent);
      expect(() => parseAccentSuggestions(json(report))).not.toThrow();
    }
  });

  it('飽和主色超出色域時降低彩度，仍保持色相', () => {
    const source = locked('#00ed64', 'dark');
    const { report: { suggestions } } = suggestAccents(request(source));
    expect(suggestions).toHaveLength(6);
    for (const { accent } of suggestions) {
      expect(oklch(accent).c).toBeLessThan(oklch('#00ed64').c);
      expect(hueGap(accent, '#00ed64')).toBeLessThan(5);
    }
  });

  it('總試算量不超過 4096，達到上限時保留已找到的部分並標明原因', () => {
    const { report, pairs } = suggestAccents(request(dark7, { minDistance: 10, candidates: 1000 }));
    expect(report.search).toMatchObject({ limit: 4096, trials: 4096, stopped: 'limit' });
    expect(pairs).toHaveLength(1);
  });

  it('整個明度範圍都不可行時說明無解，不放寬專案規則', () => {
    // 固定色上的固定文字不足 4.5，與主色無關，換任何明度都無法解決。
    const integration = integrationProfileSchema.parse({ schemaVersion: 1, modes: { light: { fixedColors: [
      { id: 'logo', hex: '#888888', on: ['surface'], minContrast: 3, textOn: { color: '#999999', minContrast: 4.5 } },
    ] } } });
    const { report, pairs } = suggestAccents(request(dark7, { integration }));
    expect(pairs).toEqual([]);
    expect(report.suggestions).toEqual([]);
    expect(report.search.stopped).toBe('range');
    expect(report.search.trials).toBeLessThan(4096);
    // 每個主色都被預檢證明無解，才可以說整個色相無解。
    expect(report.search.infeasible).toBe(report.search.accents);
  });

  it('試完範圍但曾經取樣時，計數看得出不是無解的證明', () => {
    // 白色固定色壓在淺色表面上：衝突取決於取樣到的表面，預檢不能下結論。
    const integration = integrationProfileSchema.parse({ schemaVersion: 1, modes: { light: { fixedColors: [{ id: 'accent', hex: '#ffffff', on: ['surface'], minContrast: 3 }] } } });
    const { report, pairs } = suggestAccents(request(dark7, { integration, candidates: 8 }));
    expect(pairs).toEqual([]);
    expect(report.search.stopped).toBe('range');
    expect(report.search.infeasible).toBeLessThan(report.search.accents);
  });

  it('實測依據只列主色真正要達標的項目：同名固定色與只作填色的主色不列入', () => {
    const integration = integrationProfileSchema.parse({ schemaVersion: 1, modes: { light: {
      textUsage: { accent: ['surfaceHover'] }, accentUsage: 'split', fixedColors: [{ id: 'accent', hex: '#000000', on: ['surface'], minContrast: 3 }],
    } } });
    const { report } = suggestAccents(request(dark7, { integration }));
    expect(report.suggestions).toHaveLength(6);
    for (const { checks } of report.suggestions) {
      expect(checks.some(({ rule }) => rule === 'fixedColors.accent')).toBe(false);
      for (const { ratio, required } of checks) expect(ratio).toBeGreaterThanOrEqual(required);
    }
  });

  it('邊界附近只有零星候選合格時，仍在上限內找到較遠的可行解', () => {
    const integration = integrationProfileSchema.parse({ schemaVersion: 1, modes: { light: { textUsage: { accent: ['background', 'surface', 'surfaceRaised', 'surfaceHover'] } } } });
    const { report, pairs } = suggestAccents(request(dark7, { integration }));
    expect(pairs).toHaveLength(6);
    expect(report.search.trials).toBeLessThanOrEqual(4096);
  });

  it('替代方案沿用專案規則與歷史排除', () => {
    const integration = integrationProfileSchema.parse({ schemaVersion: 1, modes: { light: { textUsage: { accent: ['surface'] } } } });
    const base = suggestAccents(request(dark7, { integration }));
    expect(base.pairs).toHaveLength(6);
    for (const { light } of base.pairs) expect(inspectProjectPalette(light, integration).checks.every(({ pass }) => pass)).toBe(true);
    expect(base.report.suggestions[0].checks.some(({ rule }) => rule === 'textUsage.accent.surface')).toBe(true);
    const excluded = suggestAccents(request(dark7, { integration, exclude: [base.pairs[0].light.fingerprint] }));
    for (const { light } of excluded.pairs) expect(distance(light.fingerprint, base.pairs[0].light.fingerprint)).toBeGreaterThanOrEqual(0.06);
  });

  it('只回應嚴格策略；來源不合格時停止；不影響既有推薦', () => {
    expect(() => suggestAccents(request(dark7, { strategy: 'brand' }))).toThrow(/strict/);
    const broken = { ...dark7, tokens: { ...dark7.tokens, text: dark7.tokens.background } };
    expect(() => suggestAccents(request(broken))).toThrow(/kept dark palette fails/);
    const strict = recommendCounterparts({ schemaVersion: 1, source: dark7, strategy: 'strict' });
    expect(strict.pairs).toEqual([]);
    expect(strict.report.results).toEqual([]);
  });
});

describe('引用建議前核對輸入', () => {
  const outcome = suggestAccents(request(dark7, { count: 2 }));

  it('輸入未變時取得該名次的配對', () => {
    expect(acceptAccentSuggestion(outcome, 2, request(dark7, { count: 2 }))).toEqual(outcome.pairs[1]);
  });

  it.each([
    ['來源', request(light7, { count: 2 })],
    ['seed', request(dark7, { count: 2, seed: 'other' })],
    ['限制', request(dark7, { count: 2, integration: { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0.4 } } } } })],
    ['策略', request(dark7, { count: 2, strategy: 'brand' })],
  ])('%s已變更時拒絕舊建議', (_, changed) => {
    expect(() => acceptAccentSuggestion(outcome, 1, changed)).toThrow(/search again/i);
  });

  it('不存在的名次會被拒絕', () => {
    expect(() => acceptAccentSuggestion(outcome, 3, request(dark7, { count: 2 }))).toThrow(/No accent suggestion 3/);
  });
});
