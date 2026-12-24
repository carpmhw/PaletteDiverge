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
});
