import { expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { adminRoles, integrationReportSchema, parseCssMapping, parseExplorationRequest, parseIntegrationProfile, parseThemeRequest, tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { IntegrationProfile } from '../../packages/palette-schema/src/index.ts';
import { exportMappedCss } from '../../packages/palette-export/src/index.ts';
import { renderPreview } from '../../packages/preview-components/src/index.ts';
import { componentChecks, contrastRatio, explore, exploreThemes, formatRatio, importPalette, inspectProjectPalette, summarizeCandidates } from '../../packages/color-engine/src/index.ts';
import { collectCandidates } from '../../packages/color-engine/src/exploration.ts';
import { projectContrast, projectSurfaceColor } from '../../packages/color-engine/src/contrast.ts';
import { canonicalHash } from '../../packages/color-engine/src/reproducibility.ts';

const profile = {
  schemaVersion: 1,
  modes: {
    dark: {
      textUsage: { accent: ['surface'] },
      avoidHues: [{ id: 'tag', roles: ['link'], from: 350, to: 10 }],
      maxChroma: { background: 0.05 },
      fixedColors: [{ id: 'label', hex: '#F6E27A', on: ['surface'], minContrast: 3 }],
    },
  },
};

test('整合設定支援模式、跨零度色相與固定色正規化', () => {
  expect(parseThemeRequest({ schemaVersion: 1, mode: 'both', seed: 'profile', integration: profile }))
    .toMatchObject({ integration: { modes: { dark: { fixedColors: [{ hex: '#f6e27a' }] } } } });
});

test.each([
  { modes: {} },
  { modes: { dark: {} } },
  { modes: { dark: { accentUsage: 'strict' } } },
  { modes: { light: { maxChroma: { ancestor: 0 } } } },
  { modes: { dark: { avoidHues: [{ id: 'tag', roles: ['link'], from: 10, to: 10 }] } } },
  { modes: { dark: { avoidHues: [profile.modes.dark.avoidHues[0], profile.modes.dark.avoidHues[0]] } } },
  { modes: { dark: { fixedColors: [{ ...profile.modes.dark.fixedColors[0], hex: '#ffffff01' }] } } },
  { modes: { dark: { fixedColors: [{ ...profile.modes.dark.fixedColors[0], awayFrom: ['link'] }] } } },
  { modes: { dark: { unknown: 'rule' } } },
  ...[{ color: 'ancestor', minContrast: 4.5 }, { color: '#2b2300ff', minContrast: 4.5 }, { color: '#2b2300', minContrast: 2 }]
    .map((textOn) => ({ modes: { dark: { fixedColors: [{ ...profile.modes.dark.fixedColors[0], textOn }] } } })),
  { modes: { dark: { avoidHues: [{ id: 'tag', roles: ['@foo'], from: 350, to: 10 }] } } },
])('拒絕無效整合設定 %#', (input) => {
  expect(() => parseThemeRequest({ schemaVersion: 1, mode: 'both', seed: 'profile', integration: { schemaVersion: 1, ...input } }))
    .toThrow(/integration\.modes/);
});

test('填色改作文字須過 4.5，透明角色要指定實際表面', () => {
  const [original] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const palette = importPalette({ ...original, tokens: {
    ...original.tokens,
    accent: { ...original.tokens.accent, hex: '#008cb5' },
    surface: { ...original.tokens.surface, hex: '#2e3144' },
    link: { ...original.tokens.link, hex: '#ff000080' },
  } });
  const checks = inspectProjectPalette(palette, { schemaVersion: 1, modes: {
    dark: {
      textUsage: { accent: ['surface'] },
      avoidHues: [{ id: 'without-surface', roles: ['link'], from: 350, to: 10 }],
      fixedColors: [{ id: 'brand', hex: '#008cb5', on: ['surface'], minContrast: 3 }],
    },
  } }).checks;
  expect(checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'textUsage.accent.surface', ratio: expect.closeTo(3.306, 3), required: 4.5, pass: false }),
    expect.objectContaining({ id: 'avoidHues.without-surface', pass: false, reason: 'Specify a compositing surface.' }),
    expect.objectContaining({ id: 'fixedColors.brand', required: 3, pass: true }),
  ]));
});

test('深淺透明色按模式底層合成，跨零度排除紅色但略過中性色', () => {
  for (const mode of ['dark', 'light'] as const) {
    const [source] = explore({ schemaVersion: 1, mode, seed: '20261205', count: 1 }).palettes;
    const palette = importPalette({ ...source, tokens: {
      ...source.tokens,
      background: { ...source.tokens.background, hex: '#80808000' },
      accent: { ...source.tokens.accent, hex: '#ff0000' },
      accentSecondary: { ...source.tokens.accentSecondary, hex: '#808080' },
    } });
    const outcome = inspectProjectPalette(palette, { schemaVersion: 1, modes: { [mode]: {
      avoidHues: [{ id: 'red', roles: ['accent', 'accentSecondary'], from: 350, to: 40 }],
      fixedColors: [{ id: 'white', hex: '#ffffff', on: ['background'], minContrast: 4.5 }],
    } } });
    expect(outcome.checks.map(({ pass }) => pass)).toEqual([false, true, mode === 'dark']);
  }
});

test('以自身為合成終點的透明表面只畫一次', () => {
  const [source] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const palette = importPalette({ ...source, tokens: {
    ...source.tokens,
    background: { ...source.tokens.background, hex: '#000000' },
    surface: { ...source.tokens.surface, hex: '#ff000080' },
  } });
  const outcome = inspectProjectPalette(palette, { schemaVersion: 1, modes: {
    dark: { maxChroma: { surface: { limit: 0.18, over: 'surface' } } },
  } });
  expect(outcome.checks).toEqual([expect.objectContaining({ id: 'maxChroma.surface', pass: true })]);
});

test('候選摘要為近中性色省略色相，最近鄰在同模式依原順序打破平手', () => {
  const [first, second] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 }).palettes;
  const [light] = explore({ schemaVersion: 1, mode: 'light', seed: '20261205', count: 1 }).palettes;
  const neutral = importPalette({
    ...first, tokens: { ...first.tokens, background: { ...first.tokens.background, hex: '#101010' } },
  });
  const summaries = summarizeCandidates([neutral, second, { ...second, id: 'tied' }, light], 'zh-TW');
  expect(summaries[0]).toMatchObject({ backgroundHue: null, backgroundChroma: 'neutral', nearest: { id: second.id } });
  expect(summaries[0].label).toContain('中性');
  expect(summarizeCandidates([neutral])[0]).toMatchObject({ label: expect.stringContaining('neutral') });
  expect(summarizeCandidates([neutral])[0].nearest).toBeUndefined();
  expect(summaries[3].nearest).toBeUndefined();
});

test('重複的候選名稱依背景明度加詞，仍重複則依候選順序加數字', () => {
  const [base] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const withBackground = (id: string, hex: string) => importPalette({
    ...base, id, tokens: { ...base.tokens, background: { ...base.tokens.background, hex } },
  });
  // #222222 的 OKLCH L 約 0.25，落在 [0.2, 0.3) 的 dim 段；#101010 / #111111 皆為 deep 段。
  const palettes = [
    withBackground('deep-a', '#101010'), withBackground('deep-b', '#111111'),
    withBackground('dim-a', '#222222'), withBackground('dim-b', '#232323'),
    importPalette({ ...base, id: 'red', tokens: { ...base.tokens, accent: { ...base.tokens.accent, hex: '#ff0000' } } }),
  ];
  const accent = summarizeCandidates([base], 'en')[0].label.split(' · ')[1];
  expect(summarizeCandidates(palettes, 'en').map(({ label }) => label)).toEqual([
    `deep neutral background · ${accent}`,
    `deep neutral background · ${accent} 2`,
    `dim neutral background · ${accent}`,
    `dim neutral background · ${accent} 2`,
    'neutral background · red accent',
  ]);
});

test('512 候選 12 組的 zh-TW 摘要名稱：未重複者與改動前逐字相同，重複者只多出明度詞或數字', () => {
  const integration = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 512, count: 12, integration });
  const labels = summarizeCandidates(palettes, 'zh-TW').map(({ label }) => label);
  // 改動前（eafc6e9）對同一輸入產生的 12 個標籤，以字面值固定。
  const baseLabels = [
    '中性底・靛主色', '黃綠底・翠綠主色', '中性底・玫紅主色', '靛底・天藍主色', '黃綠底・翠綠主色', '藍底・天藍主色',
    '天藍底・藍主色', '黃底・橙主色', '黃綠底・橙主色', '中性底・靛主色', '青底・翠綠主色', '靛底・天藍主色',
  ];
  const uniqueIndices = baseLabels.map((_, index) => index).filter((index) => baseLabels.filter((label) => label === baseLabels[index]).length === 1);
  expect(uniqueIndices).toEqual([2, 5, 6, 7, 8, 10]);
  for (const index of uniqueIndices) expect(labels[index]).toBe(baseLabels[index]);
  const duplicatedIndices = baseLabels.map((_, index) => index).filter((index) => !uniqueIndices.includes(index));
  for (const index of duplicatedIndices) {
    expect(labels[index]).toMatch(/[深暗灰]底|\s\d$/);
    expect(labels[index].replace(/(深|暗|灰)(?=底)/, '').replace(/ \d$/, '')).toBe(baseLabels[index]);
  }
  expect(new Set(labels).size).toBe(12);
});

test('同一候選觸發兩條規則只淘汰一次，paired 無合格組時保留兩模式診斷', () => {
  const request = {
    schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', candidates: 8, count: 12,
    integration: { schemaVersion: 1, modes: { dark: { maxChroma: { background: 0, surface: 0 } } } },
    locks: { background: '#081826', surface: '#102434' },
  };
  const result = exploreThemes(request);
  expect(result).toMatchObject({
    pairs: [],
    integration: { diagnostics: {
      dark: { rejectedConstraint: expect.any(Number), failures: [
        { id: 'maxChroma.background', count: expect.any(Number) },
        { id: 'maxChroma.surface', count: expect.any(Number) },
      ] },
      light: { status: 'not-applicable' },
    } },
  });
  if (result.integration?.diagnostics.dark?.status !== 'checked') throw new Error('Missing dark diagnostics');
  const { rejectedConstraint, failures } = result.integration.diagnostics.dark;
  expect(rejectedConstraint).toBeGreaterThan(0);
  expect(failures.map(({ count }) => count)).toEqual([rejectedConstraint, rejectedConstraint]);
});

test('雙主題只限制宣告的一側，另一模式的獨立排序不變', () => {
  const input = { schemaVersion: 1, mode: 'both', pairing: 'independent', seed: '20261205', count: 4 };
  const baseline = exploreThemes(input);
  const result = exploreThemes({ ...input, integration: {
    schemaVersion: 1, modes: { dark: { textUsage: { accent: ['surface'] } } },
  } });
  if (!('pairs' in result) || !('pairs' in baseline)) throw new Error('Expected theme pairs');
  expect(result.pairs).toHaveLength(4);
  expect(result.pairs.map(({ light }) => light.tokenHash)).toEqual(baseline.pairs.map(({ light }) => light.tokenHash));
  expect(result.integration?.palettes.filter(({ mode }) => mode === 'light').every(({ status }) => status === 'not-applicable')).toBe(true);
  expect(result.integration?.diagnostics.dark).toMatchObject({ status: 'checked', rejectedConstraint: expect.any(Number) });
});

test('兩側規則均生效，paired 只能使用原始索引相同的候選', () => {
  const common = { schemaVersion: 1, seed: '20261205', candidates: 128, count: 12, harmony: 'analogous',
    integration: { schemaVersion: 1, modes: {
      dark: { textUsage: { accent: ['surface'] } }, light: { maxChroma: { background: 0.03 } },
    } } };
  const result = exploreThemes({ ...common, mode: 'both', pairing: 'paired' });
  if (!('pairs' in result)) throw new Error('Expected theme pairs');
  expect(result.pairs.length).toBeGreaterThan(0);
  expect(result.integration?.diagnostics.light).toMatchObject({ status: 'checked', rejectedConstraint: expect.any(Number) });
  const [dark, light] = (['dark', 'light'] as const).map((mode) => new Map(collectCandidates(
    parseExplorationRequest({ ...common, mode }),
  ).eligible.map(({ palette, index }) => [palette.id, index])));
  for (const pair of result.pairs) expect(dark.get(pair.dark.id)).toBe(light.get(pair.light.id));
});

test('CLI 生成獨立報告及摘要，並拒絕使用不適用或不匹配的報告', () => {
  const cwd = mkdtempSync(join(tmpdir(), '整合 測試 '));
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  const fixture = fileURLToPath(new URL('../fixtures/project-integration.json', import.meta.url));
  // 從 CLI 的正式入口測退出碼和磁碟產物，避免繞過輸入與寫檔邊界。
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  try {
    const generated = run('generate', '--integration', fixture, '--summary', '--lang', 'zh-TW',
      '--seed', '20261205', '--count', '1', '--out', '工作 目錄', '--json');
    expect(generated.status, generated.stderr).toBe(0);
    const reportPath = join(cwd, '工作 目錄', 'integration-report.json');
    const report = readFileSync(reportPath, 'utf8');
    expect(JSON.parse(generated.stdout).integration).toEqual(JSON.parse(report));
    expect(JSON.parse(readFileSync(join(cwd, '工作 目錄', 'candidate-summary.json'), 'utf8'))[0].label).toContain('主色');
    const repeated = run('generate', '--integration', fixture, '--summary', '--lang', 'zh-TW',
      '--seed', '20261205', '--count', '1', '--out', '工作 目錄', '--json', '--force');
    expect(repeated.status, repeated.stderr).toBe(0);
    expect(readFileSync(reportPath, 'utf8')).toBe(report);
    expect(run('validate', '工作 目錄/palettes/001.json', '--integration', fixture).status).toBe(0);
    const edited = JSON.parse(readFileSync(join(cwd, '工作 目錄/palettes/001.json'), 'utf8'));
    edited.tokens.accent.hex = '#000000';
    writeFileSync(join(cwd, 'failed.json'), JSON.stringify(edited));
    expect(run('validate', 'failed.json', '--integration', fixture).status).toBe(3);
    expect(run('generate', '--integration', fixture, '--mode', 'light', '--out', 'bad').status).toBe(2);
    const short = run('generate', '--integration', fixture, '--seed', '20261205', '--count', '12', '--candidates', '1', '--out', 'short', '--json');
    expect(short.status).toBe(4);
    expect(JSON.parse(short.stdout).integration).toBeDefined();
    expect(run('preview', '工作 目錄', '--out', 'verified.html').status).toBe(0);
    expect(readFileSync(join(cwd, 'verified.html'), 'utf8')).toContain('Project checks passed');
    writeFileSync(reportPath, report.replace(/"profileHash":"[^"]+"/, `"profileHash":"${'0'.repeat(64)}"`));
    expect(run('preview', '工作 目錄', '--out', 'unverified.html').status).toBe(0);
    expect(readFileSync(join(cwd, 'unverified.html'), 'utf8')).toContain('Project checks unverified');
    writeFileSync(reportPath, '{');
    expect(run('preview', '工作 目錄', '--template', 'admin', '--out', 'damaged-report.html').status).toBe(0);
    expect(readFileSync(join(cwd, 'damaged-report.html'), 'utf8')).toContain('Project checks unverified');
    const map = join(cwd, 'map.json');
    writeFileSync(map, JSON.stringify({ schemaVersion: 1, modes: { dark: { variables: [{ name: '--sidebar', role: 'navBackground' }] } } }));
    const admin = join(cwd, 'admin.json');
    writeFileSync(admin, JSON.stringify({ schemaVersion: 1, modes: { dark: { roleSet: 'admin' } } }));
    const args = ['--format', 'css', '--map', map, '--out', 'mapped.css'];
    // 沒有專案設定時即時推導後台角色；另寫一份避免佔用後續案例的輸出路徑。
    const onDemand = run('export', '工作 目錄/palettes/001.json', '--format', 'css', '--map', map, '--out', 'derived.css');
    expect(onDemand.status, onDemand.stderr).toBe(0);
    expect(readFileSync(join(cwd, 'derived.css'), 'utf8')).toMatch(/--sidebar: #[0-9a-f]{6};/);
    const black = JSON.parse(readFileSync(join(cwd, '工作 目錄/palettes/001.json'), 'utf8'));
    black.tokens.background.hex = '#000000';
    writeFileSync(join(cwd, 'black.json'), JSON.stringify(black));
    const rejected = run('export', 'black.json', ...args);
    expect(rejected.status).toBe(3);
    expect(rejected.stderr).toContain('Admin role checks failed for dark; CSS was not exported.');
    expect(run('export', 'failed.json', ...args, '--integration', admin).status).toBe(3);
    expect(run('export', '工作 目錄/palettes/001.json', ...args, '--integration', admin).status).toBe(0);
    expect(readFileSync(join(cwd, 'mapped.css'), 'utf8')).toMatch(/--sidebar: #[0-9a-f]{6};/);
    expect(run('preview', '工作 目錄', '--template', 'admin', '--out', 'admin.html').status).toBe(0);
    expect(readFileSync(join(cwd, 'admin.html'), 'utf8')).toContain('Inventory register');
    // 舊版目錄沒有摘要與整合報告，後台角色即時推導；全部通過時不提醒。
    expect(run('generate', '--seed', '20261205', '--count', '1', '--out', '舊版 目錄').status).toBe(0);
    const clean = run('preview', '舊版 目錄', '--template', 'admin', '--out', 'base.html');
    expect(clean.status).toBe(0);
    expect(clean.stderr).not.toContain('admin role checks');
    expect(readFileSync(join(cwd, 'base.html'), 'utf8')).toContain('Admin layout · 19 admin roles derived on demand</p>');
    // 推導檢查失敗只提醒不視為失敗，--json 的 stdout 仍是單一文件。
    const notice = run('preview', 'black.json', '--template', 'admin', '--out', 'black.html', '--json');
    expect(notice.status).toBe(0);
    expect(notice.stderr).toContain('1 palettes have failing admin role checks: admin.navBackground.');
    expect(readFileSync(join(cwd, 'black.html'), 'utf8')).toContain('1 checks failed: admin.navBackground</p>');
    expect(JSON.parse(notice.stdout)).toMatchObject({ count: 1 });
    expect(run('preview', 'black.json', '--out', 'dashboard.html').stderr).not.toContain('admin role checks');
    expect(run('generate', '--integration', admin, '--seed', '20261205', '--count', '1', '--out', 'roles').status).toBe(0);
    expect(run('preview', 'roles', '--template', 'admin', '--out', 'roles.html').stderr).not.toContain('admin role checks');
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 15_000);

test('Admin 角色不寫入色票，可由專案報告或即時推導映射', () => {
  const withAdmin = { schemaVersion: 1, modes: { dark: { roleSet: 'admin' }, light: { roleSet: 'admin' } } } as const;
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', count: 3, integration: withAdmin });
  expect('pairs' in result && result.pairs).toHaveLength(3);
  if (!('pairs' in result)) throw new Error('Expected theme pairs');
  const pair = result.pairs[0];
  const report = result.integration?.palettes[0];
  expect(report?.checks.every(({ pass }) => pass)).toBe(true);
  expect(report?.derivedTokens).toHaveProperty('navBackground');
  expect(pair.dark.tokens).not.toHaveProperty('navBackground');
  const mapping = parseCssMapping({
    schemaVersion: 1, selector: 'root-data-theme', modes: {
      dark: { variables: [{ name: '--sidebar', role: 'navBackground' }, { name: '--nav', role: 'navBackground' },
        { name: '--tag', hex: '#F6E27A' }] },
    },
  });
  expect(() => exportMappedCss(pair, mapping, withAdmin)).toThrow(/light/);
  const output = exportMappedCss(pair.dark, mapping, withAdmin);
  const nav = report?.derivedTokens?.navBackground;
  expect(output.css).toContain(`:root[data-theme="dark"] {\n  --sidebar: ${nav};\n  --nav: ${nav};\n  --tag: #f6e27a;`);
  expect(output.css).toContain(`}\n/* Unmapped dark: background,`);
  expect(output.reviews[0].unmapped).toContain('link');
  expect(output.reviews[0].adminSource).toBe('profile');
  const derived = exportMappedCss(pair.dark, mapping);
  expect(derived.css).toContain(`--sidebar: ${nav};`);
  expect(derived.reviews[0].adminSource).toBe('derived');
  expect(derived.reviews[0].unmapped).toContain('navHover');
  const baseOnly = parseCssMapping({ schemaVersion: 1, modes: { dark: { variables: [{ name: '--panel', role: 'surface' }] } } });
  expect(exportMappedCss(pair.dark, baseOnly).reviews[0].adminSource).toBeUndefined();
  expect(pair.dark.tokens).not.toHaveProperty('navBackground');
  const black = importPalette({ ...pair.dark, tokens: { ...pair.dark.tokens, background: { ...pair.dark.tokens.background, hex: '#000000' } } });
  expect(inspectProjectPalette(black, withAdmin).checks).toContainEqual(expect.objectContaining({ id: 'admin.navBackground', pass: false }));
  expect(() => exportMappedCss(black, mapping)).toThrow(/Admin role checks failed for dark; CSS was not exported\./);
  expect(() => exportMappedCss(black, mapping, withAdmin)).toThrow(/checks failed/);
  const pairMapping = parseCssMapping({ schemaVersion: 1, modes: {
    dark: { variables: [{ name: '--panel', role: 'surface' }] },
    light: { variables: [{ name: '--panel', role: 'surface' }] },
  } });
  expect(exportMappedCss(pair, pairMapping).css.match(/^\/\* Unmapped /gm)).toHaveLength(2);
  const fullMapping = parseCssMapping({ schemaVersion: 1, modes: { dark: { variables: [...tokenRoles, ...adminRoles].map((role) => ({ name: `--${role}`, role })) } } });
  expect(exportMappedCss(pair.dark, fullMapping).css).not.toContain('/* Unmapped');
});

test('CSS 映射拒絕重複、無效變數名稱及未知角色', () => {
  for (const variables of [
    [{ name: '--same', role: 'accent' }, { name: '--same', role: 'text' }],
    [{ name: '--bad;name', role: 'accent' }],
    [{ name: '--test', role: 'unknown' }],
  ]) {
    expect(() => parseCssMapping({ schemaVersion: 1, modes: { dark: { variables } } })).toThrow();
  }
});

const splitIntegration: IntegrationProfile = { schemaVersion: 1, modes: { dark: {
  textUsage: { accent: ['background', 'surface', 'surfaceRaised'] }, accentUsage: 'split' } } };
const splitCandidate = () => {
  const result = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12, integration: splitIntegration });
  const index = result.palettes.findIndex(({ tokens }) => tokens.accent.hex === '#008cb5');
  expect(index).toBeGreaterThanOrEqual(0);
  return { palette: result.palettes[index], report: result.integration!.palettes[index], integration: result.integration! };
};

test('split 保留第 7 組並帶 accentText', () => {
  const { palette, report, integration } = splitCandidate();
  expect(report.derivedTokens?.accentText).toMatch(/^#[0-9a-f]{6}$/);
  expect(Object.keys(report.derivedTokens!)).toEqual(['accentText']);
  expect(palette.tokens).not.toHaveProperty('accentText');
  const rows = report.checks.filter(({ id }) => id.startsWith('textUsage.accentText.'));
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row).toMatchObject({ foreground: 'accentText', usage: 'text', required: 4.5, pass: true });
    expect(row.ratio).toBe(projectContrast(report.derivedTokens!.accentText!,
      projectSurfaceColor(palette, row.background as 'surface')));
  }
  expect(report.checks.find(({ id }) => id === 'textUsage.accent.surface')).toMatchObject({
    pass: true, usage: 'fill', ratio: expect.closeTo(3.306, 2), reason: 'Fill only; use accentText for text.' });
  expect(integrationReportSchema.parse(integration)).toEqual(integration);
});

test('split 的 accentText 可映射匯出，並可與後台角色並存', () => {
  const { palette, report } = splitCandidate();
  const mapping = parseCssMapping({ schemaVersion: 1, modes: { dark: { variables: [
    { name: '--accent-text', role: 'accentText' }, { name: '--sidebar', role: 'navBackground' }] } } });
  const output = exportMappedCss(palette, mapping, splitIntegration);
  expect(output.css).toContain(`--accent-text: ${report.derivedTokens!.accentText};`);
  expect(output.reviews[0].adminSource).toBe('derived');
  expect(output.reviews[0].unmapped).toContain('navHover');
  expect(output.reviews[0].unmapped).not.toContain('accentText');
  const withAdmin = { schemaVersion: 1, modes: { dark: { ...splitIntegration.modes.dark, roleSet: 'admin' } } } as const;
  const combined = inspectProjectPalette(palette, parseIntegrationProfile(withAdmin));
  expect(combined.derivedTokens).toMatchObject({ accentText: report.derivedTokens!.accentText, navBackground: expect.any(String) });
  const accentOnly = parseCssMapping({ schemaVersion: 1, modes: { dark: { variables: [{ name: '--panel', role: 'surface' }] } } });
  expect(exportMappedCss(palette, accentOnly, splitIntegration).reviews[0]).toMatchObject({
    adminSource: undefined, unmapped: expect.arrayContaining(['accentText']) });
  expect(exportMappedCss(palette, accentOnly, splitIntegration).reviews[0].unmapped).not.toContain('navHover');
  for (const profile of [undefined, { schemaVersion: 1, modes: { dark: { roleSet: 'admin' } } } as const]) {
    expect(() => exportMappedCss(palette, mapping, profile))
      .toThrow('CSS mapping role accentText requires accentUsage split in dark.');
  }
});

const dProfile: IntegrationProfile = parseIntegrationProfile({ schemaVersion: 1, modes: { dark: {
  roleSet: 'admin', textUsage: { accent: ['background', 'surface', 'surfaceRaised'] }, accentUsage: 'split', onText: 'tinted',
  avoidHues: [
    { id: 'avoid-tape-yellow', roles: ['@accents', '@charts'], from: 60, to: 110 },
    { id: 'reserve-success', roles: ['accent', 'background', 'surface'], from: 130, to: 160 },
    { id: 'reserve-danger', roles: ['accent', 'background', 'surface'], from: 10, to: 40 }],
  maxChroma: { background: 0.05, surface: 0.05 },
  fixedColors: [
    { id: 'address-tape', hex: '#f6e27a', on: ['surface', 'background'], minContrast: 3, awayFrom: ['accent', 'link'],
      minHueDistance: 40, textOn: { color: '#2b2300', minContrast: 4.5 } },
    { id: 'address-tape-private', hex: '#f4d3d0', on: ['surface'], minContrast: 3, textOn: { color: '#3a1714', minContrast: 4.5 } }],
} } });
// 圖表色調整讓 D 的 12 組選取改變，改從全部合格候選取指定主色；未調整的候選仍與原本相同。
const dCandidate = (accent: string) => {
  const { eligible } = collectCandidates(parseExplorationRequest({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12, candidates: 512, integration: dProfile }));
  const index = eligible.findIndex(({ palette }) => palette.tokens.accent.hex === accent);
  expect(index).toBeGreaterThanOrEqual(0);
  return { palette: eligible[index].palette, report: inspectProjectPalette(eligible[index].palette, dProfile) };
};

test('主色在每個底色都合格時，accentText 直接沿用主色', () => {
  const { report } = dCandidate('#00e0ff');
  expect(report.derivedTokens?.accentText).toBe('#00e0ff');
  const row = report.checks.find(({ id }) => id === 'textUsage.accent.surface')!;
  expect(row).toMatchObject({ usage: 'text', required: 4.5, pass: true });
  expect(row).not.toHaveProperty('reason');
  const rows = report.checks.filter(({ id }) => id.startsWith('textUsage.accentText.'));
  expect(rows).toHaveLength(3);
  for (const text of rows) expect(text.ratio).toBe(report.checks.find(({ id }) => id === `textUsage.accent.${text.background}`)!.ratio);
});

test('主色未在每個底色合格時，仍推導不同的 accentText 並記為 fill only', () => {
  const { report } = dCandidate('#008aca');
  expect(report.derivedTokens?.accentText).not.toBe('#008aca');
  const rows = report.checks.filter(({ id }) => id.startsWith('textUsage.accentText.'));
  expect(rows).toHaveLength(3);
  for (const row of rows) expect(row.ratio).toBeGreaterThanOrEqual(4.5);
  expect(report.checks.find(({ id }) => id === 'textUsage.accent.surface')).toMatchObject({
    usage: 'fill', pass: true, reason: 'Fill only; use accentText for text.' });
});

test('主色只有部分底色合格時推導不同的 accentText', () => {
  const { palette } = dCandidate('#00e0ff');
  const adjusted = importPalette({ ...palette, tokens: { ...palette.tokens,
    surface: { ...palette.tokens.surface, hex: '#4a8a9a' } } });
  const { checks, derivedTokens } = inspectProjectPalette(adjusted, { schemaVersion: 1, modes: { dark: {
    textUsage: { accent: ['background', 'surface'] }, accentUsage: 'split' } } });
  const accentRows = checks.filter(({ id }) => id.startsWith('textUsage.accent.') && !id.includes('accentText'));
  expect(accentRows.some(({ ratio }) => ratio! < 4.5)).toBe(true);
  expect(accentRows.find(({ background }) => background === 'background')!.ratio).toBeGreaterThanOrEqual(4.5);
  expect(derivedTokens?.accentText).not.toBe('#00e0ff');
  expect(accentRows.every(({ reason }) => reason === 'Fill only; use accentText for text.')).toBe(true);
});

test('找不到合格 accentText 時檢查失敗', () => {
  const [source] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const palette = importPalette({ ...source, tokens: { ...source.tokens,
    background: { ...source.tokens.background, hex: '#000000' },
    surface: { ...source.tokens.surface, hex: '#bbbbbb' },
  } });
  const { checks } = inspectProjectPalette(palette, { schemaVersion: 1, modes: {
    dark: { textUsage: { accent: ['background', 'surface'] }, accentUsage: 'split' } } });
  expect(checks.filter(({ id }) => id.startsWith('textUsage.accentText.')).some(({ pass }) => !pass)).toBe(true);
});

test('strict 預設不變；split 缺 textUsage.accent 時拒絕', () => {
  const [palette] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const textUsage = { accent: ['surface' as const] };
  expect(inspectProjectPalette(palette, { schemaVersion: 1, modes: { dark: { textUsage, accentUsage: 'strict' } } }))
    .toEqual(inspectProjectPalette(palette, { schemaVersion: 1, modes: { dark: { textUsage } } }));
  for (const dark of [{ accentUsage: 'split' }, { accentUsage: 'split', textUsage: { success: ['surface'] } }]) {
    expect(() => parseThemeRequest({ schemaVersion: 1, mode: 'dark', seed: 'profile',
      integration: { schemaVersion: 1, modes: { dark } } })).toThrow('accentUsage split requires textUsage.accent.');
  }
});

test('不含 accentUsage 的設定檔 profileHash 不變', () => {
  const hash = (name: string) => canonicalHash(parseIntegrationProfile(
    JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))));
  expect(hash('project-integration')).toBe('ee5758f987fc6a82ca087d2c2fa3c5578668e9f52e74598649c61c1aed9d2baf');
  expect(hash('project-integration-admin')).toBe('a767f75bed7a5afa3aed6d361a22d3b6852ccf7123c7bf86adbbc34cc228640a');
});

test('角色群組在解析時展開並保序去重，profileHash 以展開結果計算', () => {
  const parse = (roles: string[], awayFrom: string[]) => parseIntegrationProfile({ schemaVersion: 1, modes: { dark: {
    avoidHues: [{ id: 'tag', roles, from: 60, to: 110 }],
    fixedColors: [{ ...profile.modes.dark.fixedColors[0], awayFrom, minHueDistance: 40 }],
  } } });
  const grouped = parse(['@charts', 'chart1'], ['link', '@accents']);
  const expanded = parse(['chart1', 'chart2', 'chart3', 'chart4'],
    ['link', 'accent', 'accentHover', 'accentActive', 'accentSecondary', 'focusRing']);
  expect(grouped).toEqual(expanded);
  expect(canonicalHash(grouped)).toBe(canonicalHash(expanded));
});

test('@charts 讓圖表色避開指定色相', () => {
  const integration = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  integration.modes.dark.avoidHues[0].roles.push('@charts');
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12, integration });
  expect(palettes.length).toBeGreaterThanOrEqual(1);
  // culori 只是 color-engine 的依賴，從該套件解析以免為測試改動根依賴與鎖檔。
  const { converter } = createRequire(new URL('../../packages/color-engine/package.json', import.meta.url))('culori');
  const toOklch: (hex: string) => { c: number; h?: number } = converter('oklch');
  const offending = palettes.flatMap((palette) => (['chart1', 'chart2', 'chart3', 'chart4'] as const).filter((role) => {
    const { c, h } = toOklch(palette.tokens[role].hex);
    return c >= 0.02 && h! >= 60 && h! <= 110;
  }).map((role) => `${palette.id}.${role}=${palette.tokens[role].hex}`));
  expect(offending).toEqual([]);
});

test('專案報告的後台角色只接受整組或全無', () => {
  const { integration } = splitCandidate();
  const partial = { ...integration, palettes: [{ ...integration.palettes[0], derivedTokens: { navBackground: '#000000' } }] };
  expect(integrationReportSchema.safeParse(partial).success).toBe(false);
});

// 審閱頁與批次匯出的驗收都走 CLI 正式入口，工作目錄與輸出名稱刻意含空白及中文。
const reviewWorkspace = () => {
  const cwd = mkdtempSync(join(tmpdir(), '整合 測試 '));
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  return {
    cwd,
    run: (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' }),
    read: (...path: string[]) => readFileSync(join(cwd, ...path), 'utf8'),
    profile: fileURLToPath(new URL('../fixtures/project-integration-admin.json', import.meta.url)),
    map: fileURLToPath(new URL('../fixtures/css-mapping-admin.json', import.meta.url)),
  };
};
const cssNames = (count: number) => Array.from({ length: count }, (_, index) => `${String(index + 1).padStart(3, '0')}.css`);

test('不寫組頁腳本即可重現 verifyTest C 的示範', () => {
  const { cwd, run, read, profile, map } = reviewWorkspace();
  try {
    const generated = run('generate', '--seed', '20261205', '--candidates', '512', '--count', '12', '--integration', profile,
      '--summary', '--lang', 'zh-TW', '--out', '工作 目錄');
    expect(generated.status, generated.stderr).toBe(0);
    const previewed = run('preview', '工作 目錄', '--layout', 'review', '--map', map, '--out', '審閱 頁.html');
    expect(previewed.status, previewed.stderr).toBe(0);
    const exported = run('export', '工作 目錄', '--format', 'css', '--map', map, '--out', '匯出 目錄');
    expect(exported.status, exported.stderr).toBe(0);
    expect(readdirSync(join(cwd, '匯出 目錄')).sort()).toEqual(cssNames(12));

    const articles = read('審閱 頁.html').split('<article ').slice(1);
    expect(articles).toHaveLength(12);
    const integration = JSON.parse(read('工作 目錄', 'integration-report.json'));
    const contrast = JSON.parse(read('工作 目錄', 'contrast-report.json'));
    for (const [index, article] of articles.entries()) {
      const name = String(index + 1).padStart(3, '0');
      const css = [...read('匯出 目錄', `${name}.css`).matchAll(/^ {2}(--[\w-]+): (#[0-9a-f]+);$/gm)].map(([, variable, hex]) => [variable, hex]);
      const table = article.match(/<table class="mapped-variables">.*?<\/table>/)![0];
      expect([...table.matchAll(/<th scope="row">([^<]+)<\/th><td>(#[0-9a-f]+)<\/td>/g)].map(([, variable, hex]) => [variable, hex])).toEqual(css);
      expect(css).toHaveLength(36);
      expect(table).toMatch(/<th scope="row">--paper<\/th><td>#[0-9a-f]{6}<\/td><td>background<\/td>/);
      expect(table).toContain('<th scope="row">--tape</th><td>#f6e27a</td><td>fixed</td>');

      const { id } = JSON.parse(read('工作 目錄', 'palettes', `${name}.json`));
      const projectChecks = integration.palettes.find((entry: { id: string }) => entry.id === id).checks;
      const requiredChecks = contrast.find((entry: { id: string }) => entry.id === id).contrast;
      const rows = [...article.match(/<table class="component-checks">.*?<\/table>/)![0]
        .matchAll(/<tr><th scope="row">([^<]+)<\/th><td>(\S+) \/ (\S+)<\/td><td>([\d.]+)<\/td><td>[\d.]+:1<\/td><td>([^<]+)<\/td><\/tr>/g)];
      expect(rows.length).toBeGreaterThan(8);
      for (const [, component, foreground, background, ratio, result] of rows) {
        if (result.startsWith('Reference')) continue;
        // 連結與主要按鈕取自必要色對，其餘元件在此設定下都來自專案報告。
        const source = component === 'Link text' || component === 'Primary button text' ? requiredChecks : projectChecks;
        const check = source.find((entry: { foreground: string; background?: string; state?: string }) =>
          entry.foreground === foreground && entry.background === background && (entry.state ?? 'default') === 'default');
        expect(ratio, `${name} ${foreground} / ${background}`).toBe(formatRatio(check.ratio));
      }
    }
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 30_000);

test('批次匯出任一組失敗就不寫任何檔', () => {
  const { cwd, run, read, map } = reviewWorkspace();
  try {
    expect(run('generate', '--seed', '20261205', '--count', '3', '--out', '工作 目錄').status).toBe(0);
    for (const name of ['002', '003']) {
      const path = join(cwd, '工作 目錄', 'palettes', `${name}.json`);
      const palette = JSON.parse(readFileSync(path, 'utf8'));
      palette.tokens.background.hex = '#000000';
      writeFileSync(path, JSON.stringify(palette));
    }
    const rejected = run('export', '工作 目錄', '--format', 'css', '--map', map, '--out', '匯出 目錄', '--json');
    expect(rejected.status).toBe(3);
    expect(rejected.stdout).toBe('');
    expect(rejected.stderr).toContain('Mapped export failed for 002: Admin role checks failed for dark; CSS was not exported.');
    expect(rejected.stderr).toContain('Mapped export failed for 003:');
    expect(rejected.stderr).not.toContain('001');
    expect(existsSync(join(cwd, '匯出 目錄'))).toBe(false);
    const review = run('preview', '工作 目錄', '--map', map, '--out', 'review.html');
    expect(review.status, review.stderr).toBe(0);
    expect(read('review.html').match(/Cannot export: Admin role checks failed for dark/g)).toHaveLength(2);
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 15_000);

// 批次匯出只有 VALIDATION_FAILED 才彙整成結束碼 3；映射與設定錯誤屬於輸入問題，回 2 且不寫檔。
test('批次匯出的映射與設定錯誤回傳 2 且不寫檔', () => {
  const { cwd, run, map } = reviewWorkspace();
  try {
    expect(run('generate', '--seed', '20261205', '--count', '2', '--out', '工作 目錄').status).toBe(0);
    const mapping = JSON.parse(readFileSync(map, 'utf8'));
    writeFileSync(join(cwd, 'light-only.json'), JSON.stringify({ ...mapping, modes: { light: mapping.modes.dark } }));
    const uncovered = run('export', '工作 目錄', '--format', 'css', '--map', 'light-only.json', '--out', '匯出 目錄');
    expect(uncovered.status).toBe(2);
    expect(uncovered.stderr).toContain('does not cover dark');
    expect(existsSync(join(cwd, '匯出 目錄'))).toBe(false);

    mapping.modes.dark.variables.push({ name: '--accent-text', role: 'accentText' });
    writeFileSync(join(cwd, 'accent-text.json'), JSON.stringify(mapping));
    const unsplit = run('export', '工作 目錄', '--format', 'css', '--map', 'accent-text.json', '--out', '匯出 目錄');
    expect(unsplit.status).toBe(2);
    expect(unsplit.stderr).toContain('requires accentUsage split');
    expect(existsSync(join(cwd, '匯出 目錄'))).toBe(false);
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 15_000);

test('零候選的產出目錄拒絕批次匯出且不寫檔', () => {
  const { cwd, run, map } = reviewWorkspace();
  try {
    const profile = join(cwd, 'impossible.json');
    writeFileSync(profile, JSON.stringify({ schemaVersion: 1, modes: { dark: { maxChroma: { text: 0 },
      fixedColors: [{ id: 'black', hex: '#000000', on: ['surface'], minContrast: 4.5 }] } } }));
    expect(run('generate', '--seed', '20261205', '--candidates', '8', '--count', '1', '--integration', profile, '--out', '空 目錄').status).toBe(4);
    const result = run('export', '空 目錄', '--format', 'css', '--map', map, '--out', '匯出 目錄');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('INVALID_INPUT: No palettes or pairs to export.');
    expect(existsSync(join(cwd, '匯出 目錄'))).toBe(false);
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 15_000);

test('批次匯出支援配對與 --force，只覆蓋純 CSS 匯出目錄', () => {
  const { cwd, run, read } = reviewWorkspace();
  try {
    const profile = join(cwd, 'admin.json');
    writeFileSync(profile, JSON.stringify({ schemaVersion: 1, modes: { dark: { roleSet: 'admin' }, light: { roleSet: 'admin' } } }));
    expect(run('generate', '--mode', 'both', '--seed', '20261205', '--count', '2', '--out', 'dual').status).toBe(0);
    const map = join(cwd, 'map.json');
    const variables = [{ name: '--sidebar', role: 'navBackground' }];
    writeFileSync(map, JSON.stringify({ schemaVersion: 1, modes: { dark: { variables }, light: { variables } } }));
    const args = ['export', 'dual', '--format', 'css', '--map', map, '--out', 'css'];
    const first = run(...args, '--json');
    expect(first.status, first.stderr).toBe(0);
    expect(readdirSync(join(cwd, 'css')).sort()).toEqual(cssNames(2));
    expect(read('css', '001.css')).toMatch(/^\[data-theme="dark"\] \{[^}]*\}\n\/\* Unmapped dark: [^\n]+ \*\/\n\n\[data-theme="light"\] \{[^}]*\}\n\/\* Unmapped light: [^\n]+ \*\/\n$/);
    expect(JSON.parse(first.stdout)).toMatchObject({ path: 'css', format: 'css', exports: [
      { file: '001.css', reviews: [{ mode: 'dark', adminSource: 'derived' }, { mode: 'light' }] }, { file: '002.css' },
    ] });
    const existing = run(...args);
    expect(existing.status).toBe(1);
    expect(existing.stderr).toContain('Use --force');
    // --integration 與單檔匯出相同：以設定檔提供後台角色。
    const forced = run(...args, '--integration', profile, '--force', '--json');
    expect(forced.status, forced.stderr).toBe(0);
    expect(JSON.parse(forced.stdout).exports[0].reviews[0].adminSource).toBe('profile');
    writeFileSync(join(cwd, 'css', 'notes.txt'), 'keep');
    expect(run(...args, '--force').status).toBe(1);
    expect(read('css', 'notes.txt')).toBe('keep');
    const overInput = run('export', 'dual', '--format', 'css', '--map', map, '--out', 'dual', '--force');
    expect(overInput.status).toBe(1);
    expect(existsSync(join(cwd, 'dual', 'manifest.json'))).toBe(true);
    for (const invalid of [
      ['export', 'dual', '--format', 'css', '--out', 'bad'],
      ['export', 'dual', '--format', 'json', '--out', 'bad'],
      ['export', 'dual', '--format', 'json', '--map', map, '--out', 'bad'],
      ['preview', 'dual', '--integration', profile, '--out', 'bad'],
    ]) {
      const result = run(...invalid);
      expect(result.status, invalid.join(' ')).toBe(2);
      expect(result.stderr).toContain('INVALID_INPUT');
    }
    expect(existsSync(join(cwd, 'bad'))).toBe(false);
    const review = run('preview', 'dual', '--map', map, '--integration', profile, '--out', 'dual.html');
    expect(review.status, review.stderr).toBe(0);
    expect(read('dual.html').match(/<caption>Mapped variables<\/caption>/g)).toHaveLength(4);
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 30_000);

// 以後台範例設定為底，只在黃色地址膠帶上加文字色規則。
const tapeProfile = (textOn?: { color: string; minContrast: number }) => {
  const input = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  input.modes.dark.fixedColors[0].textOn = textOn;
  return input;
};
const textOnId = 'fixedColors.address-tape.textOn';

test('固定色上的 HEX 文字色通過時，每組候選各帶一筆檢查', () => {
  const integration = parseIntegrationProfile(tapeProfile({ color: '#2B2300', minContrast: 4.5 }));
  const result = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12, integration });
  expect(result.palettes.length).toBeGreaterThan(0);
  for (const { checks } of result.integration!.palettes) {
    const rows = checks.filter(({ id }) => id === textOnId);
    expect(rows).toEqual([{ id: textOnId, foreground: '#2b2300', background: 'address-tape', state: 'default',
      usage: 'text', ratio: expect.closeTo(contrastRatio('#2b2300', '#f6e27a'), 6), required: 4.5, pass: true }]);
  }
  expect(integrationReportSchema.parse(result.integration)).toEqual(result.integration);
});

test('固定色上的角色文字色以固定色為底計算，透明角色先合成', () => {
  const [source] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const integration = parseIntegrationProfile(tapeProfile({ color: 'background', minContrast: 3 }));
  const check = (hex: string) => {
    const palette = importPalette({ ...source, tokens: { ...source.tokens, background: { ...source.tokens.background, hex } } });
    return inspectProjectPalette(palette, integration).checks.find(({ id }) => id === textOnId);
  };
  expect(check(source.tokens.background.hex)).toMatchObject({ foreground: 'background', required: 3,
    ratio: expect.closeTo(contrastRatio(source.tokens.background.hex, '#f6e27a'), 6) });
  expect(check('#00000080')).toMatchObject({
    ratio: expect.closeTo(contrastRatio('#00000080', '#f6e27a', '#f6e27a'), 6) });
});

test('固定色文字規則不增加預覽色塊與固定色對比列', () => {
  const [palette] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const [without, withText] = [undefined, { color: '#2b2300', minContrast: 4.5 }].map((textOn) => {
    const project = inspectProjectPalette(palette, parseIntegrationProfile(tapeProfile(textOn)));
    return {
      swatches: renderPreview([palette], false, undefined, { template: 'admin', project: [project] })
        .match(/class="project-swatch"/g)!.length,
      fixedRows: componentChecks(palette, project).filter(({ component }) => component === 'fixedColor').length,
    };
  });
  expect(without).toEqual({ swatches: 2, fixedRows: 3 });
  expect(withText).toEqual(without);
});

test('固定色上的 HEX 文字色不合格時，CLI 不產出候選且驗證失敗', () => {
  const { cwd, run } = reviewWorkspace();
  try {
    const [passing, failing] = ['#2b2300', '#777777'].map((color) => {
      const path = join(cwd, `${color.slice(1)} 設定.json`);
      writeFileSync(path, JSON.stringify(tapeProfile({ color, minContrast: 4.5 })));
      return path;
    });
    const rejected = run('generate', '--integration', failing, '--seed', '20261205', '--out', '空 目錄');
    expect(rejected.status, rejected.stderr).toBe(4);
    expect(rejected.stderr).toContain(textOnId);
    const generated = run('generate', '--integration', passing, '--seed', '20261205', '--count', '1', '--out', '工作 目錄');
    expect(generated.status, generated.stderr).toBe(0);
    expect(run('validate', '工作 目錄/palettes/001.json', '--integration', passing).status).toBe(0);
    expect(run('validate', '工作 目錄/palettes/001.json', '--integration', failing).status).toBe(3);
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 15_000);

const inkCandidate = () => {
  const palette = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12 })
    .palettes.find(({ tokens }) => tokens.accent.hex === '#008cb5')!;
  return palette;
};
const inkProfile = (onText: string) => parseIntegrationProfile({ schemaVersion: 1, modes: { dark: { onText } } });

test('onText 在每個填色狀態合格時採用近黑文字，不改色票', () => {
  const palette = inkCandidate();
  const before = structuredClone(palette);
  const report = inspectProjectPalette(palette, inkProfile('#0F1620'));
  expect(report.derivedTokens?.inkOnAccent).toBe('#0f1620');
  expect(Object.keys(report.derivedTokens!)).toEqual(['inkOnAccent', 'inkOnAccentSecondary', 'inkOnSuccess',
    'inkOnWarning', 'inkOnDanger', 'inkOnInfo']);
  const rows = report.checks.filter(({ id }) => id.startsWith('onText.inkOnAccent.'));
  expect(rows.map(({ background, state }) => [background, state])).toEqual(
    [['accent', 'default'], ['accentHover', 'hover'], ['accentActive', 'active']]);
  expect(rows[0]).toMatchObject({ foreground: 'inkOnAccent', usage: 'text', required: 4.5, pass: true,
    ratio: expect.closeTo(4.69, 2) });
  expect(report.checks.every(({ hex }) => hex === undefined)).toBe(true);
  expect(report.checks.some(({ id }) => id === 'onText.inkOnAccent')).toBe(false);
  expect(palette).toEqual(before);
  const integration = { schemaVersion: 1 as const, profileHash: canonicalHash(inkProfile('#0f1620')),
    palettes: [report], diagnostics: {} };
  expect(integrationReportSchema.parse(integration)).toEqual(integration);
});

test.each(['accent', 'accentActive'] as const)('onText 在 %s 不合格時退回原 onAccent', (role) => {
  const source = inkCandidate();
  // #0080a8 上黑字仍達 4.5，但 #0f1620 不足。
  const palette = importPalette({ ...source, tokens: { ...source.tokens,
    [role]: { ...source.tokens[role], hex: '#0080a8' } } });
  const report = inspectProjectPalette(palette, inkProfile('#0f1620'));
  expect(palette.tokens.onAccent.hex).toBe('#000000');
  expect(report.derivedTokens?.inkOnAccent).toBe('#000000');
  expect(report.checks).toContainEqual(
    { id: 'onText.inkOnAccent', foreground: 'inkOnAccent', pass: true, reason: 'Fell back to onAccent.' });
  const rows = report.checks.filter(({ id }) => id.startsWith('onText.inkOnAccent.'));
  expect(rows).toHaveLength(3);
  expect(rows.every(({ pass }) => pass)).toBe(true);
  expect(rows.find(({ background }) => background === role)!.ratio)
    .toBe(contrastRatio('#000000', '#0080a8', palette.tokens.surface.hex, palette.tokens.background.hex));
});

test('tinted 以背景色相產生深色文字，單獨即為有效設定', () => {
  const palette = inkCandidate();
  const { derivedTokens, checks } = inspectProjectPalette(palette, inkProfile('tinted'));
  const toOklch = createRequire(new URL('../../packages/color-engine/package.json', import.meta.url))('culori').converter('oklch');
  const used = Object.values(derivedTokens!).find((hex) => hex !== '#000000' && hex !== '#ffffff')!;
  const ink = toOklch(used);
  const background = toOklch(palette.tokens.background.hex);
  expect(ink.l).toBeCloseTo(0.18, 2);
  expect(ink.c).toBeLessThanOrEqual(0.035);
  expect(Math.abs(ink.h - background.h)).toBeLessThan(8);
  expect(checks.length).toBeGreaterThan(0);
});

test('inkOn* 可映射匯出；缺 onText 時拒絕', () => {
  const palette = inkCandidate();
  const mapping = parseCssMapping({ schemaVersion: 1, modes: { dark: { variables: [{ name: '--ink', role: 'inkOnAccent' }] } } });
  const output = exportMappedCss(palette, mapping, inkProfile('#0f1620'));
  expect(output.css).toContain('--ink: #0f1620;');
  expect(output.reviews[0].adminSource).toBeUndefined();
  expect(output.reviews[0].unmapped).toContain('inkOnInfo');
  expect(output.reviews[0].unmapped).not.toContain('inkOnAccent');
  for (const profile of [undefined, parseIntegrationProfile({ schemaVersion: 1, modes: { dark: { roleSet: 'admin' } } })]) {
    expect(() => exportMappedCss(palette, mapping, profile)).toThrow('CSS mapping role inkOnAccent requires onText in dark.');
  }
});

test.each(['black', '#0f1620ff', '#123'])('拒絕無效 onText %s', (onText) => {
  expect(() => inkProfile(onText)).toThrow(/onText/);
});

// verifyTest D 的設定：@accents 與 @charts 都避開 60–110 的膠帶黃。
const yellowTapeProfile = {
  schemaVersion: 1,
  modes: { dark: {
    roleSet: 'admin',
    textUsage: { accent: ['background', 'surface', 'surfaceRaised'] },
    accentUsage: 'split',
    onText: 'tinted',
    avoidHues: [
      { id: 'avoid-tape-yellow', roles: ['@accents', '@charts'], from: 60, to: 110 },
      { id: 'reserve-success', roles: ['accent', 'background', 'surface'], from: 130, to: 160 },
      { id: 'reserve-danger', roles: ['accent', 'background', 'surface'], from: 10, to: 40 },
    ],
    maxChroma: { background: 0.05, surface: 0.05 },
    fixedColors: [
      { id: 'address-tape', hex: '#f6e27a', on: ['surface', 'background'], minContrast: 3, awayFrom: ['accent', 'link'],
        minHueDistance: 40, textOn: { color: '#2b2300', minContrast: 4.5 } },
      { id: 'address-tape-private', hex: '#f4d3d0', on: ['surface'], minContrast: 3, textOn: { color: '#3a1714', minContrast: 4.5 } },
    ],
  } },
};
const chartList = ['chart1', 'chart2', 'chart3', 'chart4'] as const;
const engineOklch: (hex: string) => { l: number; c: number; h?: number } = createRequire(
  new URL('../../packages/color-engine/package.json', import.meta.url))('culori').converter('oklch');
const insideHues = (hue: number, from: number, to: number) => from < to ? hue >= from && hue <= to : hue >= from || hue <= to;
// 只比較彩度足以辨識色相的圖表色，與引擎的中性判定一致。
const chartHues = (palette: { tokens: Record<string, { hex: string }> }) => chartList
  .map((role) => engineOklch(palette.tokens[role].hex)).filter(({ c }) => c >= 0.02).map(({ h }) => h ?? 0);
const minChartSeparation = (palette: { tokens: Record<string, { hex: string }> }) => {
  const hues = chartHues(palette);
  let separation = 180;
  for (const [index, left] of hues.entries()) {
    for (const right of hues.slice(index + 1)) {
      const delta = Math.abs(left - right);
      separation = Math.min(separation, delta, 360 - delta);
    }
  }
  return separation;
};

test('圖表色撞到避開區時移開色相，保留候選與主色多樣性', () => {
  const result = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 512, count: 12, integration: yellowTapeProfile });
  expect(result.palettes).toHaveLength(12);
  const classes = new Set(result.palettes.map(({ tokens }) => Math.floor((engineOklch(tokens.accent.hex).h ?? 0) / 30)));
  expect(classes.size).toBeGreaterThanOrEqual(6);
  for (const palette of result.palettes) {
    expect(chartHues(palette).filter((hue) => insideHues(hue, 60, 110))).toEqual([]);
    expect(minChartSeparation(palette)).toBeGreaterThanOrEqual(30);
    for (const role of chartList) {
      expect(contrastRatio(palette.tokens[role].hex, palette.tokens.surfaceRaised.hex)).toBeGreaterThanOrEqual(3);
    }
    // 生成結果以最終色碼重算，身分與對比必須和產出一致；驗證時也不需調整就能通過。
    const restored = importPalette(JSON.parse(JSON.stringify(palette)));
    expect(restored.tokenHash).toBe(palette.tokenHash);
    expect(restored.contrast).toEqual(palette.contrast);
    expect(inspectProjectPalette(restored, parseIntegrationProfile(yellowTapeProfile)).checks.every(({ pass }) => pass)).toBe(true);
  }
  const adjusted = result.integration!.palettes.filter(({ checks }) => checks.some(({ id }) => id === 'avoidHues.avoid-tape-yellow.adjusted'));
  expect(adjusted.length).toBeGreaterThan(0);
  expect(adjusted[0].checks.find(({ id }) => id === 'avoidHues.avoid-tape-yellow.adjusted')).toEqual({
    id: 'avoidHues.avoid-tape-yellow.adjusted', foreground: expect.stringMatching(/^chart[1-4]$/), pass: true,
    reason: 'Hue moved out of 60–110.',
  });
}, 30_000);

test('跨零度的避開區也會把圖表色移出', () => {
  const integration = { schemaVersion: 1, modes: { dark: { avoidHues: [{ id: 'red', roles: ['@charts'], from: 350, to: 10 }] } } };
  const result = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 128, count: 12, integration });
  expect(result.palettes.length).toBeGreaterThan(0);
  for (const palette of result.palettes) expect(chartHues(palette).filter((hue) => insideHues(hue, 350, 10))).toEqual([]);
  expect(result.integration!.palettes.some(({ checks }) => checks.some(({ id }) => id === 'avoidHues.red.adjusted'))).toBe(true);
});

test('寬避開區下圖表色仍兩兩相差 30°，候選不足時 CLI 以 4 結束', () => {
  const integration = { schemaVersion: 1, modes: { dark: { avoidHues: [{ id: 'wide', roles: ['@charts'], from: 60, to: 210 }] } } };
  const result = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 128, count: 12, integration });
  for (const palette of result.palettes) {
    expect(chartHues(palette).filter((hue) => insideHues(hue, 60, 210))).toEqual([]);
    expect(minChartSeparation(palette)).toBeGreaterThanOrEqual(30);
  }
  const { cwd, run } = reviewWorkspace();
  try {
    writeFileSync(join(cwd, 'wide.json'), JSON.stringify(integration));
    const generated = run('generate', '--seed', '20261205', '--candidates', '8', '--count', '12', '--integration', 'wide.json', '--out', 'out');
    expect(generated.status, generated.stderr).toBe(4);
  } finally {
    rmSync(cwd, { recursive: true });
  }
}, 30_000);

test('鎖定的圖表色不調整，違規時整組淘汰', () => {
  const integration = { schemaVersion: 1, modes: { dark: { avoidHues: [{ id: 'yellow', roles: ['@charts'], from: 60, to: 110 }] } } };
  const locked = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 64, count: 12, integration,
    locks: { chart3: '#c8b400' } });
  expect(locked.palettes).toHaveLength(0);
  expect(locked.palettes.every(({ tokens }) => tokens.chart3.hex === '#c8b400')).toBe(true);
  for (const palette of locked.palettes) expect(chartHues(palette).filter((hue) => insideHues(hue, 60, 110))).toEqual([]);
  expect(locked.integration?.diagnostics.dark).toMatchObject({ status: 'checked', failures: [{ id: 'avoidHues.yellow' }] });
});

test('雙主題只調整有規則的一側，另一側圖表色不變', () => {
  const input = { schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', candidates: 128, count: 6, harmony: 'analogous' };
  const integration = { schemaVersion: 1, modes: { dark: { avoidHues: [{ id: 'yellow', roles: ['@charts'], from: 60, to: 110 }] } } };
  const result = exploreThemes({ ...input, integration });
  if (!('pairs' in result)) throw new Error('Expected theme pairs');
  expect(result.pairs.length).toBeGreaterThan(0);
  const { pairing: _pairing, ...single } = input;
  void _pairing;
  const plainLight = new Map(collectCandidates(parseExplorationRequest({ ...single, mode: 'light' }))
    .eligible.map(({ palette }) => [palette.id, palette]));
  for (const { dark, light } of result.pairs) {
    expect(chartHues(dark).filter((hue) => insideHues(hue, 60, 110))).toEqual([]);
    expect(plainLight.get(light.id)?.tokens).toEqual(light.tokens);
  }
  expect(result.integration!.palettes.some(({ mode, checks }) => mode === 'dark' && checks.some(({ id }) => id === 'avoidHues.yellow.adjusted'))).toBe(true);
});

test('獨立配對的專案報告沿用各模式生成時的調整紀錄', () => {
  const integration = { schemaVersion: 1, modes: { dark: { avoidHues: [{ id: 'yellow', roles: ['@charts'], from: 60, to: 110 }] } } };
  const input = { schemaVersion: 1, seed: '20261205', candidates: 128, count: 6, integration };
  const result = exploreThemes({ ...input, mode: 'both', pairing: 'independent' });
  if (!('pairs' in result)) throw new Error('Expected theme pairs');
  const dark = explore({ ...input, mode: 'dark', seed: '20261205:dark' });
  expect(result.integration!.palettes.filter(({ mode }) => mode === 'dark')).toEqual(dark.integration!.palettes.slice(0, result.pairs.length));
  expect(result.integration!.palettes.some(({ checks }) => checks.some(({ id }) => id === 'avoidHues.yellow.adjusted'))).toBe(true);
});
