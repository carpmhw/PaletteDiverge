import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { buildPalette, contrastRatio, importPalette, importThemePair, inspectProjectPalette } from '../../packages/color-engine/src/index.ts';
import { exportFrameworkCss } from '../../packages/palette-export/src/index.ts';
import { parseIntegrationProfile, tokenRoles } from '../../packages/palette-schema/src/index.ts';
import { frameworkMappingDraft, parseFrameworkMapping } from '../../packages/palette-schema/src/framework-mapping.ts';

const json = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../examples/explorer/${name}`, import.meta.url), 'utf8'));
const pair = importThemePair(json('theme-pair.json'));
const both = ['dark', 'light'] as const;
const golden = (name: string) => `./goldens/framework/${name}.css`;

describe('框架色彩匯出', () => {
  test.each([
    ['tailwind-pair', 'tailwind-v4', pair], ['tailwind-dark', 'tailwind-v4', pair.dark], ['tailwind-light', 'tailwind-v4', pair.light],
    ['shadcn-pair', 'shadcn', pair], ['shadcn-dark', 'shadcn', pair.dark], ['shadcn-light', 'shadcn', pair.light],
  ] as const)('%s 與金樣相同', async (name, framework, theme) => {
    await expect(exportFrameworkCss(theme, frameworkMappingDraft(framework, both)).css).toMatchFileSnapshot(golden(name));
  });

  test('Tailwind 預設側另寫 :root 且排在前面；改為預設深色時互換', () => {
    const mapping = frameworkMappingDraft('tailwind-v4', both);
    const light = exportFrameworkCss(pair, mapping).css;
    expect(light).toMatch(/:root,\n\[data-theme="light"\] \{[\s\S]*\n\[data-theme="dark"\] \{[\s\S]*@theme inline \{/);
    const dark = exportFrameworkCss(pair, { ...mapping, defaultMode: 'dark' }).css;
    expect(dark).toMatch(/:root,\n\[data-theme="dark"\] \{[\s\S]*\n\[data-theme="light"\] \{/);
    expect(light).toContain('--color-surface-raised: var(--pd-surface-raised);');
  });

  test('單側只輸出自己的作用域，並列出未涵蓋的模式', () => {
    const dark = exportFrameworkCss(pair.dark, frameworkMappingDraft('shadcn', both));
    expect(dark.css).toMatch(/\.dark \{/);
    expect(dark.css).not.toMatch(/:root|light|@theme/);
    expect(dark.uncoveredModes).toEqual(['light']);
    const tailwind = exportFrameworkCss(pair.dark, frameworkMappingDraft('tailwind-v4', both));
    expect(tailwind.reviews.map(({ scopes }) => scopes)).toEqual([['[data-theme="dark"]']]);
    expect(tailwind.css).not.toContain(':root');
    for (const { hex } of Object.values(pair.light.tokens)) if (!Object.values(pair.dark.tokens).some((token) => token.hex === hex)) expect(dark.css).not.toContain(hex);
  });

  test('審閱逐模式列出來源、固定值、缺漏與作用域，前景依配對重算', () => {
    const { reviews } = exportFrameworkCss(pair, frameworkMappingDraft('shadcn', both));
    expect(reviews.map(({ mode, scopes }) => [mode, scopes])).toEqual([['light', [':root']], ['dark', ['.dark']]]);
    const [light] = reviews;
    expect(light.variables).toContainEqual({ name: 'primary', variable: '--primary', role: 'accent', hex: pair.light.tokens.accent.hex });
    expect(light.absentTargets).toEqual(['chart-5']);
    expect(light.unmapped).toContain('success');
    const check = light.checks.find(({ foreground, background }) => foreground === 'primary-foreground' && background === 'primary')!;
    expect(check).toMatchObject({ required: 4.5, pass: true, ratio: contrastRatio(pair.light.tokens.onAccent.hex, pair.light.tokens.accent.hex) });
    expect(light.checks.some(({ foreground, background }) => foreground === 'ring' && background === 'card')).toBe(true);
    expect(light.unverified).toEqual([]);
    expect(light.unpaired).toEqual(['border', 'input', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'sidebar-border']);
  });

  test('固定值與衍生角色沿用共用解析；專案檢查不過就不輸出', () => {
    const variables = [{ name: 'background', role: 'background' }, { name: 'nav', role: 'navBackground' }, { name: 'nav-foreground', role: 'navText' }, { name: 'tag', hex: '#f6e27a' }];
    const mapping = parseFrameworkMapping({ schemaVersion: 1, framework: 'tailwind-v4', defaultMode: 'dark', prefix: 'site', modes: { dark: { variables } } });
    const { css, reviews } = exportFrameworkCss(pair.dark, mapping);
    expect(css).toMatch(/--site-nav: #[\da-f]{6};/);
    expect(css).toContain('--site-tag: #f6e27a;');
    expect(reviews[0].unpaired).toEqual(['background', 'tag']);
    expect(reviews[0]).toMatchObject({ adminSource: 'derived', checks: [{ foreground: 'nav-foreground', background: 'nav', required: 4.5, pass: true }] });
    const profile = parseIntegrationProfile({ schemaVersion: 1, modes: { dark: { maxChroma: { accent: 0 } } } });
    expect(inspectProjectPalette(pair.dark, profile).checks[0].pass).toBe(false);
    expect(() => exportFrameworkCss(pair, frameworkMappingDraft('tailwind-v4', both), profile)).toThrow(/Project checks failed for dark; CSS was not exported\. Failed: maxChroma\.accent\./);
  });

  test('模式不符、必要色對或目標色對失敗時指出模式與原因', () => {
    expect(() => exportFrameworkCss(pair, frameworkMappingDraft('shadcn', ['dark']))).toThrow(expect.objectContaining({ code: 'INVALID_INPUT', message: expect.stringMatching(/does not cover light/) }));
    const draft = frameworkMappingDraft('shadcn', ['dark']);
    const low = { ...draft, modes: { dark: { variables: draft.modes.dark!.variables.map((entry) => entry.name === 'card-foreground' ? { name: entry.name, role: 'surfaceRaised' as const } : entry) } } };
    expect(() => exportFrameworkCss(pair.dark, low)).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED', message: expect.stringMatching(/for dark: card-foreground \/ card \d\.\d\d < 4\.5/) }));
    const tokens = { ...pair.dark.tokens, text: pair.dark.tokens.background };
    const broken = buildPalette(pair.dark, tokens);
    expect(() => exportFrameworkCss(broken, draft)).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED', message: expect.stringMatching(/pairs failed for dark: text \/ background/) }));
  });

  test('半透明底色不推測疊層，列為未驗證', () => {
    const source = json('palette.json') as { tokens: Record<string, { hex: string }> };
    const palette = importPalette(source);
    const translucent = { ...palette, tokens: { ...palette.tokens, surfaceHover: { ...palette.tokens.surfaceHover, hex: `${palette.tokens.surfaceHover.hex.slice(0, 7)}f0` } } };
    const { reviews, css } = exportFrameworkCss(translucent, frameworkMappingDraft('shadcn', ['dark']));
    expect(reviews[0].unverified).toContainEqual({ foreground: 'accent-foreground', background: 'accent', required: 4.5 });
    expect(css).toMatch(/--accent: #[\da-f]{6}f0;/);
  });

  test('草稿涵蓋的每個角色值都原樣輸出', () => {
    const { reviews } = exportFrameworkCss(pair.light, frameworkMappingDraft('tailwind-v4', ['light']));
    expect(reviews[0].variables.map(({ hex }) => hex)).toEqual(tokenRoles.map((role) => pair.light.tokens[role].hex));
    expect(reviews[0].unmapped).toEqual([]);
  });
});
