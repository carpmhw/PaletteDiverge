import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { importThemePair } from '../../packages/color-engine/src/index.ts';
import { compareFrameworkCss, exportFrameworkCss } from '../../packages/palette-export/src/index.ts';
import { frameworkMappingDraft } from '../../packages/palette-schema/src/framework-mapping.ts';

const pair = importThemePair(JSON.parse(readFileSync(new URL('../../examples/explorer/theme-pair.json', import.meta.url), 'utf8')));
const both = ['dark', 'light'] as const;
const bytes = (css: string) => new TextEncoder().encode(css);
const shadcn = exportFrameworkCss(pair, frameworkMappingDraft('shadcn', both));
const tailwind = exportFrameworkCss(pair, frameworkMappingDraft('tailwind-v4', both));
const compare = (expected: typeof shadcn, css: string) => compareFrameworkCss(expected, bytes(css));
const accent = { dark: pair.dark.tokens.accent.hex, light: pair.light.tokens.accent.hex };

describe('框架變數比對', () => {
  test.each([['shadcn', shadcn], ['tailwind-v4', tailwind]] as const)('%s 套用原輸出時全部相符，色對重算結果與匯出相同', (_, expected) => {
    const result = compare(expected, `@import "tailwindcss";\n@custom-variant dark (&:is(.dark *));\n${expected.css}\n@layer base { * { @apply border-border; } }\n`);
    expect(result.summary).toMatchObject({ changed: 0, missing: 0, unresolved: 0, extra: 0, failed: 0, matched: true });
    for (const { mode, checks, unverified } of expected.reviews) expect(result.sides[mode]).toMatchObject({ checks, unverified });
    expect(result.aliases.same).toHaveLength(expected.aliases.length);
  });

  test('一個錯色、一個未解析與一個額外變數分別列出，且不宣告吻合', () => {
    const css = shadcn.css.replace(`--primary: ${accent.dark}`, '--primary: #123456')
      .replace(/(\.dark \{[\s\S]*?)--ring: #[\da-f]+/, '$1--ring: oklch(0.7 0.1 200)').replace('.dark {', '.dark {\n  --brand-glow: #abcdef;');
    const { sides, summary } = compare(shadcn, css);
    expect(sides.dark!.changed).toMatchObject([{ name: '--primary', scope: '.dark', expected: accent.dark, actual: '#123456', line: expect.any(Number) }]);
    expect(sides.dark!.unresolved).toMatchObject([{ name: '--ring', reason: 'function', expected: pair.dark.tokens.focusRing.hex }]);
    expect(sides.dark!.extra).toMatchObject([{ name: '--brand-glow', hex: '#abcdef', scope: '.dark' }]);
    expect(sides.dark!.missing).toEqual([]);
    expect(sides.light).toMatchObject({ changed: [], unresolved: [], extra: [] });
    expect(sides.dark!.checks.find(({ foreground }) => foreground === 'primary-foreground')).toMatchObject({ pass: false });
    expect(sides.dark!.unverified).toContainEqual({ foreground: 'ring', background: 'background', required: 3 });
    expect(summary).toMatchObject({ changed: 1, unresolved: 1, extra: 1, matched: false });
  });

  test('基準差異：缺少的列為新增，另一側有值也不補；原有變數只列出', () => {
    const { sides, summary } = compare(shadcn, `:root { --background: ${pair.light.tokens.background.hex.toUpperCase()}; --primary: var(--brand); --brand: #010203; --radius: 0.5rem; }`);
    expect(sides.light!.same.map(({ name }) => name)).toEqual(['--background']);
    expect(sides.light!.changed).toMatchObject([{ name: '--primary', actual: '#010203' }]);
    expect(sides.light!.extra).toMatchObject([{ name: '--brand', hex: '#010203' }, { name: '--radius', value: '0.5rem' }]);
    expect(sides.dark!.missing).toHaveLength(shadcn.reviews[1].variables.length);
    expect(sides.dark!.same).toEqual([]);
    expect(summary.matched).toBe(false);
  });

  test('沒有任何色值的檔案仍可比對', () => {
    expect(compare(shadcn, '').summary).toMatchObject({ same: 0, extra: 0, missing: 2 * shadcn.reviews[0].variables.length, matched: false });
  });

  test('舊式 HSL 通道明示不相容，寫在 @layer 內也認得', () => {
    const direct = compare(shadcn, ':root { --primary: 222.2 47.4% 11.2%; }');
    expect(direct.sides.light!.unresolved).toMatchObject([{ name: '--primary', reason: 'channels' }]);
    const layered = compare(shadcn, '@layer base { :root { --primary: 222.2 47.4% 11.2%; --ring: #ffffff; } }');
    expect(layered.sides.light!.unresolved).toMatchObject([{ name: '--primary', reason: 'channels' }, { name: '--ring', reason: 'at-rule' }]);
    expect([direct.summary.channels, layered.summary.channels, compare(shadcn, shadcn.css).summary.channels]).toEqual([true, true, false]);
  });

  test('重複宣告、後置的 :root、優先權更高與其他作用域的同名變數都不算吻合', () => {
    expect(compare(shadcn, `:root { --primary: #111111; }\n${shadcn.css}`).sides.light!.unresolved).toMatchObject([{ name: '--primary', reason: 'ambiguous' }]);
    const late = compare(shadcn, `${shadcn.css.slice(shadcn.css.indexOf('.dark {'))}\n${shadcn.css.slice(0, shadcn.css.indexOf('.dark {'))}`);
    expect(late.sides.dark!.unresolved.every(({ reason }) => reason === 'overridden')).toBe(true);
    expect(late.sides.dark!.unresolved.length).toBeGreaterThan(20);
    expect(late.sides.light!.unresolved).toEqual([]);
    expect(compare(shadcn, `${shadcn.css}:root.dark { --primary: #111111; }`).sides.dark!.unresolved).toMatchObject([{ name: '--primary', reason: 'ambiguous' }]);
    const other = compare(shadcn, `${shadcn.css}[data-theme="dark"] { --primary: #111111; }\n@media print { :root { --ring: #000000; } }`);
    expect(other.elsewhere).toMatchObject([{ name: '--primary', reason: 'other-scope' }, { name: '--ring', reason: 'at-rule' }]);
    expect(other.summary).toMatchObject({ changed: 0, unresolved: 0, matched: false });
  });

  test('Tailwind 別名分開核對：指向錯誤、非 inline、缺少與命名空間重設', () => {
    const at = tailwind.css.indexOf('@theme inline');
    const aliased = (theme: string) => compare(tailwind, tailwind.css.slice(0, at) + theme);
    const theme = tailwind.css.slice(at);
    expect(aliased(theme.replace('var(--pd-accent)', 'var(--pd-link)')).aliases.changed).toMatchObject([{ name: '--color-accent', expected: 'var(--pd-accent)', actual: 'var(--pd-link)', inline: true }]);
    expect(aliased(theme.replace('@theme inline', '@theme')).aliases.changed).toHaveLength(tailwind.aliases.length);
    expect(aliased(theme.replace(/ {2}--color-link: .*\n/, '')).aliases.missing).toEqual([{ name: '--color-link', expected: 'var(--pd-link)' }]);
    expect(aliased(theme.replace('{', '{\n  --color-*: initial;')).summary.matched).toBe(true);
    expect(aliased(`${theme}@theme { --color-*: initial; }`).aliases.missing).toHaveLength(tailwind.aliases.length);
    expect(aliased(theme.replace('var(--pd-accent)', 'var( --pd-accent )').replace('@theme inline', '@theme static inline')).summary.matched).toBe(true);
    expect(aliased('').summary).toMatchObject({ changed: 0, aliasesMissing: tailwind.aliases.length, matched: false });
  });

  test('Tailwind 預設側的兩個作用域分開核對', () => {
    const css = tailwind.css.replace(':root,\n[data-theme="light"]', '[data-theme="light"]');
    const { sides } = compare(tailwind, css);
    expect(sides.light!.missing.every(({ scope }) => scope === ':root')).toBe(true);
    expect(sides.light!.same.every(({ scope }) => scope === '[data-theme="light"]')).toBe(true);
    expect(sides.light!.checks).toEqual([]);
  });

  test('只輸出深色時不核對淺色，並指出未比對的模式', () => {
    const dark = exportFrameworkCss(pair.dark, frameworkMappingDraft('shadcn', both));
    const result = compare(dark, `:root { --primary: #ff0000; }\n${dark.css}`);
    expect(Object.keys(result.sides)).toEqual(['dark']);
    expect(result.notCompared).toEqual(['light']);
    expect(result.summary).toMatchObject({ changed: 0, matched: true });
  });

  test('沿用健檢的大小與編碼限制；無名稱的語法問題不宣告吻合', () => {
    expect(() => compareFrameworkCss(shadcn, new Uint8Array(256 * 1024 + 1))).toThrow(/256 KiB/);
    expect(() => compareFrameworkCss(shadcn, new Uint8Array([0xff, 0xfe]))).toThrow(/UTF-8/);
    const broken = compare(shadcn, `${shadcn.css}/* 未關閉`);
    expect(broken.syntax).toHaveLength(1);
    expect(broken.summary.matched).toBe(false);
  });

  // 下列檔案在瀏覽器或 Tailwind 中都會顯示別的顏色；任何一項被判為相符，複驗就失去意義。
  const dark = pair.dark.tokens.background.hex;
  test.each<[string, typeof shadcn, (css: string) => string]>([
    ['!important 的 :root', shadcn, (css) => css.replace(/(--background: #[\da-f]+);/, '$1 !important;')],
    ['Tailwind 格式中 !important 的 :root', tailwind, (css) => css.replace(/(--pd-background: #[\da-f]+);/, '$1 !important;')],
    ['與 body 共用的規則', shadcn, (css) => css.replace(':root {', ':root, body {')],
    ['引用的變數被後面的 :root 蓋過', shadcn, (css) => `${css.replace(`--background: ${dark}`, `--base: ${dark}; --background: var(--base)`)}:root { --base: #ff0000; }`],
    ['引用的變數被優先權較高的規則蓋過', shadcn, (css) => `${css.replace(`--background: ${dark}`, `--base: ${dark}; --background: var(--base)`)}:root.dark { --base: #ff0000; }`],
    ['引用鏈末端在 @media 中改寫', shadcn, (css) => `${css.replace(/--background: (#[\da-f]+)/, '--a: $1; --base: var(--a); --background: var(--base)')}@media all { :root { --a: #ff0000; } }`],
    ['@property 登錄的名稱', shadcn, (css) => `${css}@property --background { syntax: "<color>"; inherits: false; initial-value: #ff0000; }`],
    ['別名被較小的命名空間重設', tailwind, (css) => `${css}@theme { --color-background-*: initial; }`],
    ['以跳脫字元寫成的重設', tailwind, (css) => `${css}@theme { --color-\\*: initial; }`],
    ['以跳脫字元寫成的別名', tailwind, (css) => `${css}@theme inline { --color-back\\67 round: #ff0000; }`],
    ['@media 內的 @theme', tailwind, (css) => `${css}@media all { @theme inline { --color-background: #ff0000; } }`],
    ['shadcn 別名仍包著 hsl()', shadcn, (css) => `${css}@theme inline { --color-background: hsl(var(--background)); }`],
    ['shadcn 別名指向其他變數', shadcn, (css) => `${css}@theme inline { --color-background: var(--card); }`],
    ['以 @apply 改寫變數', shadcn, (css) => `${css}@layer base { body { @apply p-2 [--background:#f00]; } }`],
    ['背景專用的色彩命名空間', tailwind, (css) => `${css}@theme { --background-color-background: #ff0000; }`],
    ['文字專用的色彩命名空間', shadcn, (css) => `${css}@theme { --text-color-foreground: #ff0000; }`],
    ['shadcn 別名之後又被重設', shadcn, (css) => `${css}@theme inline { --color-background: var(--background); }\n@theme { --color-*: initial; }`],
    ['帶 !important 的重設', tailwind, (css) => `${css}@theme { --color-*: initial !important; }`],
    ['別名的變數名稱中有空白', tailwind, (css) => css.replace('var(--pd-background)', 'var(--pd-back ground)')],
    ['重要性不同的高優先權規則', shadcn, () => {
      const { css } = exportFrameworkCss(pair, frameworkMappingDraft('shadcn', both));
      const [light] = css.match(/:root \{[\s\S]*?\n\}/)!;
      const [own] = css.match(/\.dark \{[\s\S]*?\n\}/)!;
      return `${own.replaceAll(';', ' !important;')}\n${own.replace('.dark', ':root.dark')}\n${light.replaceAll(';', ' !important;')}`;
    }],
    ['以跳脫字元寫成的 @property', shadcn, (css) => `${css}@property --back\\67 round { syntax: "<color>"; inherits: false; initial-value: #f00; }`],
    ['外層 @media theme(default) 的別名', tailwind, (css) => {
      const at = css.indexOf('@theme inline');
      return `${css.slice(0, at)}@theme { --color-background: #ff0000; }\n@media theme(default) { ${css.slice(at)} }`;
    }],
    ['元件樣式仍把變數當成色彩通道', shadcn, (css) => `${css}body { background: hsl( var(--background) / 0.5); }`],
  ])('%s 不得判為相符', (_, expected, edit) => {
    const css = edit(expected.css);
    expect(css).not.toBe(expected.css);
    expect(compare(expected, css).summary.matched).toBe(false);
  });

  test.each<[string, typeof shadcn, (css: string) => string]>([
    ['同側都標示 !important', shadcn, (css) => css.replace(/;/g, ' !important;')],
    ['與 :host 共用的規則', shadcn, (css) => css.replace(':root {', ':root, :host {')],
    ['引用同作用域的變數', shadcn, (css) => css.replace(`--background: ${dark}`, `--base: ${dark}; --background: var(--base)`)],
    ['shadcn 模板的 inline 別名', shadcn, (css) => `${css}@theme inline { --color-background: var(--background); --radius-lg: var(--radius); }`],
    ['較早的別名已被正確的別名取代', tailwind, (css) => `@theme inline { --color-background: #ff0000; }\n${css}`],
    ['後面的 default 別名不取代既有別名', tailwind, (css) => `${css}@theme default { --color-background: #ff0000; }`],
    ['壓縮成三位的 HEX', shadcn, (css) => css.replaceAll('#ffffff', '#FFF').replaceAll('#000000', '#000')],
    ['其他主題寫法給出相同的值', shadcn, (css) => css.replace('.dark {', '.dark, [data-theme="dark"] {')],
    ['CRLF 與 BOM', shadcn, (css) => `\ufeff${css.replaceAll('\n', '\r\n')}`],
  ])('%s 仍為相符', (_, expected, edit) => {
    const css = edit(expected.css);
    expect(css).not.toBe(expected.css);
    expect(compare(expected, css)).toMatchObject({ summary: { matched: true }, elsewhere: [] });
  });

  test('只輸出深色時，淺色以跳脫字元寫成的 !important 仍會被指出', () => {
    const dark = exportFrameworkCss(pair.dark, frameworkMappingDraft('shadcn', both));
    const result = compare(dark, `:root { --background: #ff0000 !\\69mportant; }\n${dark.css}`);
    expect(result.sides.dark!.unresolved).toMatchObject([{ name: '--background', reason: 'overridden' }]);
  });

  test('指出通道寫法的位置，數值已換成 HEX 之後仍提醒', () => {
    const result = compare(shadcn, `${shadcn.css}@theme inline { --color-primary: hsl(var(--primary)); }`);
    expect(result.summary.channels).toBe(true);
    expect(result.elsewhere).toMatchObject([{ name: '--primary', reason: 'channels' }]);
    expect(result.aliases.changed).toMatchObject([{ name: '--color-primary', expected: 'var(--primary)', actual: 'hsl(var(--primary))' }]);
    expect(compare(shadcn, ':root { --primary: 34 85 200; }').sides.light!.unresolved).toMatchObject([{ reason: 'channels' }]);
  });

  // 專用命名空間與共用別名採同一標準：須 inline 且引用同名變數，否則巢狀主題會停在根元素的顏色。
  const special = (theme: string) => compare(tailwind, `${tailwind.css}${theme}`);
  test.each([
    ['非 inline', '@theme { --background-color-accent: var(--pd-accent); }'],
    ['static 但非 inline', '@theme static { --background-color-accent: var(--pd-accent); }'],
    ['inline 但指向其他變數', '@theme inline { --background-color-accent: var(--pd-link); }'],
    ['帶預設值的引用', '@theme inline { --background-color-accent: var(--pd-accent, #ff0000); }'],
    ['後面的非 inline 取代正確的宣告', '@theme inline { --background-color-accent: var(--pd-accent); }\n@theme { --background-color-accent: var(--pd-accent); }'],
    ['--text-* 重設不會清除的文字顏色', '@theme { --text-*: initial; --text-color-accent: #4b2bad; }\n@theme { --text-*: initial; }'],
    ['重設之後又宣告', '@theme { --background-color-*: initial; }\n@theme { --background-color-accent: var(--pd-accent); }'],
  ])('專用別名 %s 時指出位置，相關色對不列為通過', (_, theme) => {
    const { summary, elsewhere, sides, aliases } = special(theme);
    const source = `${tailwind.css}${theme}`;
    const name = theme.includes('--text-color-accent') ? '--text-color-accent' : '--background-color-accent';
    const before = source.slice(0, source.lastIndexOf(name)).split('\n');
    expect(summary.matched).toBe(false);
    expect(elsewhere).toEqual([{ line: before.length, column: before.at(-1)!.length + 1, name, reason: 'at-rule' }]);
    expect(aliases).toMatchObject({ changed: [], missing: [] });
    for (const side of [sides.dark!, sides.light!]) {
      expect(side.checks.some(({ foreground, background }) => foreground === 'accent' || background === 'accent')).toBe(false);
      expect(side.unverified).toContainEqual({ foreground: 'on-accent', background: 'accent', required: 4.5 });
      expect(side.checks).toContainEqual(expect.objectContaining({ foreground: 'text', background: 'background', pass: true }));
    }
  });

  test.each([
    ['inline 且引用正確', '@theme inline { --background-color-accent: var(--pd-accent); }'],
    ['引用內有合法空白與註解', '@theme static inline { --background-color-accent: var(\n  --pd-accent /* 主色 */ ); }'],
    ['以跳脫字元引用', '@theme inline { --background-color-accent: var(--pd-accen\\74 ); }'],
    ['後面的 default 不取代正確的宣告', '@theme inline { --background-color-accent: var(--pd-accent); }\n@theme default { --background-color-accent: var(--pd-accent); }'],
    ['錯誤的宣告已被重設', '@theme { --background-color-accent: var(--pd-accent); }\n@theme { --background-color-*: initial; }'],
    ['與本主題無關的名稱', '@theme { --background-color-hero: var(--pd-accent); }'],
    ['網站自訂、不屬於 Tailwind 的命名空間', '@theme { --brand-color-accent: #ff0000; }'],
    ['單獨寫成 initial 而移除', '@theme { --background-color-accent: #ff0000; }\n@theme { --background-color-accent: initial; }'],
    ['只有 initial', '@theme { --background-color-accent: initial; }'],
  ])('專用別名 %s 時仍為相符', (_, theme) => {
    const result = special(theme);
    expect(result).toMatchObject({ elsewhere: [], summary: { matched: true, unverified: compare(tailwind, tailwind.css).summary.unverified } });
  });

  test('共用別名非 inline、指錯或被清除時，只有相關色對改列未驗證', () => {
    const changed = compare(tailwind, tailwind.css.replace('--color-accent: var(--pd-accent)', '--color-accent: var(--pd-link)'));
    const missing = compare(tailwind, tailwind.css.replace(/ {2}--color-accent: .*\n/, ''));
    for (const { sides } of [changed, missing]) for (const side of Object.values(sides)) {
      expect(side.checks.some(({ foreground, background }) => foreground === 'accent' || background === 'accent')).toBe(false);
      expect(side.checks.length).toBeGreaterThan(0);
    }
  });

  test('共用別名單獨寫成 initial 時視為已移除', () => {
    expect(compare(tailwind, `${tailwind.css}@theme { --color-accent: initial; }`).aliases.missing).toEqual([{ name: '--color-accent', expected: 'var(--pd-accent)' }]);
    expect(compare(shadcn, `${shadcn.css}@theme inline { --color-primary: var(--primary); }\n@theme { --color-primary: initial; }`).aliases.changed).toMatchObject([{ name: '--color-primary' }]);
  });

  test('以跳脫字元覆寫變數與直接覆寫得到相同結果，位置指向原文', () => {
    const at = shadcn.css.split('\n').length;
    for (const name of ['\\2d -primary', '-\\2d primary', '--pr\\69mary', '--\\70 rimary', '--primar\\000079']) {
      const result = compare(shadcn, `${shadcn.css}.dark { ${name}: #121212; }`);
      const direct = compare(shadcn, `${shadcn.css}.dark { --primary: #121212; }`);
      expect(result.sides, name).toEqual(direct.sides);
      expect(result.summary).toEqual(direct.summary);
      expect(result.sides.dark!.unresolved).toMatchObject([{ name: '--primary', reason: 'ambiguous', line: at, column: 9 }]);
      expect(result.sides.dark!.checks.some(({ background }) => background === 'primary')).toBe(false);
      expect(result.summary.matched).toBe(false);
    }
  });

  test('跳脫的引用、@property、@apply、色彩通道與命名空間都依還原後的名稱判斷', () => {
    const { dark } = accent;
    const base = shadcn.css.replace(`--primary: ${dark}`, `--b\\61se: ${dark};\n  --primary: var(\\2d -base)`);
    expect(base).not.toBe(shadcn.css);
    expect(compare(shadcn, base).summary).toMatchObject({ matched: true, unresolved: 0 });
    for (const [css, name] of [
      ['@property \\2d -primary { syntax: "<color>"; inherits: false; initial-value: #f00; }', '--primary'],
      ['body { @apply [\\2d-primary:#f00]; }', '--primary'],
      ['body { @apply [&_[--primary:#f00]]; }', '--primary'],
      ['body { color: hsl(var(\\2d -primary)); }', '--primary'],
      ['@theme { \\2d -background-color-primary: #ff0000; }', '--background-color-primary'],
      ['@media print { .dark { \\2d -primary: #121212; } }', '--primary'],
    ]) expect(compare(shadcn, `${shadcn.css}${css}`), css).toMatchObject({ summary: { matched: false }, elsewhere: [{ name, column: css.search(/\\2d|@property|\[(?=--|\\)|hsl/) + 1 }] });
  });

  test('註解、字串與大小寫不同的跳脫名稱不影響主色核對', () => {
    const clean = compare(shadcn, shadcn.css);
    for (const extra of ['/* .dark { \\2d -primary: #121212; } */', '.note::after { content: ".dark { \\2d -primary: #121212; }"; }', '.note { content: "@property --primary [--primary:#f00] hsl(var(--primary))"; }']) {
      expect(compare(shadcn, `${shadcn.css}${extra}`)).toMatchObject({ sides: clean.sides, elsewhere: [], summary: clean.summary });
    }
    const cased = compare(shadcn, `${shadcn.css}.dark { \\2d -Primary: #121212; }`);
    expect(cased.sides.dark).toMatchObject({ extra: [{ name: '--Primary', hex: '#121212' }], checks: clean.sides.dark!.checks, unresolved: [] });
    expect(cased.summary.matched).toBe(true);
  });

  const pairKey = ({ foreground, background }: { foreground: string; background: string }) => `${foreground}/${background}`;
  const clean = compare(shadcn, shadcn.css);
  // 色對只能出現在 checks 或 unverified 其中一處，且兩者合計與提案相同；摘要由兩份清單加總。
  const consistent = ({ sides, summary }: typeof clean) => {
    for (const { mode, pairs } of shadcn.reviews) {
      const side = sides[mode]!;
      expect([...side.checks, ...side.unverified].map(pairKey).sort()).toEqual(pairs.map(pairKey).sort());
    }
    const all = Object.values(sides);
    expect(summary.checked).toBe(all.flatMap(({ checks }) => checks).length);
    expect(summary.unverified).toBe(all.flatMap(({ unverified }) => unverified).length);
    expect(summary.failed).toBe(all.flatMap(({ checks }) => checks).filter(({ pass }) => !pass).length);
  };

  test('@layer 內可能的覆寫：保留位置，深色主色對只列未驗證，淺色照常量測', () => {
    const css = `${shadcn.css}@layer base { .dark { --primary: #121212 !important; } }`;
    const result = compare(shadcn, css);
    expect(result.elsewhere).toEqual([{ line: shadcn.css.split('\n').length, column: 23, name: '--primary', reason: 'at-rule' }]);
    expect(result.sides.dark!.same.some(({ name }) => name === '--primary')).toBe(true);
    expect(result.sides.dark!.unverified.map(pairKey)).toEqual(['primary-foreground/primary']);
    expect(result.sides.dark!.checks).toEqual(clean.sides.dark!.checks.filter(({ background }) => background !== 'primary'));
    expect(result.sides.light).toEqual(clean.sides.light);
    expect(result.summary).toMatchObject({ matched: false, unverified: 1, checked: clean.summary.checked - 1, failed: 0 });
    consistent(result);
  });

  test.each<[string, string, ('dark' | 'light')[]]>([
    [':root 也可能蓋過深色', '@media print { :root { --primary: #121212; } }', ['dark', 'light']],
    ['只限淺色的屬性', '@media print { [data-theme="light"] { --primary: #121212; } }', ['light']],
    ['巢狀在深色規則內的條件', '.dark { @media print { --primary: #121212; } }', ['dark']],
    ['無法判定模式的選擇器', '@layer base { .dark, .card { --primary: #121212; } }', ['dark', 'light']],
    ['一般選擇器', '.card { --primary: #121212; }', ['dark', 'light']],
    ['清單中混有其他選擇器', '.dark, .card { --ring: #121212; }', ['dark', 'light']],
    ['@property 登錄', '@property --primary { syntax: "*"; inherits: false; }', ['dark', 'light']],
    ['本格式不使用的深色作用域', '[data-theme="dark"] { --primary: #121212; }', ['dark']],
    ['深色內的後代選擇器', '.dark .card { --primary: #121212; }', ['dark']],
    ['深色內的巢狀規則', '.dark { .card { --primary: #121212; } }', ['dark']],
    ['深色內的巢狀狀態', '@layer base { .dark { &:hover > .x { --primary: #121212; } } }', ['dark']],
    ['深色規則中的 @apply', '.dark { @apply p-2 [--primary:#121212]; }', ['dark']],
    ['深色與其後代共用的規則', '.dark, .dark .card { --ring: #121212; }', ['dark']],
    ['相鄰的兄弟元素不在深色內', '.dark + .card { --primary: #121212; }', ['dark', 'light']],
    ['否定或函式選擇器', '.dark { :not(&) { --primary: #121212; } }', ['dark', 'light']],
    ['深色內再切回淺色', '.dark [data-theme="light"] { --primary: #121212; }', ['dark', 'light']],
    ['當成色彩通道使用', 'body { color: hsl(var(--primary)); }', ['dark', 'light']],
  ])('不確定的範圍依作用域判斷：%s', (_, extra, affected) => {
    const result = compare(shadcn, `${shadcn.css}${extra}`);
    const target = extra.includes('--ring') ? 'ring' : 'primary';
    for (const mode of both) {
      const measured = result.sides[mode]!.checks.some(({ foreground, background }) => foreground === target || background === target);
      expect(measured, mode).toBe(!affected.includes(mode));
    }
    expect(result.summary.matched).toBe(false);
    consistent(result);
  });

  // Tailwind 輸出支援巢狀主題：深色頁內的淺色區塊，其中的元素同時位於兩個作用域之內。
  test.each<[string, string, ('dark' | 'light')[]]>([
    ['深色內的後代', '[data-theme="dark"] .card { --pd-accent: #ffffff; }', ['dark', 'light']],
    ['淺色內的後代', '[data-theme="light"] .card { --pd-accent: #ffffff; }', ['dark', 'light']],
    ['巢狀規則', '[data-theme="dark"] { .card { --pd-accent: #ffffff; } }', ['dark', 'light']],
    ['圖層內的後代', '@layer base { [data-theme="dark"] * { --pd-accent: #ffffff; } }', ['dark', 'light']],
    ['後代規則中的條件', '[data-theme="dark"] .card { @media print { --pd-accent: #ffffff; } }', ['dark', 'light']],
    ['後代規則中的 @apply', '[data-theme="dark"] .card { @apply [--pd-accent:#ffffff]; }', ['dark', 'light']],
    ['主題元素本身', '@layer base { [data-theme="dark"] { --pd-accent: #ffffff; } }', ['dark']],
    ['主題元素本身的條件', '[data-theme="dark"] { @media print { --pd-accent: #ffffff; } }', ['dark']],
    ['主題元素本身的 @apply', '[data-theme="dark"] { @apply [--pd-accent:#ffffff]; }', ['dark']],
  ])('巢狀主題的影響範圍：%s', (_, extra, affected) => {
    for (const defaultMode of both) {
      const expected = exportFrameworkCss(pair, { ...frameworkMappingDraft('tailwind-v4', both), defaultMode });
      const result = compare(expected, `${expected.css}${extra}`);
      const measured = both.filter((mode) => result.sides[mode]!.checks.some(({ foreground, background }) => foreground === 'accent' || background === 'accent'));
      expect(measured, defaultMode).toEqual(both.filter((mode) => !affected.includes(mode)));
      expect(result.summary.matched).toBe(false);
    }
  });

  test('其他作用域與檔案中的實際值不同時，即使等於提案值也要指出', () => {
    const { dark } = accent;
    const css = shadcn.css.replace(`--primary: ${dark}`, '--primary: #000000').replace(/(\.dark \{[\s\S]*?--primary-foreground: )#[\da-f]+/, '$1#ffffff');
    const result = compare(shadcn, `${css}[data-theme="dark"] { --primary: ${dark}; }`);
    expect(result.elsewhere).toMatchObject([{ name: '--primary', scope: '[data-theme="dark"]', reason: 'other-scope' }]);
    expect(result.sides.dark!.unverified.map(pairKey)).toEqual(['primary-foreground/primary']);
    consistent(result);
  });

  test('覆寫影響引用來源時，所有相依色對各列一次未驗證；獨立色對的已知失敗照常計數', () => {
    const { background, foreground } = Object.fromEntries(shadcn.reviews.find(({ mode }) => mode === 'dark')!.variables.map(({ name, hex }) => [name, hex]));
    const [light, dark] = [shadcn.css.slice(0, shadcn.css.indexOf('.dark {')), shadcn.css.slice(shadcn.css.indexOf('.dark {'))];
    const css = `${light}${dark.replace(`--background: ${background}`, `--base: ${background};\n  --background: var(--base)`).replace(/--primary-foreground: #[\da-f]+/, `--primary-foreground: ${accent.dark}`)}`;
    const before = compare(shadcn, css);
    expect(before.summary).toMatchObject({ failed: 1, unverified: 0 });
    const result = compare(shadcn, `${css}@layer base { .dark { --base: ${foreground} !important; } }`);
    expect(result.sides.dark!.unverified.map(pairKey).sort()).toEqual(before.sides.dark!.checks.filter((entry) => pairKey(entry).split('/').includes('background')).map(pairKey).sort());
    expect(result.sides.dark!.checks.filter(({ pass }) => !pass).map(pairKey)).toEqual(['primary-foreground/primary']);
    expect(result.sides.light).toEqual(before.sides.light);
    expect(result.summary.failed).toBe(1);
    consistent(result);
  });
});
