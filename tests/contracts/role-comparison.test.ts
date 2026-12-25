import { describe, expect, it } from 'vitest';
import {
  buildPalette, canonicalJson, compareThemes, contrastRatio, explore, exploreThemes, simulateVision,
} from '../../packages/color-engine/src/index.ts';
import type { ComparedSide } from '../../packages/color-engine/src/index.ts';
import { tokenFromHex } from '../../packages/color-engine/src/generation.ts';
import { tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { Palette, ThemePair, TokenRole } from '../../packages/palette-schema/src/index.ts';

const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
const [first, second] = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 }).palettes);
const [pair] = (json(exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 })) as { pairs: ThemePair[] }).pairs;
const paint = (palette: Palette, changes: Partial<Record<TokenRole, string>>) => buildPalette(palette,
  { ...palette.tokens, ...Object.fromEntries(Object.entries(changes).map(([role, hex]) => [role, tokenFromHex(hex)])) });
const compared = (...args: Parameters<typeof compareThemes>) => {
  const [side] = compareThemes(...args);
  expect(side.status).toBe('compared');
  return side as ComparedSide;
};
const role = (side: ComparedSide, name: TokenRole) => side.roles.find((entry) => entry.role === name)!;
// 由 token 的 oklch 字串獨立換算，不借用比較函式。
const lab = (hex: string) => {
  const [l, c, h] = tokenFromHex(hex).oklch.slice(6, -1).split(' ').map(Number);
  return { l, c, a: c * Math.cos(h * Math.PI / 180), b: c * Math.sin(h * Math.PI / 180) };
};

describe('逐角色差異', () => {
  it('列出全部角色的前後 HEX、OKLab 距離、明度差與彩度差', () => {
    const side = compared(first, second);
    expect(side.roles.map((entry) => entry.role)).toEqual([...tokenRoles]);
    for (const { role: name, before, after, difference } of side.roles) {
      expect([before, after]).toEqual([first.tokens[name].hex, second.tokens[name].hex]);
      const [a, b] = [lab(before!), lab(after!)];
      expect(difference!.color).toBeCloseTo(Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b), 6);
      expect(difference!.lightness).toBeCloseTo(b.l - a.l, 6);
      expect(difference!.chroma).toBeCloseTo(b.c - a.c, 6);
    }
  });

  it('同一組比較沒有任何變更；方向對調時差值反號', () => {
    const same = compared(first, first);
    expect(same.summary.changed).toEqual([]);
    expect(same.roles.every(({ difference }) => difference!.color === 0)).toBe(true);
    const [forward, backward] = [compared(first, second), compared(second, first)];
    expect(role(backward, 'text').difference!.lightness).toBeCloseTo(-role(forward, 'text').difference!.lightness, 12);
  });

  it('透明角色依實際底色合成後量測，並註明底色；HEX 相同但底色改變仍有可見差異', () => {
    const base = paint(first, { surface: '#202020', accent: '#ffffff80' });
    const side = compared(base, paint(base, { surface: '#404040' }));
    const accent = role(side, 'accent');
    expect(accent).toMatchObject({ before: '#ffffff80', after: '#ffffff80', over: 'surface', shown: { before: '#909090', after: '#a0a0a0' } });
    expect(accent.difference!.lightness).toBeCloseTo(lab('#a0a0a0').l - lab('#909090').l, 2);
    expect(side.summary.changed).toEqual(['surface']);
    expect(role(side, 'text')).not.toHaveProperty('over');
    // 背景透明時疊在模式畫布上。
    expect(role(compared(paint(first, { background: '#10101080' }), first), 'background')).toMatchObject({ over: 'canvas', shown: { before: '#080808' } });
  });

  it('缺角色或透明色缺底色時標為不可比較，不以零代替', () => {
    const { surface: _surface, chart1: _chart, ...rest } = paint(first, { accent: '#ffffff80' }).tokens;
    void [_surface, _chart];
    const side = compared({ mode: 'dark', tokens: rest }, first);
    expect(role(side, 'chart1')).toEqual({ role: 'chart1', after: first.tokens.chart1.hex, reason: 'missing-role' });
    expect(role(side, 'accent')).toMatchObject({ before: '#ffffff80', reason: 'missing-base' });
    expect(role(side, 'accent')).not.toHaveProperty('difference');
    expect(side.contrast.find(({ foreground, background }) => foreground === 'text' && background === 'surface')).toMatchObject({ before: null, change: null });
    expect(side.contrast.find(({ foreground, background }) => foreground === 'text' && background === 'background')!.change).not.toBeNull();
    // 少了一個底色就不知道最差值；不以剩下的底色充當。
    expect(side.worst.find(({ foreground, state }) => foreground === 'text' && state === 'default')).toMatchObject({ before: null, change: null });
    expect(side.summary).toMatchObject({ lowestText: null, charts: null });
  });
});

describe('只要求看得到的圖層', () => {
  const without = (palette: Palette, ...missing: TokenRole[]) => ({ mode: palette.mode, tokens: Object.fromEntries(Object.entries(palette.tokens).filter(([name]) => !missing.includes(name as TokenRole))) });
  const row = (side: ComparedSide, foreground: TokenRole, background: TokenRole, state = 'default') =>
    side.contrast.find((entry) => entry.foreground === foreground && entry.background === background && entry.state === state)!;

  it.each(['#000000', '#000000ff'])('不透明表面 %s 遮住缺少的背景：兩側都得到 21:1，交換基準一致', (surface) => {
    const full = paint(first, { surface, accent: '#00000080', onAccent: '#ffffff' });
    for (const side of [compared(full, without(full, 'background')), compared(without(full, 'background'), full)]) {
      expect(row(side, 'onAccent', 'accent')).toMatchObject({ before: 21, after: 21, change: 0 });
      expect(side.worst.find(({ foreground, state }) => foreground === 'onAccent' && state === 'default')).toMatchObject({ before: { ratio: 21 }, after: { ratio: 21 }, change: 0 });
    }
  });

  it('底層仍看得到時缺值只影響該側；另一側與不相依的色對照常量測', () => {
    const full = paint(first, { surface: '#00000080', accent: '#00000080', onAccent: '#ffffff' });
    const side = compared(full, without(full, 'background'));
    const measured = full.contrast.find(({ foreground, background, state }) => foreground === 'onAccent' && background === 'accent' && state === 'default')!.ratio;
    expect(row(side, 'onAccent', 'accent')).toMatchObject({ before: measured, after: null, change: null });
    expect(side.worst.find(({ foreground, state }) => foreground === 'onAccent' && state === 'default')).toMatchObject({ before: { ratio: measured }, after: null, change: null });
    expect(row(side, 'link', 'surfaceRaised').change).toBe(0);
    expect(side.summary.lowestText).toBeNull();
  });

  it('同一色對有多條疊層時，每條都要走到不透明層；任一條缺層即不可比較，否則取最差值', () => {
    // text / surface 會另外疊在 surfaceRaised 上；兩條路徑都要看到 surface 下方。
    const full = paint(first, { surface: '#00000080', surfaceRaised: '#202020', surfaceHover: '#303030' });
    for (const missing of ['background', 'surfaceRaised'] as const) {
      expect(row(compared(full, without(full, missing)), 'text', 'surface'), missing).toMatchObject({ after: null, change: null });
    }
    // surfaceHover 不透明，下方缺哪一層都不影響。
    expect(row(compared(full, without(full, 'background', 'surface', 'surfaceRaised')), 'text', 'surfaceHover', 'hover').change).toBe(0);
  });

  it('逐一拿掉每個底色：可判定的值與完整色票相同，其餘才是空值', () => {
    const variants: Palette[] = [first, ...(['surface', 'surfaceRaised', 'surfaceHover', 'accent', 'accentHover', 'success'] as const)
      .map((name) => paint(first, { [name]: `${first.tokens[name].hex}80` })), paint(first, { surface: '#10203080', surfaceRaised: '#30405080', accent: '#50607080' })];
    for (const palette of variants) {
      const opaque = (name: TokenRole) => palette.tokens[name].hex.length === 7;
      for (const missing of ['background', 'surface', 'surfaceRaised', 'surfaceHover'] as const) {
        const side = compared(palette, without(palette, missing));
        for (const { foreground, background, state, before, after } of side.contrast) {
          const label = `${foreground}/${background}/${state} 缺 ${missing}`;
          expect(before, label).toBe(palette.contrast.find((check) => check.foreground === foreground && check.background === background && check.state === state)!.ratio);
          // 直接底色缺少時必為空值；直接底色不透明且存在時必可量測。
          if (background === missing) expect(after, label).toBeNull();
          else if (opaque(background)) expect(after, label).toBe(before);
          else if (after !== null) expect(after, label).toBe(before);
        }
      }
    }
  });
});

describe('必要對比與最差狀態', () => {
  it('每個必要色對的前後值與色票報告相同，裝飾色對不列入', () => {
    const side = compared(first, second);
    const required = first.contrast.filter((check) => check.required > 0);
    expect(side.contrast).toHaveLength(required.length);
    for (const [index, { foreground, background, state, ratio }] of required.entries()) {
      const after = second.contrast.find((check) => check.foreground === foreground && check.background === background && check.state === state)!.ratio;
      expect(side.contrast[index]).toMatchObject({ foreground, background, state, before: ratio, after, change: after - ratio });
    }
  });

  it('逐狀態列出最差底色，兩側可以不同', () => {
    const base = paint(first, { background: '#101010', surface: '#181818', surfaceRaised: '#202020', surfaceHover: '#303030', text: '#eeeeee' });
    const side = compared(base, paint(base, { surfaceRaised: '#505050' }));
    const entry = side.worst.find(({ foreground, state }) => foreground === 'text' && state === 'default')!;
    expect(entry.before).toEqual({ background: 'surfaceHover', ratio: expect.closeTo(contrastRatio('#eeeeee', '#303030'), 10) });
    expect(entry.after).toEqual({ background: 'surfaceRaised', ratio: expect.closeTo(contrastRatio('#eeeeee', '#505050'), 10) });
    expect(entry.change).toBeCloseTo(entry.after!.ratio - entry.before!.ratio, 12);
    expect(side.worst.filter(({ foreground }) => foreground === 'text').map(({ state }) => state)).toEqual(['default', 'hover']);
  });
});

describe('摘要可追溯至實測值', () => {
  it('變更角色、最低文字對比與圖表提示都對得上明細或色覺模擬', () => {
    const { roles, contrast, summary } = compared(first, second);
    expect(summary.changed).toEqual(roles.filter(({ before, after }) => before !== after).map((entry) => entry.role));
    const texts = contrast.filter(({ required }) => required === 4.5);
    for (const key of ['before', 'after'] as const) {
      const { ratio, foreground, background, state } = summary.lowestText![key];
      expect(ratio).toBe(Math.min(...texts.map((entry) => entry[key]!)));
      expect(texts.find((entry) => entry.foreground === foreground && entry.background === background && entry.state === state)![key]).toBe(ratio);
    }
    for (const { vision, before, after } of summary.charts!) {
      expect(before).toEqual(simulateVision(first.tokens, vision, 'dark').similar);
      expect(after).toEqual(simulateVision(second.tokens, vision, 'dark').similar);
    }
    expect(summary.charts!.map(({ vision }) => vision)).toEqual(['protan', 'deutan', 'tritan']);
    expect(Object.keys(summary).sort()).toEqual(['changed', 'charts', 'lowestText']);
  });

  it('圖表提示分列新增與消失的難辨配對', () => {
    const base = paint(first, { chart1: '#e06060', chart2: '#e06161' });
    const { summary } = compared(base, paint(base, { chart2: '#60e0ff' }));
    for (const { added, removed } of summary.charts!) {
      expect(removed).toContainEqual(['chart1', 'chart2']);
      expect(added).not.toContainEqual(['chart1', 'chart2']);
    }
  });
});

describe('雙主題與缺側', () => {
  it('分側比較；單一主題與雙主題比較時，缺少的一側標為不可比較', () => {
    const edited = { ...pair, light: { ...paint(pair.light, { link: '#123456' }), mode: 'light' as const } };
    const [dark, light] = compareThemes(pair, edited) as ComparedSide[];
    expect([dark.mode, light.mode]).toEqual(['dark', 'light']);
    expect([dark.summary.changed, light.summary.changed]).toEqual([[], ['link']]);
    expect(compareThemes(first, pair)).toEqual([expect.objectContaining({ mode: 'dark', status: 'compared' }), { mode: 'light', status: 'missing', missing: 'base' }]);
    expect(compareThemes(pair.dark, pair.light)).toEqual([{ mode: 'dark', status: 'missing', missing: 'other' }, { mode: 'light', status: 'missing', missing: 'base' }]);
  });
});
