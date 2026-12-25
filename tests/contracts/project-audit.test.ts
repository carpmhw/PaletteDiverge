import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { auditProjectCss, canonicalJson, contrastRatio, inventoryProjectCss } from '../../packages/color-engine/src/index.ts';
import { auditReportSchema, auditReviewSchema } from '../../packages/palette-schema/src/project-audit.ts';
import { tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { AuditReview } from '../../packages/palette-schema/src/project-audit.ts';

type Choice = { mode?: AuditReview['entries'][number]['mode']; role?: string; over?: string };
const bytes = (css: string) => new TextEncoder().encode(css);
// 獨立實作 Björn Ottosson 的 OKLab 公式，避免用受測程式驗證自己。
const oklab = (left: string, right: string) => {
  const [a, b] = [left, right].map((hex) => {
    const [r, g, blue] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * blue);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * blue);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * blue);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  });
  return Math.hypot(...a.map((value, index) => value - b[index]));
};

// 以變數名稱指定審閱結果；未指定的沿用清單建議，:root 預設為深色，測試才能只寫關心的部分。
function review(css: string, choices: Record<string, Choice> = {}, extra: object = {}) {
  const { review } = inventoryProjectCss(bytes(css));
  return { ...review, ...extra, entries: review.entries.map((entry) => ({ ...entry, mode: entry.mode ?? 'dark', ...choices[entry.name] })) };
}
const audit = (css: string, choices?: Record<string, Choice>, extra?: object) => auditProjectCss(bytes(css), review(css, choices, extra));
const names = (refs: readonly { name: string }[]) => refs.map(({ name }) => name);
const basic = ':root{\n--background:#101010;\n--surface:#181818;\n--text:#f0f0f0;\n--accent:#6b9cff;\n--on-accent:#101010;\n}';

describe('清單與審閱', () => {
  test('清單附來源雜湊與待確認的審閱草稿；模式未確認前不能執行', () => {
    const inventory = inventoryProjectCss(bytes(':root{--text:#ffffff}\n.dark{--text:#eeeeee;--gap:4px}'));
    expect(inventory.source.sha256).toBe(createHash('sha256').update(':root{--text:#ffffff}\n.dark{--text:#eeeeee;--gap:4px}').digest('hex'));
    expect(inventory.review.entries).toEqual([
      { line: 1, column: 7, scope: ':root', name: '--text', mode: null, role: 'text' },
      { line: 2, column: 7, scope: '.dark', name: '--text', mode: 'dark', role: 'text' },
    ]);
    expect(inventory.skipped).toMatchObject([{ reason: 'value', name: '--gap' }]);
    expect(() => auditProjectCss(bytes(':root{--text:#ffffff}\n.dark{--text:#eeeeee;--gap:4px}'), inventory.review)).toThrow(/entries\[0\]\.mode/);
  });

  test('來源異動、找不到的項目、重複項目與格式錯誤都拒絕', () => {
    const approved = review(basic);
    const reject = (value: unknown, message: RegExp, css = basic) => expect(() => auditProjectCss(bytes(css), value)).toThrow(message);
    reject(approved, /changed since this review/, `${basic}\n`);
    reject({ ...approved, entries: [{ ...approved.entries[0], line: 99 }] }, /Line 99: --background \(:root\) is not in the CSS/);
    reject({ ...approved, entries: [{ ...approved.entries[0], name: '--other' }] }, /--other/);
    reject({ ...approved, entries: [approved.entries[0], approved.entries[0]] }, /more than once/);
    reject({ ...approved, schemaVersion: 2 }, /schemaVersion/);
    reject({ ...approved, extra: true }, /extra/);
    reject({ ...approved, canvas: { dark: '#00000080' } }, /canvas/);
    reject({ ...approved, entries: [{ ...approved.entries[0], role: 'nope' }] }, /role/);
  });

  test('無效清單的規則不進入健檢：不產生虛假的 21:1，指向它的舊審閱清單被拒絕', () => {
    for (const selector of ['.dark, ', '.dark, :unknown ']) {
      const css = `${selector}{--text:#ffffff}\n.dark{--background:#000000;--copy:var(--text)}`;
      const report = audit(css);
      expect(names(report.sides.dark!.colors)).toEqual(['--background']);
      expect(report.summary).toMatchObject({ outcome: 'nothing-checked', checked: 0, complete: false });
      const old = review(css);
      old.entries.unshift({ line: 1, column: selector.length + 2, scope: '.dark', name: '--text', mode: 'dark', role: 'text' });
      expect(() => auditProjectCss(bytes(css), old)).toThrow(/Line 1: --text \(\.dark\) is not in the CSS\. List the variables again/);
    }
  });

  test('同模式同角色的不同值須先解決；同值可並存', () => {
    const css = ':root{--text:#ffffff;--ink:#eeeeee;--foreground:#ffffff}';
    expect(() => audit(css)).toThrow(/dark text.*--text.*--ink|dark text.*--ink.*--text/);
    expect(names(audit(css, { '--ink': { mode: 'ignore' } }).sides.dark!.colors)).toEqual(['--text', '--foreground']);
    expect(audit(css, { '--ink': { mode: 'light' } }).sides.light!.colors).toHaveLength(1);
  });

  test('保留來源與授權，未填時為 null；報告不含原文', () => {
    const css = ':root{--text:#ffffff;--secret:rgb(1 2 3)} .card{content:"私有內容";--x:#123456}';
    const report = audit(css, {}, { source: { ...review(css).source, origin: 'brand.css', license: 'MIT' } });
    expect(report.source).toMatchObject({ origin: 'brand.css', license: 'MIT' });
    expect(audit(css).source).toMatchObject({ origin: null, license: null });
    expect(JSON.stringify(report)).not.toMatch(/私有內容|rgb\(|excerpt/);
    expect(report.skipped).toEqual([{ line: 1, column: 22, reason: 'function', name: '--secret' }, { line: 1, column: 64, reason: 'selector', name: '--x' }]);
  });
});

describe('逐模式報告', () => {
  test('列出未映射、未審閱、忽略與缺少對側，順序不受審閱清單排列影響', () => {
    const css = ':root{--text:#111111;--brand-x:#223344;--skip-me:#445566;--later:#556677}\n.dark{--text:#eeeeee;--background:#101010}';
    const approved = review(css, { '--brand-x': { mode: 'light' }, '--skip-me': { mode: 'ignore' } });
    approved.entries[0].mode = 'light';
    approved.entries = approved.entries.filter(({ name }) => name !== '--later');
    const report = auditProjectCss(bytes(css), approved);
    expect(names(report.sides.light!.colors)).toEqual(['--text', '--brand-x']);
    expect(names(report.sides.light!.unmapped)).toEqual(['--brand-x']);
    expect(names(report.unreviewed)).toEqual(['--later']);
    expect(names(report.ignored)).toEqual(['--skip-me']);
    expect(report.missingCounterparts).toEqual([
      { mode: 'dark', missing: 'light', role: 'background', name: '--background', line: 2, column: 22, scope: '.dark' },
      { mode: 'light', missing: 'dark', name: '--brand-x', line: 1, column: 22, scope: ':root' },
    ]);
    expect(report.summary).toMatchObject({ unmapped: 1, unreviewed: 1, missingCounterparts: 2, complete: false });
    const reversed = auditProjectCss(bytes(css), { ...approved, entries: approved.entries.toReversed() });
    expect(canonicalJson(reversed)).toBe(canonicalJson(report));
    expect(auditReportSchema.parse(JSON.parse(canonicalJson(report)))).toEqual(report);
  });

  test('both 同時列入兩種模式', () => {
    const report = audit(basic, Object.fromEntries(['--background', '--surface', '--text', '--accent', '--on-accent'].map((name) => [name, { mode: 'both' as const }])));
    expect(report.sides.dark).toEqual(report.sides.light);
    expect(report.missingCounterparts).toEqual([]);
  });

  test('正規化後相同列為重複；只由引用共用同一定義的標為 shared', () => {
    const css = ':root{--a:#ABCDEF;--b:#abcdefff;--c:var(--d);--d:#102030;--e:#abcdef80}\n[data-theme="light"]{--f:#abcdef}';
    const { duplicates } = audit(css).sides.dark!;
    expect(duplicates.map(({ hex, shared, members }) => [hex, shared, names(members)])).toEqual([
      ['#abcdef', false, ['--a', '--b']], ['#102030', true, ['--c', '--d']]]);
  });

  test('選擇器清單裡的同一筆宣告只算一次，不列為重複、未映射或缺少對側的多筆', () => {
    const css = '.dark,[data-theme="dark"]{--background:#101010;--text:#ffffff;--mystery:#3366ff;--tint:#3366ff}';
    const { sides, missingCounterparts, summary } = audit(css);
    expect(sides.dark!.colors).toHaveLength(8);
    expect(sides.dark!.duplicates.map(({ hex, shared, members }) => [hex, shared, names(members)])).toEqual([['#3366ff', false, ['--mystery', '--tint']]]);
    expect(names(sides.dark!.unmapped)).toEqual(['--mystery', '--tint']);
    expect(names(missingCounterparts)).toEqual(['--background', '--text', '--mystery', '--tint']);
    expect(summary).toMatchObject({ unmapped: 2, missingCounterparts: 4 });
  });

  test('引用各自指向不同定義時不算共用', () => {
    const ignored = { '--a': { mode: 'ignore' as const }, '--b': { mode: 'ignore' as const } };
    const shared = (css: string) => audit(css, ignored).sides.dark!.duplicates.map((group) => group.shared);
    expect(shared(':root{--p:var(--a);--q:var(--b);--a:#111111;--b:#111111}')).toEqual([false]);
    expect(shared(':root{--p:#111111;--q:var(--b);--b:#111111}')).toEqual([false]);
    expect(shared(':root{--p:var(--a);--q:var(--r);--r:var(--a);--a:#111111}')).toEqual([true]);
  });

  test('近似以 OKLab 0.02 為界（不含），不合併也不重複列出相同色值', () => {
    const gray = (value: number) => `#${value.toString(16).padStart(2, '0').repeat(3)}`;
    const base = gray(0x80);
    const beyond = Array.from({ length: 40 }, (_, step) => gray(0x80 + step)).find((hex) => oklab(base, hex) >= 0.02)!;
    const within = gray(Number.parseInt(beyond.slice(1, 3), 16) - 1);
    const css = (other: string) => `:root{--one:${base};--two:${other};--three:${base}}`;
    const near = audit(css(within)).sides.dark!;
    expect(near.similar).toEqual([{ left: expect.objectContaining({ name: '--one', hex: base }), right: expect.objectContaining({ name: '--two', hex: within }), distance: expect.closeTo(oklab(base, within), 5) }]);
    expect(near.colors).toHaveLength(3);
    expect(audit(css(beyond)).sides.dark!.similar).toEqual([]);
  });

  test('半透明色在同底色合成後比較；缺底層時列為無法比較', () => {
    const css = ':root{--background:#000000;--surface:#ffffff;--one:#ffffff80;--two:#808080}';
    const choices = { '--one': { over: 'background' } };
    expect(audit(css, choices).sides.dark!.similar).toMatchObject([{ left: { name: '--one' }, right: { name: '--two' }, over: 'background' }]);
    expect(audit(css, { '--one': { over: 'surface' } }).sides.dark!.similar).toMatchObject([{ left: { name: '--surface' }, right: { name: '--one' }, over: 'surface' }]);
    const unknown = audit(css);
    expect(unknown.sides.dark!.similar).toEqual([]);
    expect(names(unknown.sides.dark!.withoutBackdrop)).toEqual(['--one']);
    expect(unknown.summary.complete).toBe(false);
  });

  test('近似清單有上限，保留距離最小者並計入省略數', () => {
    const css = `:root{${Array.from({ length: 60 }, (_, index) => `--c${index}:#8080${(0x40 + index).toString(16)};`).join('')}}`;
    const { similar, similarOmitted } = audit(css).sides.dark!;
    const colors = Array.from({ length: 60 }, (_, index) => `#8080${(0x40 + index).toString(16)}`);
    const all = colors.flatMap((left, index) => colors.slice(index + 1).map((right) => oklab(left, right))).filter((distance) => distance < 0.02).sort((a, b) => a - b);
    expect(similar).toHaveLength(200);
    expect(similar.length + similarOmitted).toBe(all.length);
    expect(similar.at(-1)!.distance).toBeCloseTo(all[199], 5);
  });
});

describe('對比與互動狀態', () => {
  const row = (checks: readonly { foreground: string; background: string; state: string }[], key: string) =>
    checks.find(({ foreground, background, state }) => `${foreground}/${background}/${state}` === key);

  test('量測已映射的色對，缺少的狀態標為未驗證，不宣稱合格', () => {
    const { sides, summary } = audit(basic);
    const { checks, unverified } = sides.dark!;
    expect(row(checks, 'onAccent/accent/default')).toEqual({
      foreground: 'onAccent', background: 'accent', state: 'default', usage: 'text', foregroundHex: '#101010', backgroundHex: '#6b9cff', layers: ['accent'],
      ratio: contrastRatio('#101010', '#6b9cff'), required: 4.5, pass: true, enhanced: { normal: true, large: true },
    });
    expect(row(checks, 'accent/surface/default')).toMatchObject({ usage: 'fill', required: 3 });
    expect(row(checks, 'accent/surface/default')).not.toHaveProperty('enhanced');
    for (const [key, missing] of [['onAccent/accentHover/hover', 'accentHover'], ['onAccent/accentActive/active', 'accentActive'], ['focusRing/surface/focus', 'focusRing']]) {
      expect(row(unverified, key), key).toMatchObject({ missing: [missing] });
      expect(row(checks, key), key).toBeUndefined();
    }
    expect(summary).toMatchObject({ outcome: 'no-known-failures', failed: 0, complete: false });
    expect(summary.unverified).toBe(unverified.length);
  });

  test('hover、active 與 focus 映射後各自判定，失敗項與建議分列', () => {
    const css = `${basic.slice(0, -1)}--accent-hover:#202020;--accent-active:#8ab4ff;--focus:#1a1a1a}`;
    const { sides, summary } = audit(css);
    const { checks, suggestions } = sides.dark!;
    expect(row(checks, 'onAccent/accentHover/hover')).toMatchObject({ pass: false });
    expect(row(checks, 'onAccent/accentActive/active')).toMatchObject({ pass: true });
    expect(row(checks, 'focusRing/surface/focus')).toMatchObject({ pass: false, required: 3 });
    expect(summary.outcome).toBe('failed');
    expect(suggestions).toHaveLength(summary.failed);
    expect(row(suggestions, 'onAccent/accentHover/hover')).toEqual({ foreground: 'onAccent', background: 'accentHover', state: 'hover', action: 'increase-lightness-separation' });
  });

  test('半透明底色缺底層時未驗證；補上底層或畫布後以合成色判定', () => {
    const css = ':root{--text:#ffffff;--surface:#ffffff20;--accent:#3366ff80;--on-accent:#ffffff}';
    const missing = audit(css).sides.dark!;
    expect(row(missing.unverified, 'text/surface/default')).toMatchObject({ missing: ['background'] });
    expect(row(missing.unverified, 'onAccent/accent/default')).toMatchObject({ missing: ['background'] });
    const translucent = `${css.slice(0, -1)};--background:#101010cc}`;
    expect(row(audit(translucent).sides.dark!.unverified, 'text/surface/default')).toMatchObject({ missing: ['canvas'] });
    const { checks } = audit(translucent, {}, { canvas: { dark: '#000000' } }).sides.dark!;
    expect(row(checks, 'text/surface/default')).toMatchObject({ layers: ['surface', 'background', 'canvas'], ratio: contrastRatio('#ffffff', '#ffffff20', '#101010cc', '#000000') });
    expect(row(checks, 'onAccent/accent/default')).toMatchObject({ layers: ['accent', 'surface', 'background', 'canvas'], ratio: contrastRatio('#ffffff', '#3366ff80', '#ffffff20', '#101010cc', '#000000') });
    const direct = audit(translucent, { '--accent': { over: 'background' } }, { canvas: { dark: '#000000' } }).sides.dark!;
    expect(row(direct.checks, 'onAccent/accent/default')).toMatchObject({ layers: ['accent', 'background', 'canvas'] });
  });

  test('半透明填色以審閱指定的底層檢查：白底上的白色主色不能借用黑色表面通過', () => {
    const css = ':root{--background:#ffffff;--surface:#000000;--accent:#ffffff80;--on-accent:#000000}';
    const { sides, summary } = audit(css, { '--accent': { over: 'background' } });
    const { checks, unverified, suggestions } = sides.dark!;
    expect(checks.filter(({ foreground }) => foreground === 'accent')).toEqual([{
      foreground: 'accent', background: 'background', state: 'default', usage: 'fill', foregroundHex: '#ffffff80', backgroundHex: '#ffffff', layers: ['background'],
      ratio: 1, required: 3, pass: false,
    }]);
    expect(row(checks, 'onAccent/accent/default')).toMatchObject({ layers: ['accent', 'background'], ratio: 21, pass: true });
    expect(unverified.filter(({ foreground }) => foreground === 'accent')).toEqual([]);
    expect(suggestions).toEqual([{ foreground: 'accent', background: 'background', state: 'default', action: 'increase-lightness-separation' }]);
    expect(summary).toMatchObject({ outcome: 'failed', failed: 1 });
    // 未指定底層或不透明時，仍以固定預覽的表面檢查。
    expect(row(audit(css).sides.dark!.checks, 'accent/surface/default')).toMatchObject({ pass: true, ratio: contrastRatio('#ffffff80', '#000000') });
    expect(row(audit(css.replace('#ffffff80', '#ffffffff'), { '--accent': { over: 'background' } }).sides.dark!.checks, 'accent/surface/default')).toMatchObject({ ratio: 21, pass: true });
  });

  test('各互動狀態各自使用自己的底層：hover 缺層時未驗證，active 沿用預設表面', () => {
    const css = ':root{--background:#ffffff;--surface:#000000;--accent:#ffffff80;--accent-hover:#ffffff80;--accent-active:#ffffff80;--on-accent:#000000}';
    const { checks, unverified } = audit(css, { '--accent': { over: 'background' }, '--accent-hover': { over: 'surfaceRaised' } }).sides.dark!;
    expect(row(unverified, 'accentHover/surfaceRaised/hover')).toMatchObject({ usage: 'fill', missing: ['surfaceRaised'] });
    expect(row(unverified, 'onAccent/accentHover/hover')).toMatchObject({ missing: ['surfaceRaised'] });
    expect(checks.some(({ state }) => state === 'hover')).toBe(false);
    expect(row(checks, 'accentActive/surface/active')).toMatchObject({ layers: ['surface'], ratio: contrastRatio('#ffffff80', '#000000'), pass: true });
    expect(row(checks, 'onAccent/accentActive/active')).toMatchObject({ layers: ['accentActive', 'surface'] });
  });

  test('填色指定的底層本身半透明時，繼續往下合成；循環仍拒絕', () => {
    const css = ':root{--background:#ffffff;--surface:#00000080;--surface-raised:#00000080;--accent:#ffffff80}';
    expect(row(audit(css, { '--accent': { over: 'surfaceRaised' } }).sides.dark!.checks, 'accent/surfaceRaised/default')).toMatchObject({
      layers: ['surfaceRaised', 'surface', 'background'], ratio: contrastRatio('#ffffff80', '#00000080', '#00000080', '#ffffff') });
    expect(() => audit(css, { '--accent': { over: 'surface' }, '--surface': { over: 'surfaceRaised' } })).toThrow(/layer.*itself/i);
  });

  test('底層互相疊放時拒絕', () => {
    expect(() => audit(':root{--text:#ffffff;--surface:#ffffff20;--background:#00000080}', { '--background': { over: 'surface' } })).toThrow(/layer.*itself/i);
  });

  test('加強文字：5:1 仍通過基本檢查，另列未達 7:1、達大字 4.5:1', () => {
    const gray = Array.from({ length: 256 }, (_, value) => `#${value.toString(16).padStart(2, '0').repeat(3)}`).find((hex) => contrastRatio(hex, '#000000') >= 5)!;
    const { checks } = audit(`:root{--background:#000000;--text:${gray}}`).sides.dark!;
    expect(row(checks, 'text/background/default')).toMatchObject({ pass: true, enhanced: { normal: false, large: true } });
    expect(row(audit(':root{--background:#000000;--text:#5a5a5a}').sides.dark!.checks, 'text/background/default')).toMatchObject({ pass: false, enhanced: { normal: false, large: false } });
  });

  test('沒有可核對的色對時不算通過；全部核對且無缺漏才算完整', () => {
    expect(audit(':root{--mystery:#123456}').summary).toMatchObject({ outcome: 'nothing-checked', checked: 0, complete: false });
    expect(audit(`${basic}\n.card{color:#ff0000}`).summary.skipped).toBe(1);
    const every = tokenRoles.map((role) => `--${role}:${/^(on|focusRing|text|border|accent)/.test(role) && role !== 'onAccent' ? '#ffffff' : '#000000'};`).join('');
    const css = `:root{${every}--gap:4px}`;
    const choices = Object.fromEntries(tokenRoles.map((role) => [`--${role}`, { mode: 'both' as const, role }]));
    expect(audit(css, choices).summary).toMatchObject({ unverified: 0, unmapped: 0, missingCounterparts: 0, skipped: 1, complete: true });
    expect(audit(`${css}\n.card{--x:#ff0000}`, choices).summary.complete).toBe(false);
    // 只有版面、沒有顏色的規則不影響完整度，即使選擇器只有部分瀏覽器支援。
    expect(audit(`${css}\nselect::picker-icon{padding:0}video:buffering{opacity:1}`, choices).summary.complete).toBe(true);
  });
});

test('審閱 v1 可重讀，未填欄位不補預設值', () => {
  const approved = review(basic, { '--accent': { over: 'surface' } }, { canvas: { light: '#FFFFFF' } });
  const parsed = auditReviewSchema.parse(approved);
  expect(parsed).toEqual({ ...approved, canvas: { light: '#ffffff' } });
});
