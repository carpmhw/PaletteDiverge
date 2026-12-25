import { describe, expect, it } from 'vitest';
import {
  canonicalJson, contrastRatio, counterpartInputHash, diagnoseCounterpartRequest, explore, preflightCounterpart, recommendCounterparts,
} from '../../packages/color-engine/src/index.ts';
import { collectCandidates } from '../../packages/color-engine/src/exploration.ts';
import { candidatesFor } from '../../packages/color-engine/src/generation.ts';
import { strictAccentPreflight } from '../../packages/color-engine/src/strict-preflight.ts';
import { parseCounterpartRequest } from '../../packages/palette-schema/src/counterpart.ts';
import { parseCounterpartDiagnostics } from '../../packages/palette-schema/src/counterpart-diagnostics.ts';
import { requestSchema } from '../../packages/palette-schema/src/index.ts';
import type { Mode, Palette } from '../../packages/palette-schema/src/index.ts';

const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
// 第七組：一般探索 seed 20261205（預設 12 組）的第 7 組；主色分別為 #008cb5（深）與 #003560（淺）。
const seventh = (mode: Mode) => json(explore({ schemaVersion: 1, mode, seed: '20261205' }).palettes[6]);
const dark7 = seventh('dark');
const light7 = seventh('light');
const locked = (accent: string, mode: Mode = 'dark') => json(explore({ schemaVersion: 1, mode, seed: '20261205', locks: { accent } }).palettes[0]);
const request = (source: Palette, extra: object = {}) => parseCounterpartRequest({ schemaVersion: 1, source, strategy: 'strict', ...extra });
const diagnose = (source: Palette, extra: object = {}) => diagnoseCounterpartRequest(request(source, extra)).diagnostics;
const light = (rules: object) => ({ integration: { schemaVersion: 1, modes: { light: rules } } });

describe('舊輸出固定：診斷不改變推薦、警告與計數', () => {
  it.each([
    [dark7, 'light', 'onAccent / accent (512), accent / surface (321)', '#008cb5'],
    [light7, 'dark', 'onAccent / accentHover (512), onAccent / accentActive (512), accent / surface (512), borderInteractive / surfaceHover (85)', '#003560'],
  ] as const)('嚴格零結果的診斷與警告逐字不變（%#）', (source, target, failures, accent) => {
    const { report, pairs } = recommendCounterparts({ schemaVersion: 1, source, strategy: 'strict' });
    expect(pairs).toEqual([]);
    expect(report.target).toBe(target);
    expect(report.diagnostics).toEqual({
      generated: 512, valid: 0, rejectedContrast: 512, rejectedSimilarity: 0, requested: 6, returned: 0,
      warnings: [
        `Returned 0/6 counterparts within the candidate budget. Frequent contrast failures: ${failures}. Review locked colors shown in failing pairs.`,
        `Strict keeps accent ${accent} unchanged; to allow more results choose the brand or similar strategy.`,
      ],
    });
  });

  it('推薦入口的欄位不含診斷，診斷入口附上的結果與它完全相同', () => {
    for (const strategy of ['brand', 'strict', 'similar']) {
      const parsed = request(dark7, { strategy });
      const outcome = recommendCounterparts({ schemaVersion: 1, source: dark7, strategy });
      expect(Object.keys(outcome).sort()).toEqual(['diagnostics', 'pairs', 'report']);
      expect(json(diagnoseCounterpartRequest(parsed).outcome)).toEqual(json(outcome));
    }
  });
});

describe('嚴格保色預檢', () => {
  const find = (source: Palette, extra: object, foreground: string, background?: string) =>
    preflightCounterpart(request(source, extra))!.checks.find((check) => check.foreground === foreground && check.background === background);

  it('只適用嚴格策略', () => {
    expect(preflightCounterpart(request(dark7, { strategy: 'brand' }))).toBeUndefined();
    expect(diagnose(dark7, { strategy: 'similar' }).preflight).toBeUndefined();
  });

  it('固定色值互斥時判定無解，列出固定 HEX、實測值與門檻；表面仍標為待取樣', () => {
    const preflight = preflightCounterpart(request(dark7))!;
    expect(preflight).toMatchObject({ accent: '#008cb5', target: 'light', outcome: 'infeasible' });
    const ink = find(dark7, {}, 'onAccent', 'accent')!;
    expect(ink).toMatchObject({ rule: 'contrast', basis: 'luminance-bound', status: 'conflict', backgroundHex: '#008cb5', required: 4.5 });
    // 黑字與白字在三種狀態上的最低對比都不足 4.5，換任何文字色都無法解決。
    expect(ink.ratio).toBeCloseTo(contrastRatio(ink.foregroundHex!, '#008cb5'), 10);
    expect(ink.ratio).toBeLessThan(4.5);
    const surface = find(dark7, {}, 'accent', 'surface')!;
    expect(surface).toMatchObject({ status: 'pending', required: 3 });
    expect(surface.ratio).toBeUndefined();
    expect(surface.backgroundHex).toBeUndefined();
  });

  it('可行主色不誤判為無解，也不宣稱必定有解', () => {
    const source = locked('#3f6fe6');
    const preflight = preflightCounterpart(request(source))!;
    expect(preflight.outcome).toBe('unknown');
    expect(preflight.checks.some(({ status }) => status === 'conflict')).toBe(false);
    expect(diagnose(source).sampling.returned).toBe(6);
  });

  it('未知表面不會誤判：本次取樣全數敗在表面對比，預檢仍為待取樣', () => {
    // 固定色的底色門檻只能取樣後判定：#ffffff 在淺色表面上必然失敗，但預檢看不到表面值，不得代為判定。
    const extra = light({ fixedColors: [{ id: 'logo', hex: '#ffffff', on: ['surface'], minContrast: 3 }] });
    const result = diagnose(locked('#3f6fe6'), extra);
    expect(result.sampling.returned).toBe(0);
    expect(result.preflight!.outcome).toBe('unknown');
    expect(result.preflight!.checks.find(({ rule }) => rule === 'fixedColors.logo')).toMatchObject({ status: 'pending', foregroundHex: '#ffffff', required: 3 });
  });

  it('透明主色與表面合成後才知道結果，所有依賴它的檢查都待取樣', () => {
    const source = { ...dark7, tokens: { ...dark7.tokens, accent: { hex: '#008cb580', oklch: 'oklch(0.6 0.1 230 / 0.5)' } } };
    const preflight = preflightCounterpart(request(source as Palette))!;
    expect(preflight.outcome).toBe('unknown');
    expect(preflight.checks.filter(({ foreground }) => foreground === 'onAccent').every(({ status }) => status === 'pending')).toBe(true);
  });

  it.each([
    ['避開色相', { avoidHues: [{ id: 'blue', roles: ['accent'], from: 200, to: 300 }] }, 'avoidHues.blue', 'avoided-hue'],
    ['與固定色的色相距離', { fixedColors: [{ id: 'logo', hex: '#3366dd', on: ['surface'], minContrast: 3, awayFrom: ['accent'], minHueDistance: 60 }] }, 'fixedColors.logo', 'avoided-hue'],
    ['彩度上限', { maxChroma: { accent: 0.05 } }, 'maxChroma.accent', 'fixed-value'],
    ['固定色上的固定文字', { fixedColors: [{ id: 'logo', hex: '#888888', on: ['surface'], minContrast: 3, textOn: { color: '#999999', minContrast: 4.5 } }] }, 'fixedColors.logo.textOn', 'fixed-value'],
  ])('%s可由固定值證明衝突，標明規則與依據', (_, rules, rule, basis) => {
    const result = diagnose(locked('#3f6fe6'), light(rules));
    expect(result.preflight!.outcome).toBe('infeasible');
    expect(result.preflight!.checks.filter(({ status }) => status === 'conflict')).toEqual([expect.objectContaining({ rule, basis })]);
    expect(result.sampling.returned).toBe(0);
  });

  // 固定色 ID 由使用者命名，可能與角色同名或以 .textOn 結尾；語意與色碼不得由名稱推斷。
  it('固定色 ID 以 .textOn 結尾時，底色對比仍是待取樣，不誤判無解', () => {
    const { preflight, sampling } = diagnose(locked('#3f6fe6'), light({ fixedColors: [{ id: 'logo.textOn', hex: '#7f7f7f', on: ['surface'], minContrast: 3 }] }));
    expect(preflight!.checks.find(({ rule }) => rule === 'fixedColors.logo.textOn')).toMatchObject({ foregroundHex: '#7f7f7f', background: 'surface', status: 'pending' });
    expect(preflight!.outcome).toBe('unknown');
    expect(sampling.budget).toBe(512);
  });

  it('固定色 ID 與角色同名時，預檢與取樣實例都列出固定色本身的色碼', () => {
    const accent = diagnose(locked('#3f6fe6'), light({ fixedColors: [{ id: 'accent', hex: '#ffffff', on: ['surface'], minContrast: 3 }] }));
    expect(accent.preflight!.checks.find(({ rule }) => rule === 'fixedColors.accent')).toMatchObject({ foregroundHex: '#ffffff', status: 'pending' });
    expect(accent.sampling.project).toMatchObject({ failures: [{ rule: 'fixedColors.accent', example: { foregroundHex: '#ffffff', background: 'surface' } }] });
    const surface = diagnose(locked('#3f6fe6'), light({ fixedColors: [
      { id: 'surface', hex: '#888888', on: ['surface'], minContrast: 3, textOn: { color: '#999999', minContrast: 4.5 } },
    ] }));
    const conflict = { rule: 'fixedColors.surface.textOn', foregroundHex: '#999999', backgroundHex: '#888888' };
    expect(surface.preflight!.checks.filter(({ status }) => status === 'conflict')).toEqual([expect.objectContaining(conflict)]);
    const { rule, ...example } = conflict;
    expect(surface.sampling.project).toMatchObject({ failures: expect.arrayContaining([expect.objectContaining({ rule, example: expect.objectContaining(example) })]) });
  });

  it('只看目標模式的規則，split 主色與推導文字色不列為衝突', () => {
    const source = locked('#3f6fe6');
    const dark = { integration: { schemaVersion: 1, modes: { dark: { maxChroma: { accent: 0.4 } } } } };
    expect(preflightCounterpart(request(source, dark))!.checks.every(({ rule }) => rule === 'contrast')).toBe(true);
    const split = light({ textUsage: { accent: ['surface'] }, accentUsage: 'split' });
    expect(preflightCounterpart(request(source, split))!.checks.every(({ rule }) => rule === 'contrast')).toBe(true);
    const strict = light({ textUsage: { accent: ['surface'] } });
    expect(preflightCounterpart(request(source, strict))!.checks.find(({ rule }) => rule === 'textUsage.accent.surface')).toMatchObject({ status: 'pending', required: 4.5 });
  });

  it('#rrggbbff 主色與 6 位寫法的結論相同', () => {
    expect(preflightCounterpart(request(locked('#008cb5ff')))!.outcome).toBe('infeasible');
    expect(preflightCounterpart(request(locked('#3f6fe6ff')))!.outcome).toBe('unknown');
  });

  it('隨機規則組合下，判定無解者取樣必為零合格', () => {
    // 固定種子的線性同餘亂數，失敗時可重現。
    let state = 20261205;
    const next = (limit: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor(state / 65536) % limit;
    };
    const pick = <T,>(values: readonly T[]) => values[next(values.length)];
    const hex = () => `#${[0, 0, 0].map(() => next(256).toString(16).padStart(2, '0')).join('')}`;
    const surfaces = ['background', 'surface', 'surfaceRaised', 'surfaceHover'];
    const outcomes = { infeasible: 0, unknown: 0 };
    for (let round = 0; round < 150; round++) {
      const fixed = (id: string) => ({
        id, hex: hex(), on: [pick(surfaces)], minContrast: pick([3, 4.5]),
        ...(next(3) === 0 && { awayFrom: [pick(['accent', 'link'])], minHueDistance: next(60) }),
        ...(next(3) === 0 && { textOn: { color: pick(['accent', 'onAccent', 'text', '#ffffff', '#000000']), minContrast: 3 } }),
      });
      const rules = {
        fixedColors: [fixed(pick(['logo', 'accent', 'surface', 'success'])), fixed(pick(['logo.textOn', 'surface.textOn', 'accent.textOn']))],
        ...(next(3) === 0 && { maxChroma: { accent: next(30) / 100 } }),
        ...(next(3) === 0 && { avoidHues: [{ id: 'brand', roles: ['accent'], from: next(180), to: 180 + next(180) }] }),
        ...(next(3) === 0 && { textUsage: { accent: [pick(surfaces)] }, accentUsage: pick(['strict', 'split']) }),
      };
      // 來源只提供主色，固定側是否合格與預檢無關，因此直接以鎖定請求取樣。
      const accent = `${pick([hex(), '#3f6fe6', '#1f6f8b', '#767676'])}${pick(['', '', 'ff', 'cc'])}`;
      const target = requestSchema.parse({ schemaVersion: 1, mode: pick(['dark', 'light']), seed: `property-${round}`, candidates: 48,
        locks: { accent }, integration: { schemaVersion: 1, modes: { dark: rules, light: rules } } });
      const { outcome } = strictAccentPreflight({ ...target, locks: { accent } });
      outcomes[outcome]++;
      if (outcome === 'infeasible') expect(collectCandidates(target).eligible.length, `${accent} ${canonicalJson(rules)}`).toBe(0);
    }
    expect(outcomes.infeasible).toBeGreaterThan(20);
    expect(outcomes.unknown).toBeGreaterThan(20);
  });

  it('判定依據的前提成立：鎖定主色後，互動色與其文字色在整輪取樣中不變', () => {
    for (const accent of ['#008cb5', '#3f6fe6', '#808080', '#000000', '#fcfdff']) {
      for (const mode of ['dark', 'light'] as const) {
        const target = requestSchema.parse({ schemaVersion: 1, mode, seed: 'fixed-roles', candidates: 256, locks: { accent } });
        const seen = new Set([...candidatesFor(target)].map((tokens) => [tokens.accentHover.hex, tokens.accentActive.hex, tokens.onAccent.hex].join()));
        expect(seen.size, `${accent} ${mode}`).toBe(1);
      }
    }
  });
});

describe('取樣分項淘汰', () => {
  it('逐色對計次並保留第一筆實例；同一候選可列入多項，不相加估算淘汰組數', () => {
    const { sampling } = diagnose(light7);
    expect(sampling.budget).toBe(512);
    expect(sampling.contrast.rejected).toBe(512);
    // 舊警告只列前四項；診斷列出全部色對，因此總次數大於淘汰組數。
    expect(sampling.contrast.failures.reduce((total, { count }) => total + count, 0)).toBeGreaterThan(512 * 3);
    expect(sampling.contrast.failures.slice(0, 4).map(({ foreground, background, state, count }) => [foreground, background, state, count])).toEqual([
      ['onAccent', 'accentHover', 'hover', 512], ['onAccent', 'accentActive', 'active', 512],
      ['accent', 'surface', 'default', 512], ['borderInteractive', 'surfaceHover', 'default', 85],
    ]);
    for (const { count, example } of sampling.contrast.failures) {
      expect(count).toBeLessThanOrEqual(sampling.contrast.rejected);
      expect(example.ratio).toBeLessThan(example.required);
      expect(example.ratio).toBeCloseTo(contrastRatio(example.foregroundHex, example.backgroundHex), 10);
    }
    expect(sampling.contrast.failures[2].example).toMatchObject({ candidate: 0, foregroundHex: '#003560', required: 3 });
  });

  it('重疊的專案規則各自計次，淘汰組數以候選為準', () => {
    const { sampling } = diagnose(dark7, { strategy: 'brand', ...light({
      maxChroma: { accent: 0.08 }, avoidHues: [{ id: 'warm', roles: ['accent', 'link'], from: 0, to: 300 }],
    }) });
    expect(sampling.contrast).toEqual({ rejected: 0, failures: [] });
    expect(sampling.project).toMatchObject({ status: 'checked', rejected: 512, failures: [
      { rule: 'avoidHues.warm', count: 512, example: { candidate: 0, foreground: 'accent', reason: 'Hue is inside the excluded range.' } },
      { rule: 'maxChroma.accent', count: 393, example: { foreground: 'accent', reason: 'Chroma exceeds 0.08.' } },
    ] });
    expect(sampling.eligible).toBe(0);
  });

  it('歷史排除、重複與選取距離分開統計，合計等於舊診斷的相似淘汰', () => {
    const base = recommendCounterparts({ schemaVersion: 1, source: dark7 });
    const exclude = [...base.pairs.map((pair) => pair.light.fingerprint), dark7.fingerprint];
    const result = diagnose(dark7, { strategy: 'brand', count: 32, exclude });
    const { similarity, eligible, returned, unselected } = result.sampling;
    expect(returned).toBe(16);
    expect(similarity.history).toBeGreaterThan(0);
    expect(similarity.duplicate).toBe(0);
    expect(similarity.duplicate + similarity.history + similarity.selection).toBe(496);
    expect(512 - similarity.history).toBe(eligible);
    expect(eligible - similarity.selection - returned).toBe(unselected);
    expect(unselected).toBe(0);
    // 只登錄適用於新側模式的排除資料，另附雜湊供核對。
    expect(result.input.settings).toMatchObject({ excluded: 6, excludeHash: expect.stringMatching(/^[\da-f]{64}$/) });
  });

  it('部分足額：距離門檻淘汰不計入對比或規則，足額時多出的合格候選列為未選', () => {
    const spread = diagnose(dark7, { strategy: 'brand', minDistance: 10, candidates: 64 }).sampling;
    expect(spread).toMatchObject({ budget: 64, eligible: 64, returned: 1, unselected: 0, similarity: { duplicate: 0, history: 0, selection: 63 } });
    const full = diagnose(dark7, { strategy: 'brand' }).sampling;
    expect(full).toMatchObject({ eligible: 512, returned: 6, similarity: { selection: 43 }, unselected: 463 });
  });

  it('列出每組結果的新主色與原主色的色差：嚴格為 0，品牌一致為實際調整量', () => {
    expect(diagnose(locked('#3f6fe6')).results.map(({ accent, colorDifference }) => [accent, colorDifference])).toEqual(Array(6).fill(['#3f6fe6', 0]));
    const { diagnostics, outcome } = diagnoseCounterpartRequest(request(dark7, { strategy: 'brand' }));
    expect(diagnostics.results.map(({ pairId, accent }) => [pairId, accent])).toEqual(outcome.pairs.map((pair) => [pair.pairId, pair.light.tokens.accent.hex]));
    for (const { colorDifference } of diagnostics.results) expect(colorDifference).toBeGreaterThan(0);
  });
});

describe('診斷 v1 契約與輸入識別', () => {
  const diagnostics = json(diagnose(dark7, light({ maxChroma: { accent: 0.4 } })));

  it('可序列化並解析，記錄來源、版本、策略與正規化設定', () => {
    expect(parseCounterpartDiagnostics(diagnostics)).toEqual(diagnostics);
    expect(diagnostics.input).toMatchObject({
      strategy: 'strict', keep: 'dark', target: 'light', source: { id: dark7.id, tokenHash: dark7.tokenHash, accent: '#008cb5' },
      settings: { seed: '20261205', candidates: 512, count: 6, minDistance: 0.06, excluded: 0, profileHash: expect.stringMatching(/^[\da-f]{64}$/) },
    });
  });

  it('拒絕互相矛盾的計數與預檢結論', () => {
    const broken = (change: (copy: typeof diagnostics) => void) => {
      const copy = structuredClone(diagnostics);
      change(copy);
      return () => parseCounterpartDiagnostics(copy);
    };
    expect(broken((copy) => { copy.sampling.budget = 511; })).toThrow(/budget/);
    expect(broken((copy) => { copy.sampling.unselected = 3; })).toThrow(/eligible/);
    expect(broken((copy) => { copy.sampling.contrast.failures[0].count = 513; })).toThrow(/count/);
    expect(broken((copy) => { copy.preflight!.outcome = 'unknown'; })).toThrow(/outcome/);
    expect(broken((copy) => { (copy as { schemaVersion: number }).schemaVersion = 2; })).toThrow(/schemaVersion/);
  });

  it('來源、限制或 seed 任一改變，輸入識別就不同；只差檔案中的舊旗標或鍵序則相同', () => {
    const base = counterpartInputHash(request(dark7));
    expect(diagnoseCounterpartRequest(request(dark7)).diagnostics.input.hash).toBe(base);
    const changed = [
      request(light7), request(dark7, { seed: 'other' }), request(dark7, { count: 5 }), request(dark7, { candidates: 256 }),
      request(dark7, { minDistance: 0.07 }), request(dark7, { strategy: 'brand' }), request(dark7, light({ maxChroma: { accent: 0.4 } })),
      request(dark7, { exclude: [light7.fingerprint] }), request({ ...dark7, harmony: dark7.harmony === 'mono' ? 'split' : 'mono' }),
    ].map(counterpartInputHash);
    expect(new Set([base, ...changed]).size).toBe(changed.length + 1);
    const reordered = Object.fromEntries(Object.entries(dark7).reverse()) as Palette;
    expect(counterpartInputHash(request({ ...reordered, contrast: [] }))).toBe(base);
    // 來源模式的排除資料不影響新側，不視為輸入改變。
    expect(counterpartInputHash(request(dark7, { exclude: [dark7.fingerprint] }))).toBe(base);
  });
});
