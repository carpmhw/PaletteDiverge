import { describe, expect, it } from 'vitest';
import {
  acceptRefinement, buildPalette, canonicalJson, explore, exploreThemes, importPalette, importThemePair, inspectProjectPalette, refinePalette,
} from '../../packages/color-engine/src/index.ts';
import type { RefinementOutcome } from '../../packages/color-engine/src/index.ts';
import { mapToGamut, tokenFromHex } from '../../packages/color-engine/src/generation.ts';
import { parseIntegrationProfile, tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { Mode, Palette, ThemePair, TokenRole } from '../../packages/palette-schema/src/index.ts';
import { parseRefinementRequest, refinementGroups, refinementReportSchema, refinementTextRoles } from '../../packages/palette-schema/src/refinement.ts';

const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
const single = (mode: Mode) => json(explore({ schemaVersion: 1, mode, seed: '20261205', count: 1 }).palettes[0]);
const dark = single('dark');
const light = single('light');
const [pair] = (json(exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 })) as { pairs: ThemePair[] }).pairs;
const request = (source: Palette | ThemePair, roles: readonly TokenRole[], action: object, extra: object = {}) =>
  parseRefinementRequest({ schemaVersion: 1, source, roles, action, ...extra });
const refine = (...args: Parameters<typeof request>) => refinePalette(request(...args));
const palettes = (outcome: RefinementOutcome) => outcome.drafts as Palette[];
const paint = (palette: Palette, changes: Partial<Record<TokenRole, string>>) => json(buildPalette(palette,
  { ...palette.tokens, ...Object.fromEntries(Object.entries(changes).map(([role, hex]) => [role, tokenFromHex(hex)])) }));
const lch = (hex: string) => {
  const [l, c, h] = tokenFromHex(hex).oklch.slice(6, -1).split(' ').map(Number);
  return { l, c, h };
};
const regenerate = { kind: 'regenerate' };
const repair = { kind: 'repair-text' };
const profile = (mode: Mode, rules: object) => ({ integration: parseIntegrationProfile({ schemaVersion: 1, modes: { [mode]: rules } }) });

describe('局部重生', () => {
  it('配對只動深色表面：群組外、鎖定角色與淺側 HEX 完全相同，變更側與配對識別重算', () => {
    const outcome = refine(pair, refinementGroups.surfaces, regenerate, { target: 'dark', locks: ['surfaceHover'] });
    expect(outcome.report.outcome).toBe('ready');
    const movable = ['background', 'surface', 'surfaceRaised'];
    for (const [index, draft] of (outcome.drafts as ThemePair[]).entries()) {
      expect(draft.light).toEqual(pair.light);
      for (const role of tokenRoles) if (!movable.includes(role)) expect(draft.dark.tokens[role].hex, role).toBe(pair.dark.tokens[role].hex);
      expect(draft.dark.contrast.every(({ pass }) => pass)).toBe(true);
      expect(draft.dark).toMatchObject({ strategy: 'manual', seed: pair.dark.seed });
      expect(draft.pairId).not.toBe(pair.pairId);
      // 匯入會依最終 HEX 重建所有衍生欄位；完全相同代表識別、雜湊、對比與指紋都已重算。
      expect(importThemePair(json(draft))).toEqual(draft);
      const { changed, ...listed } = outcome.report.drafts[index];
      expect(listed).toEqual({ rank: index + 1, id: draft.dark.id, tokenHash: draft.dark.tokenHash, pairId: draft.pairId });
      expect(changed).toEqual(tokenRoles.filter((role) => draft.dark.tokens[role].hex !== pair.dark.tokens[role].hex));
    }
    expect(refinementReportSchema.parse(json(outcome.report))).toEqual(json(outcome.report));
  });

  it('相同輸入重跑與調換選取順序都得到相同結果；換 seed 則不同，且不改動來源', () => {
    const before = canonicalJson(dark);
    const base = refine(dark, refinementGroups.surfaces, regenerate);
    expect(canonicalJson(refine(dark, [...refinementGroups.surfaces].reverse(), regenerate))).toBe(canonicalJson(base));
    expect(palettes(refine(dark, refinementGroups.surfaces, regenerate, { seed: 'other' })).map(({ id }) => id)).not.toEqual(palettes(base).map(({ id }) => id));
    expect(canonicalJson(dark)).toBe(before);
  });

  it.each(Object.entries(refinementGroups).flatMap(([group, roles]) => [['dark', group, roles], ['light', group, roles]] as const))(
    '%s 的 %s 群組可取得彼此不同的合格草稿', (mode, _, roles) => {
      const source = mode === 'dark' ? dark : light;
      const { drafts, report } = refine(source, roles, regenerate);
      expect(drafts.length).toBeGreaterThan(1);
      expect(new Set((drafts as Palette[]).map(({ tokenHash }) => tokenHash)).size).toBe(drafts.length);
      for (const draft of drafts as Palette[]) {
        expect(draft.contrast.every(({ pass }) => pass)).toBe(true);
        expect(draft.tokenHash).not.toBe(source.tokenHash);
        for (const role of tokenRoles) if (!(roles as readonly TokenRole[]).includes(role)) expect(draft.tokens[role].hex).toBe(source.tokens[role].hex);
      }
      expect(report.search.trials).toBe(512);
    });

  it('狀態色重生仍維持原語意色相，不把成功色換成其他顏色', () => {
    for (const draft of palettes(refine(dark, refinementGroups.status, regenerate))) {
      for (const role of ['success', 'warning', 'danger', 'info'] as const) {
        const gap = Math.abs(lch(draft.tokens[role].hex).h - lch(dark.tokens[role].hex).h);
        expect(Math.min(gap, 360 - gap), role).toBeLessThan(25);
      }
    }
  });

  it('主色不在範圍內時，連結色沿用來源主色的色相', () => {
    const source = paint(dark, { accent: '#6fb1ff' });
    for (const draft of palettes(refine(source, refinementGroups.text, regenerate))) {
      const gap = Math.abs(lch(draft.tokens.link.hex).h - lch('#6fb1ff').h);
      expect(Math.min(gap, 360 - gap)).toBeLessThan(6);
    }
  });

  it.each([['dark', dark, 1], ['light', light, -1]] as const)('%s 的細邊框依實際懸停表面推導，不沿用未採用的取樣表面', (_, source, direction) => {
    for (const draft of palettes(refine(source, ['borderSubtle', 'text'], regenerate))) {
      const step = (lch(draft.tokens.borderSubtle.hex).l - lch(source.tokens.surfaceHover.hex).l) * direction;
      expect(step).toBeGreaterThan(0.015);
      expect(step).toBeLessThan(0.065);
    }
  });

  it('未選角色牽制時不交付草稿，列出受阻色對與計數', () => {
    // 文字固定為中灰，深色表面再怎麼取樣都無法讓它在四種表面達到 4.5。
    const source = paint(dark, { text: '#777777' });
    const { drafts, report } = refine(source, refinementGroups.surfaces, regenerate, { candidates: 64 });
    expect(drafts).toEqual([]);
    expect(report.outcome).toBe('blocked');
    const blocked = report.blocked.contrast.find(({ foreground, background }) => foreground === 'text' && background === 'surfaceHover')!;
    expect(blocked.count).toBeLessThanOrEqual(64);
    expect(blocked.example).toMatchObject({ foregroundHex: '#777777', required: 4.5 });
    expect(blocked.example.ratio).toBeLessThan(4.5);
  });
});

describe('明度、彩度與冷暖微調', () => {
  it('逐角色套用增量並經色域映射，只有一組結果；on* 文字維持原色', () => {
    const roles = ['success', 'warning', 'onSuccess', 'onWarning'] as const;
    const { drafts, report } = refine(dark, roles, { kind: 'adjust', lightness: 0.03, chroma: -0.02 });
    expect(drafts).toHaveLength(1);
    const [draft] = drafts as Palette[];
    for (const role of ['success', 'warning'] as const) {
      const { l, c, h } = lch(dark.tokens[role].hex);
      expect(draft.tokens[role].hex).toBe(mapToGamut({ mode: 'oklch', l: l + 0.03, c: c - 0.02, h }).hex);
    }
    expect(draft.tokens.onSuccess.hex).toBe(dark.tokens.onSuccess.hex);
    expect(report.drafts[0].changed).toEqual(['success', 'warning']);
    expect(importPalette(json(draft))).toEqual(draft);
  });

  it('底色變動讓 on* 文字不足時，選取的 on* 改用黑白中較佳者；未選則回報受阻', () => {
    // 亮度大幅降低後，原本的黑字不再足夠。
    const adjust = { kind: 'adjust', lightness: -0.35 };
    const [draft] = palettes(refine(dark, ['success', 'onSuccess'], adjust));
    expect(draft.tokens.onSuccess.hex).toBe('#ffffff');
    const { report } = refine(dark, ['success'], adjust);
    expect(report).toMatchObject({ outcome: 'blocked', blocked: { contrast: [{ foreground: 'onSuccess', background: 'success', count: 1 }] } });
  });

  it('冷暖沿較短方向移動且不越過暖、冷極；近中性角色跳過並列出', () => {
    const source = paint(dark, { chart1: '#d96a9c', chart2: '#e8a33d', chart3: '#b0b0b0' });
    const warm = refine(source, ['chart1', 'chart2', 'chart3'], { kind: 'adjust', temperature: 30 });
    const [draft] = palettes(warm);
    const { h } = lch('#d96a9c');
    expect((lch(draft.tokens.chart1.hex).h - h + 360) % 360).toBeCloseTo(30, 0);
    const moved = lch(draft.tokens.chart2.hex).h;
    expect(Math.abs(moved - 60)).toBeLessThan(1);
    expect(draft.tokens.chart3.hex).toBe('#b0b0b0');
    expect(warm.report.neutral).toEqual(['chart3']);
    const [cool] = palettes(refine(source, ['chart2'], { kind: 'adjust', temperature: -20 }));
    expect(lch(cool.tokens.chart2.hex).h).toBeGreaterThan(lch('#e8a33d').h);
  });

  it('近中性角色不增加彩度；沒有角色改變時說明未變更', () => {
    const source = paint(dark, { chart1: '#b0b0b0' });
    const { drafts, report } = refine(source, ['chart1'], { kind: 'adjust', chroma: 0.1 });
    expect(drafts).toEqual([]);
    expect(report).toMatchObject({ outcome: 'unchanged', neutral: ['chart1'] });
  });

  it('透明度保留不變', () => {
    const source = paint(dark, { borderSubtle: '#ffffff33' });
    const [draft] = palettes(refine(source, ['borderSubtle'], { kind: 'adjust', lightness: -0.1 }));
    expect(draft.tokens.borderSubtle.hex).toMatch(/33$/);
    expect(draft.tokens.borderSubtle.hex).not.toBe('#ffffff33');
  });
});

describe('文字對比修正', () => {
  const text = refinementTextRoles;
  // 一般狀態合格、只在懸停表面不足的文字色。
  const hoverOnly = (() => {
    for (let l = lch(dark.tokens.text.hex).l; l > 0; l -= 0.005) {
      const candidate = paint(dark, { textMuted: mapToGamut({ mode: 'oklch', l, c: 0, h: 0 }).hex });
      const failed = candidate.contrast.filter(({ pass }) => !pass);
      if (failed.length) return { source: candidate, failed };
    }
    throw new Error('找不到只在懸停表面失敗的案例');
  })();

  it('只在懸停表面失敗也會修正：全部狀態通過，且是明度最接近的合格值，底色不變', () => {
    expect(hoverOnly.failed.map(({ background }) => background)).toEqual(['surfaceHover']);
    const { drafts, report } = refine(hoverOnly.source, text, repair);
    const [draft] = drafts as Palette[];
    expect(drafts).toHaveLength(1);
    expect(report.drafts[0].changed).toEqual(['textMuted']);
    expect(draft.contrast.every(({ pass }) => pass)).toBe(true);
    // 往原色退一步就不合格，證明沒有多改。
    const fixed = lch(draft.tokens.textMuted.hex);
    const closer = paint(hoverOnly.source, { textMuted: mapToGamut({ mode: 'oklch', l: fixed.l - 0.006, c: fixed.c, h: fixed.h }).hex });
    expect(closer.contrast.some(({ pass }) => !pass)).toBe(true);
  });

  it('原本就合格時不產生草稿', () => {
    expect(refine(dark, text, repair)).toMatchObject({ drafts: [], report: { outcome: 'unchanged', unresolved: [] } });
  });

  it('底色固定且沒有任何文字色可同時通過時回報無解，不改底色', () => {
    const source = paint(dark, { background: '#000000', surfaceRaised: '#ffffff' });
    const { drafts, report } = refine(source, ['text'], repair);
    expect(drafts).toEqual([]);
    expect(report.outcome).toBe('blocked');
    expect(report.blocked.contrast.every(({ foreground }) => foreground === 'text')).toBe(true);
    expect(report.blocked.contrast.length).toBeGreaterThan(0);
  });

  it('預算不足時標明尚未找到，不說無解', () => {
    const source = paint(dark, { text: '#333333' });
    const { drafts, report } = refine(source, ['text'], repair, { candidates: 3 });
    expect(drafts).toEqual([]);
    expect(report).toMatchObject({ outcome: 'limit', search: { trials: 3 } });
    expect(report.blocked.contrast[0]).toMatchObject({ foreground: 'text' });
  });

  it('鎖定的失敗文字列為未解決，其他文字仍可修正', () => {
    const source = paint(dark, { text: '#555555', link: '#444444' });
    const { drafts, report } = refine(source, ['text', 'link'], repair, { locks: ['link'] });
    const [draft] = drafts as Palette[];
    expect(draft.tokens.link.hex).toBe('#444444');
    expect(draft.contrast.filter(({ foreground }) => foreground === 'text').every(({ pass }) => pass)).toBe(true);
    expect(report.unresolved.length).toBeGreaterThan(0);
    expect(report.unresolved.every(({ foreground, mode }) => foreground === 'link' && mode === 'dark')).toBe(true);
  });

  it('適用的專案規則一併檢查：對比夠但違反規則的修正不採用', () => {
    // 文字只需對一般表面提亮，但印在中灰固定色上時須再亮一些。
    const source = paint(dark, { text: '#555555' });
    const rules = profile('dark', { fixedColors: [{ id: 'logo', hex: '#6a6a6a', on: ['background'], minContrast: 3, textOn: { color: 'text', minContrast: 4.5 } }] });
    const passes = (palette: Palette) => inspectProjectPalette(palette, rules.integration).checks.filter(({ id }) => id.endsWith('.textOn')).every(({ pass }) => pass);
    const base = paint(source, { background: '#000000', surface: '#0a0a0a', surfaceRaised: '#101010', surfaceHover: '#151515' });
    const [plain] = palettes(refine(base, ['text'], repair));
    expect(passes(plain)).toBe(false);
    const [draft] = palettes(refine(base, ['text'], repair, rules));
    expect(passes(draft)).toBe(true);
    expect(lch(draft.tokens.text.hex).l).toBeGreaterThan(lch(plain.tokens.text.hex).l);
    const impossible = profile('dark', { fixedColors: [
      { id: 'black', hex: '#101010', on: ['background'], minContrast: 3, textOn: { color: 'text', minContrast: 4.5 } },
      { id: 'white', hex: '#f0f0f0', on: ['background'], minContrast: 3, textOn: { color: 'text', minContrast: 4.5 } },
    ] });
    const blocked = refine(paint(dark, { text: '#555555' }), ['text'], repair, impossible);
    expect(blocked.drafts).toEqual([]);
    expect(blocked.report.blocked.rules.map(({ rule }) => rule)).toContain('fixedColors.white.textOn');
  });
});

describe('專案規則與既有失敗', () => {
  it('重生結果符合適用規則；只涵蓋另一模式的設定不適用', () => {
    const rules = profile('dark', { avoidHues: [{ id: 'warm', roles: ['@charts'], from: 0, to: 80 }] });
    const { drafts } = refine(dark, refinementGroups.charts, regenerate, rules);
    expect(drafts.length).toBeGreaterThan(0);
    for (const draft of drafts as Palette[]) expect(inspectProjectPalette(draft, rules.integration).checks.every(({ pass }) => pass)).toBe(true);
    const other = refine(dark, refinementGroups.charts, regenerate, profile('light', { maxChroma: { chart1: 0 } }));
    expect(palettes(other).map(({ id }) => id)).toEqual(palettes(refine(dark, refinementGroups.charts, regenerate)).map(({ id }) => id));
  });

  it('規則受阻時列出規則與實例', () => {
    const { drafts, report } = refine(dark, refinementGroups.charts, regenerate, profile('dark', { maxChroma: { accent: 0 } }));
    // 主色未選取：來源本來就違反，不算這次造成，但必須列為未解決。
    expect(drafts.length).toBeGreaterThan(0);
    expect(report.unresolved).toEqual([expect.objectContaining({ mode: 'dark', rule: 'maxChroma.accent', foreground: 'accent' })]);
    const blocked = refine(dark, refinementGroups.charts, regenerate, profile('dark', { maxChroma: { chart1: 0.01 } })).report;
    expect(blocked).toMatchObject({ outcome: 'blocked', blocked: { rules: [{ rule: 'maxChroma.chart1', count: 512 }] } });
  });

  it('範圍外原有的失敗不阻擋精修，也不會被說成通過；另一側的失敗同樣列出', () => {
    const source = { ...pair, dark: paint(pair.dark, { chart1: pair.dark.tokens.surfaceRaised.hex }), light: paint(pair.light, { link: '#dddddd' }) } as ThemePair;
    const { drafts, report } = refine(source, refinementGroups.text, regenerate, { target: 'dark' });
    expect(drafts.length).toBeGreaterThan(0);
    expect(new Set(report.unresolved.map(({ mode, foreground }) => `${mode} ${foreground}`))).toEqual(new Set(['dark chart1', 'light link']));
    // 選取範圍涵蓋失敗角色時就必須修好。
    for (const draft of refine(source, refinementGroups.charts, regenerate, { target: 'dark' }).drafts as ThemePair[]) {
      expect(draft.dark.contrast.every(({ pass }) => pass)).toBe(true);
    }
  });

  it('依實際色值重建來源，不採信檔案中的識別與通過旗標', () => {
    const forged = { ...dark, id: 'forged', tokenHash: '0'.repeat(64), tokens: { ...dark.tokens, text: tokenFromHex('#333333') } } as Palette;
    expect(forged.contrast.every(({ pass }) => pass)).toBe(true);
    const { report } = refine(forged, ['chart1'], { kind: 'adjust', lightness: 0.02 });
    expect(report.unresolved.some(({ foreground }) => foreground === 'text')).toBe(true);
    expect(report.input.sourceId).not.toBe('forged');
  });
});

describe('隨機組合的不變條件', () => {
  it('範圍外角色與另一側不變；涉及可動角色的檢查全部通過；沒有新增任何失敗', () => {
    let state = 20261224;
    const next = (limit: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor(state / 65536) % limit;
    };
    const pick = <T,>(values: readonly T[]) => values[next(values.length)];
    const hex = () => `#${[0, 0, 0].map(() => next(256).toString(16).padStart(2, '0')).join('')}`;
    const outcomes: Record<string, number> = {};
    for (let round = 0; round < 240; round++) {
      const mode = pick(['dark', 'light'] as const);
      // 來源隨機改壞零到兩個角色，含透明色。
      const changes = Object.fromEntries(Array.from({ length: next(3) }, () => [pick(tokenRoles), `${hex()}${pick(['', '', 'cc'])}`]));
      const side = paint(pair[mode], changes);
      const source = { ...pair, [mode]: side } as ThemePair;
      const kind = pick(['regenerate', 'adjust', 'repair-text'] as const);
      const pool = kind === 'repair-text' ? refinementTextRoles : tokenRoles;
      const roles = Array.from({ length: 1 + next(8) }, () => pick(pool)) as TokenRole[];
      const locks = next(2) ? [pick(roles)] : [];
      if (roles.every((role) => locks.includes(role))) continue;
      const rules = next(2) ? profile(mode, {
        maxChroma: { [pick(tokenRoles)]: next(20) / 100 },
        fixedColors: [{ id: pick(['logo', 'text', 'surface']), hex: hex(), on: ['surface'], minContrast: 3, textOn: { color: pick(tokenRoles), minContrast: 3 } }],
        ...(next(2) && { textUsage: { accent: ['surface'] }, accentUsage: pick(['strict', 'split']) }),
        ...(next(2) && { roleSet: 'admin' }), ...(next(2) && { onText: pick(['tinted', hex()]) }),
      }) : {};
      const action = kind === 'adjust' ? { kind, lightness: (next(40) - 20) / 100 || 0.01, chroma: (next(10) - 5) / 100, temperature: next(120) - 60 } : { kind };
      const parsed = request(source, roles, action, { target: mode, locks, candidates: 48, ...rules });
      const { drafts, report } = refinePalette(parsed);
      const label = canonicalJson({ round, roles, locks, action, changes, rules });
      outcomes[report.outcome] = (outcomes[report.outcome] ?? 0) + 1;
      expect(() => refinementReportSchema.parse(json(report)), label).not.toThrow();
      const movable = roles.filter((role) => !locks.includes(role));
      const failures = (palette: Palette) => [
        ...palette.contrast.filter(({ pass }) => !pass),
        ...(parsed.integration ? inspectProjectPalette(palette, parsed.integration).checks.filter(({ pass }) => !pass) : []),
      ].map(canonicalJson);
      const before = new Set(failures(side));
      for (const draft of drafts as ThemePair[]) {
        const other = mode === 'dark' ? 'light' : 'dark';
        expect(draft[other], label).toEqual(pair[other]);
        for (const role of tokenRoles) if (!movable.includes(role)) expect(draft[mode].tokens[role].hex, label).toBe(side.tokens[role].hex);
        expect(draft[mode].contrast.filter(({ foreground, background, pass }) => !pass && (movable.includes(foreground) || movable.includes(background))), label).toEqual([]);
        expect(failures(draft[mode]).filter((row) => !before.has(row)), label).toEqual([]);
        // 未解決清單必須等於草稿實際留下的失敗：不漏列，也不列已修好的項目。
        const left = [
          ...draft[mode].contrast.filter(({ pass }) => !pass).map(({ foreground, background, state, ratio }) => canonicalJson(['contrast', foreground, background, state, ratio])),
          ...(parsed.integration ? inspectProjectPalette(draft[mode], parsed.integration).checks : []).filter(({ pass }) => !pass)
            .map(({ id, foreground, background, state, ratio }) => canonicalJson([id, foreground, background, state, ratio])),
        ];
        expect(report.unresolved.filter((row) => row.mode === mode).map(({ rule, foreground, background, state, ratio }) => canonicalJson([rule, foreground, background, state, ratio])), label).toEqual(left);
      }
    }
    expect(outcomes.ready).toBeGreaterThan(20);
    expect(outcomes.blocked).toBeGreaterThan(5);
  }, 15_000);
});

describe('衍生角色與透明底層的相依關係', () => {
  it('衍生文字取決於選取的角色時算在範圍內：修好後不再列為未解決', () => {
    const source = paint(dark, { accent: '#a0a0a0', accentHover: '#a0a0a0', accentActive: '#a0a0a0', onAccent: '#888888' });
    const { drafts, report } = refine(source, ['onAccent'], repair, profile('dark', { onText: '#888888' }));
    expect(drafts).toHaveLength(1);
    expect(report.unresolved).toEqual([]);
  });

  it('只改表面仍沒有中間層時受阻，不當成範圍外的既有失敗', () => {
    const source = paint(dark, { background: '#202020', surface: '#202020' });
    const { report } = refine(source, ['surface'], { kind: 'adjust', lightness: 0.003 }, profile('dark', { roleSet: 'admin' }));
    expect(report).toMatchObject({ outcome: 'blocked', unresolved: [] });
    expect(report.blocked.rules.map(({ rule }) => rule)).toContain('admin.surfaceSunken');
  });

  it('同時有多個文字角色與其衍生角色失敗時，逐一修好而不互相牽制', () => {
    const source = paint(dark, { text: '#555555', onAccent: dark.tokens.accent.hex, onSuccess: dark.tokens.success.hex });
    const { drafts, report } = refine(source, refinementTextRoles, repair, profile('dark', { roleSet: 'admin', onText: '#808080' }));
    expect(report.outcome).toBe('ready');
    expect(report.drafts[0].changed).toEqual(['text', 'onAccent', 'onSuccess']);
    expect((drafts[0] as Palette).contrast.every(({ pass }) => pass)).toBe(true);
  });

  it('不透明角色的規則雖註明底色，仍與底色無關，不會讓表面調整卡住', () => {
    const rules = profile('dark', { maxChroma: { chart1: { limit: 0, over: 'surface' } } });
    const { drafts, report } = refine(dark, refinementGroups.surfaces, regenerate, rules);
    expect(drafts.length).toBeGreaterThan(0);
    expect(report.unresolved.map(({ rule }) => rule)).toEqual(['maxChroma.chart1']);
  });

  it('透過半透明表面看到的背景也算涉及', () => {
    const source = paint(dark, { surface: '#ffffff80' });
    const { report } = refine(source, ['background'], { kind: 'adjust', lightness: 0.01 });
    expect(report.outcome).toBe('blocked');
    expect(report.unresolved.every(({ background }) => background !== 'surface')).toBe(true);
  });
});

describe('確認前核對輸入', () => {
  const outcome = refine(dark, refinementGroups.surfaces, regenerate);

  it('輸入未變時取得該名次草稿；名次不存在時拒絕', () => {
    expect(acceptRefinement(outcome, 1, request(dark, refinementGroups.surfaces, regenerate))).toEqual(outcome.drafts[0]);
    expect(() => acceptRefinement(outcome, 99, request(dark, refinementGroups.surfaces, regenerate))).toThrow(/No draft 99/);
  });

  it.each([
    ['來源色值', request(paint(dark, { chart1: '#abcdef' }), refinementGroups.surfaces, regenerate)],
    ['角色', request(dark, ['background'], regenerate)],
    ['鎖定', request(dark, refinementGroups.surfaces, regenerate, { locks: ['surface'] })],
    ['動作', request(dark, refinementGroups.surfaces, { kind: 'adjust', lightness: 0.01 })],
    ['seed', request(dark, refinementGroups.surfaces, regenerate, { seed: 'other' })],
    ['專案規則', request(dark, refinementGroups.surfaces, regenerate, profile('dark', { maxChroma: { accent: 0.4 } }))],
  ])('%s已變更時拒絕舊草稿', (_, changed) => {
    expect(() => acceptRefinement(outcome, 1, changed)).toThrow(/changed/);
  });

  it('配對另一側改變也視為來源改變', () => {
    const args = [refinementGroups.surfaces, regenerate, { target: 'dark' }] as const;
    const before = refine(pair, ...args);
    const edited = { ...pair, light: paint(pair.light, { chart1: '#123456' }) } as ThemePair;
    expect(() => acceptRefinement(before, 1, request(edited, ...args))).toThrow(/changed/);
  });
});
