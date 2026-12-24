import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import { parseCssMapping, tokenRoles } from '../../packages/palette-schema/src/index.ts';
import { frameworkMappingDraft, isReservedTailwindName, parseFrameworkMapping } from '../../packages/palette-schema/src/framework-mapping.ts';
import type { AuditReview } from '../../packages/palette-schema/src/project-audit.ts';

type Source = { name: string; role?: string; hex?: string };
const tailwind = (modes: Record<string, Source[]>, extra: object = {}) => ({
  schemaVersion: 1, framework: 'tailwind-v4', defaultMode: 'light',
  modes: Object.fromEntries(Object.entries(modes).map(([mode, variables]) => [mode, { variables }])), ...extra,
});
const basic: Source[] = [{ name: 'background', role: 'background' }, { name: 'foreground', role: 'text' }];

describe('框架映射 v1', () => {
  test('草稿可直接通過契約；Tailwind 涵蓋全部角色，shadcn/ui 涵蓋必要變數', () => {
    const draft = parseFrameworkMapping(frameworkMappingDraft('tailwind-v4', ['dark', 'light']));
    expect(draft).toMatchObject({ framework: 'tailwind-v4', defaultMode: 'light', prefix: 'pd' });
    expect(draft.modes.dark!.variables.map(({ role }) => role)).toEqual([...tokenRoles]);
    expect(draft.modes.dark!.variables.slice(0, 4).map(({ name }) => name)).toEqual(['background', 'surface', 'surface-raised', 'surface-hover']);
    const shadcn = parseFrameworkMapping(frameworkMappingDraft('shadcn', ['dark']));
    expect(Object.keys(shadcn.modes)).toEqual(['dark']);
    expect(shadcn).not.toHaveProperty('prefix');
    expect(shadcn.modes.dark!.variables).toContainEqual({ name: 'primary-foreground', role: 'onAccent' });
    expect(parseFrameworkMapping(frameworkMappingDraft('tailwind-v4', ['dark'])).defaultMode).toBe('dark');
  });

  test('固定值與衍生角色可作為來源，HEX 正規化為小寫', () => {
    const parsed = parseFrameworkMapping(tailwind({ dark: [...basic, { name: 'tag', hex: '#F6E27A' }, { name: 'nav', role: 'navBackground' }, { name: 'link-ink', role: 'accentText' }] }));
    expect(parsed.modes.dark!.variables.slice(2)).toEqual([{ name: 'tag', hex: '#f6e27a' }, { name: 'nav', role: 'navBackground' }, { name: 'link-ink', role: 'accentText' }]);
  });

  test('健檢樣本兩側變數不同時，指出缺少的模式與名稱', () => {
    const review = JSON.parse(readFileSync(new URL('../../examples/explorer/site-review.json', import.meta.url), 'utf8')) as AuditReview;
    const side = (mode: string, names?: string[]) => review.entries.filter((entry) => entry.mode === mode && entry.role && (!names || names.includes(entry.name)))
      .map(({ name, role }) => ({ name: name.slice(2), role }));
    expect(() => parseFrameworkMapping(tailwind({ dark: side('dark'), light: side('light') }))).toThrow(/dark is missing primary-hover, brand/);
    const shared = side('dark').map(({ name }) => `--${name}`);
    expect(Object.keys(parseFrameworkMapping(tailwind({ dark: side('dark'), light: side('light', shared) })).modes)).toEqual(['dark', 'light']);
  });

  test.each<[string, unknown, RegExp]>([
    ['名稱重複', tailwind({ dark: [...basic, { name: 'background', role: 'surface' }] }), /unique[\s\S]*modes\.dark/],
    ['沒有來源', tailwind({ dark: [{ name: 'background' }] }), /exactly one source[\s\S]*modes\.dark/],
    ['兩個來源', tailwind({ dark: [{ name: 'background', role: 'text', hex: '#ffffff' }] }), /exactly one source/],
    ['未知角色', tailwind({ dark: [{ name: 'background', role: 'canvas' }] }), /modes\.dark\.variables\[0\]\.role/],
    ['半透明固定色', tailwind({ dark: [{ name: 'background', hex: '#ffffff80' }] }), /opaque HEX/],
    ['帶有 -- 的名稱', tailwind({ dark: [{ name: '--background', role: 'background' }] }), /modes\.dark\.variables\[0\]\.name/],
    ['Tailwind 內建工具類名稱', tailwind({ dark: [{ name: 'base', role: 'background' }] }), /built-in Tailwind utility/],
    ['會覆寫 Tailwind 主題變數的前綴', tailwind({ dark: basic }, { prefix: 'color' }), /prefix/],
    ['沒有模式', tailwind({}), /at least one mode/],
    ['沒有預設側', { ...tailwind({ dark: basic }), defaultMode: undefined }, /defaultMode/],
    ['Tailwind v3', { ...tailwind({ dark: basic }), framework: 'tailwind-v3' }, /tailwind-v4/],
    ['其他契約版本', { ...tailwind({ dark: basic }), schemaVersion: 2 }, /schemaVersion/],
    ['CSS 映射欄位', { ...tailwind({ dark: basic }), selector: 'data-theme' }, /selector/],
    ['shadcn/ui 缺少必要變數', { ...frameworkMappingDraft('shadcn', ['dark']), modes: { dark: { variables: basic } } }, /dark is missing card, card-foreground/],
    ['shadcn/ui 不支援的名稱', { ...frameworkMappingDraft('shadcn', ['dark']), modes: { dark: { variables: [...frameworkMappingDraft('shadcn', ['dark']).modes.dark!.variables, { name: 'primry', role: 'accent' }] } } }, /primry/],
    ['shadcn/ui 預設深色', { ...frameworkMappingDraft('shadcn', ['dark']), defaultMode: 'dark' }, /:root for light/],
    ['shadcn/ui 帶前綴', { ...frameworkMappingDraft('shadcn', ['dark']), prefix: 'pd' }, /prefix/],
  ])('拒絕%s', (_, input, message) => {
    expect(() => parseFrameworkMapping(input)).toThrow(message);
  });

  test('框架映射與既有 CSS 映射互不混用', () => {
    expect(() => parseCssMapping(frameworkMappingDraft('shadcn', ['dark', 'light']))).toThrow(/framework/);
  });

  test('保留名稱涵蓋 Tailwind 4 內建的非色彩工具類，且不擋既有角色名稱', async () => {
    const require = createRequire(import.meta.url);
    const entry = require.resolve('tailwindcss').replace(/lib\.js$/, 'lib.mjs');
    const { __unstable__loadDesignSystem: load } = await import(pathToFileURL(entry).href) as {
      __unstable__loadDesignSystem: (css: string, options: object) => Promise<{ getClassList(): [string, unknown][] }>;
    };
    const design = await load('@import "tailwindcss";', { base: import.meta.dirname, loadStylesheet: async (_: string, base: string) => {
      const path = require.resolve('tailwindcss/index.css');
      return { path, base, content: readFileSync(path, 'utf8') };
    } });
    const classes = design.getClassList().map(([name]) => name);
    // 以內建色 red-500 找出所有接受顏色的工具類；black、white 與色階可由使用者刻意改寫，不算衝突。
    const roots = classes.filter((name) => /^[a-z].*-red-500$/.test(name)).map((name) => name.slice(0, -'red-500'.length));
    const suffixes = new Set(classes.flatMap((name) => roots.filter((root) => name.startsWith(root)).map((root) => name.slice(root.length)))
      .filter((name) => /^[a-z][a-z0-9-]*$/.test(name) && !/^(?:black|white)$|-(?:50|[1-9]00|950)$/.test(name)));
    expect(suffixes.size).toBeGreaterThan(200);
    expect([...suffixes].filter((name) => !isReservedTailwindName(name))).toEqual([]);
    // 舊版漸層名稱仍可使用，但不在類別清單中。
    expect(isReservedTailwindName('gradient-to-t')).toBe(true);
    const drafts = (['tailwind-v4', 'shadcn'] as const).flatMap((framework) => frameworkMappingDraft(framework, ['dark']).modes.dark!.variables);
    expect(drafts.filter(({ name }) => isReservedTailwindName(name))).toEqual([]);
  });
});
