import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canonicalHash, contrastRatio, explore, exploreThemes, inspectProjectPalette, restorePalette } from '../../packages/color-engine/src/index.ts';
import { exportPalette, exportThemePair, renderDesign, renderPairDesign } from '../../packages/palette-export/src/index.ts';
import { parseIntegrationProfile, tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { Palette, ThemePair } from '../../packages/palette-schema/src/index.ts';

const golden = JSON.parse(await readFile(new URL('../fixtures/design-golden.json', import.meta.url), 'utf8'));
const [dark] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
const [light] = explore({ schemaVersion: 1, mode: 'light', seed: '20261205', count: 1 }).palettes;
const [escaped] = explore({ schemaVersion: 1, mode: 'dark', seed: '</script>\n`|*# [x](y)', count: 1 }).palettes;
const pair = (exploreThemes({ schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', count: 1 }) as { pairs: ThemePair[] }).pairs[0];
// 金樣以佔位字串記錄引擎版號與配對 ID；配對 ID 是含版號的兩側 ID 之雜湊，升版時兩者都會變，不必重錄舊輸出。
const normalize = (text: string) => text.replaceAll(dark.engineVersion, '{engine}').replaceAll(pair.pairId, '{pairId}');
const split = { schemaVersion: 1, modes: { dark: { textUsage: { accent: ['surface'] }, accentUsage: 'split' } } };

// 舊輸出的每一行須依原順序出現在新輸出中，色表則須整段連續保留，讓既有回讀不受新增段落影響。
function expectPreserved(current: string, previous: string) {
  const lines = normalize(current).split('\n');
  let cursor = 0;
  for (const line of previous.split('\n')) {
    const found = lines.indexOf(line, cursor);
    expect(found, `missing or reordered: ${line}`).toBeGreaterThanOrEqual(0);
    cursor = found + 1;
  }
  for (const table of previous.match(/\| Role \| sRGB \| OKLCH \|\n(?:\|.*\n)+/g)!) expect(normalize(current)).toContain(table);
}

// 以實際 HEX 換掉主色，讓它在 surface 上只達填色門檻；oklch 由重建流程依 HEX 重算。
function withAccent(palette: Palette, hex: string): Palette {
  return restorePalette({ ...palette, tokens: { ...palette.tokens, accent: { ...palette.tokens.accent, hex } } });
}

describe('DESIGN.md 匯出金樣', () => {
  it('單模式與配對保留原有欄位、標題與色表順序', () => {
    expectPreserved(renderDesign(dark), golden.design.dark);
    expectPreserved(renderDesign(light), golden.design.light);
    expectPreserved(renderDesign(escaped), golden.design.escaped);
    expectPreserved(renderPairDesign(pair), golden.design.pair);
    expect(renderDesign(dark).startsWith(golden.design.dark.split('\n\nApply only')[0].replaceAll('{engine}', dark.engineVersion))).toBe(true);
    expect(renderDesign(dark).trimEnd().endsWith('These checks do not certify site-wide accessibility.')).toBe(true);
    expect(renderPairDesign(pair).startsWith('# Selected theme pair\n\n- Strategy: paired\n\n## Dark\n')).toBe(true);
  });

  it('CSS、JSON 與 DTCG 匯出完全不變', () => {
    // 佔位的配對 ID 仍須由本次兩側 ID、參考色與策略算出，確保取代掉的是正確的值。
    expect(pair.pairId).toBe(`pair-${canonicalHash({ dark: pair.dark.id, light: pair.light.id, anchors: pair.anchors, strategy: pair.strategy })}`);
    for (const format of ['css', 'json', 'dtcg'] as const) {
      expect(normalize(exportPalette(dark, format))).toBe(golden.palette[format]);
      expect(normalize(exportThemePair(pair, format))).toBe(golden.pair[format]);
    }
  });

  it('使用者文字不能插入 Markdown 結構', () => {
    const design = renderDesign(escaped);
    expect(design).not.toContain('</script>');
    expect(design).not.toMatch(/^# \[x\]/m);
    const profile = parseIntegrationProfile({ schemaVersion: 1, modes: { dark: {
      fixedColors: [{ id: 'tag-*x*', hex: '#f6e27a', on: ['surface'], minContrast: 3, awayFrom: ['link'], minHueDistance: 179 }],
    } } });
    const report = renderDesign(dark, undefined, [inspectProjectPalette(dark, profile)]);
    expect(report).toContain('`fixedColors.tag-*x*`');
    expect(report).toContain('Hue is too close to tag-\\*x\\* or is neutral.');
    const headings = report.split('\n').filter((line) => line.startsWith('#'));
    expect(headings.every((line) => /^#{1,3} [A-Z][\w ]+$/.test(line))).toBe(true);
  });
});

describe('DESIGN.md 用途說明', () => {
  it('依序說明風格、表面、文字、操作、狀態、邊界與圖表，比值無條件捨去', () => {
    const design = renderDesign(dark);
    const order = ['## Color usage', '### Character', '### Surfaces', '### Text', '### Links', '### Buttons', '### Focus', '### Borders', '### Status', '### Charts', '### Project checks', '### Not covered'];
    const positions = order.map((heading) => design.indexOf(`\n${heading}\n`));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    for (const role of tokenRoles) expect(design).toContain(`- \`${role}\` \`${dark.tokens[role].hex}\``);
    const text = dark.contrast.find(({ foreground, background }) => foreground === 'text' && background === 'surface')!;
    const shown = (Math.floor(text.ratio * 100 + 1e-9) / 100).toFixed(2);
    expect(design).toContain(`Text on \`surface\`: ${shown} (needs 4.5) Pass`);
    expect(design).toContain('Decorative on `background`');
    expect(design).toContain('Focus on `background` (focus)');
    expect(design).toContain('Not covered: typography, spacing');
  });

  it('主色在底色上只達填色門檻時，列明比值與門檻且不建議作一般文字', () => {
    const palette = withAccent(dark, '#5a8fd8');
    const fill = palette.contrast.find(({ foreground, background }) => foreground === 'accent' && background === 'surface')!;
    expect(fill.ratio).toBeGreaterThanOrEqual(3);
    expect(contrastRatio('#5a8fd8', palette.tokens.surface.hex, palette.tokens.background.hex)).toBeLessThan(4.5);
    const line = renderDesign(palette).split('\n').find((entry) => entry.startsWith('- `accent` '))!;
    expect(line).toContain('Primary button fill.');
    expect(line).toMatch(/Fill on `surface`: \d\.\d\d \(needs 3\) Pass/);
    expect(line).toContain('Not for ordinary text: below 4.5 on `surface`.');
    expect(line).not.toContain('Text on');
  });

  it('專案 split 檢查以目前 HEX 說明 accentText，主色只作填色', () => {
    const palette = withAccent(dark, '#5a8fd8');
    const project = inspectProjectPalette(palette, parseIntegrationProfile(split));
    const design = renderDesign(palette, undefined, [project]);
    const accentText = project.derivedTokens!.accentText!;
    expect(design).toContain(`- \`accentText\` \`${accentText}\` — Accent-colored text. Use it instead of the accent fill for text on \`surface\`.`);
    expect(design).toMatch(/`accentText` .*Text on `surface`: \d\.\d\d \(needs 4\.5\) Pass/);
    expect(design).toMatch(/- `accent` .*Project: fill only on `surface` \(\d\.\d\d, text needs 4\.5\)\. Use `accentText` for text on `surface`\./);
    expect(design).toContain('- Checked against the current HEX values:');
  });

  it('衍生文字色只在通過的底色推薦，未通過與未涵蓋的底色分開說明', () => {
    const set = (role: 'background' | 'surface' | 'accent', hex: string) => ({ [role]: { ...dark.tokens[role], hex } });
    const palette = restorePalette({ ...dark, tokens: { ...dark.tokens, ...set('background', '#111111'), ...set('surface', '#eeeeee'), ...set('accent', '#5385c8') } });
    const project = inspectProjectPalette(palette, parseIntegrationProfile({ schemaVersion: 1, modes: { dark: {
      textUsage: { accent: ['background', 'surface'] }, accentUsage: 'split' } } }));
    expect(project.derivedTokens!.accentText).toBe('#5385c8');
    const surfaceCheck = project.checks.find(({ id }) => id === 'textUsage.accentText.surface')!;
    expect(surfaceCheck.ratio).toBeGreaterThan(3.25);
    expect(surfaceCheck.ratio).toBeLessThan(3.26);
    const lines = renderDesign(palette, undefined, [project]).split('\n');
    const accentText = lines.find((entry) => entry.startsWith('- `accentText` '))!;
    expect(accentText).toContain('Use it instead of the accent fill for text on `background`.');
    expect(accentText).toContain('Not for ordinary text on `surface`.');
    expect(accentText).toContain('Text use on `surfaceRaised`, `surfaceHover`: not verified.');
    expect(accentText).toContain('Text on `surface`: 3.25 (needs 4.5) Fail');
    const accent = lines.find((entry) => entry.startsWith('- `accent` '))!;
    expect(accent).toContain('Use `accentText` for text on `background`.');
    expect(accent).toContain('No verified text color on `surface`; not for ordinary text there.');
    for (const line of [accent, accentText]) {
      expect(line).not.toMatch(/for text\.(?! on)|use `accentText` for text\./);
      expect(line).not.toContain('instead of the accent fill for text;');
    }
  });

  it('退回 onAccent 後仍不合格時，不得把退回動作列為通過', () => {
    const palette = restorePalette({ ...dark, tokens: { ...dark.tokens, onAccent: dark.tokens.accent } });
    const profile = parseIntegrationProfile({ schemaVersion: 1, modes: { dark: { onText: dark.tokens.accent.hex } } });
    const line = renderDesign(palette, undefined, [inspectProjectPalette(palette, profile)]).split('\n').find(x => x.startsWith('- `inkOnAccent`'))!;
    expect(line).toContain('Fell back to onAccent.');
    expect(line).not.toContain('Pass — Fell back');
    expect(line).toContain('Text on `accent`: 1.00 (needs 4.5) Fail');
    expect(line).toContain('Not for ordinary text on `accent` (default)');
  });

  it('配對兩側分開列出可用、不可用與缺少檢查的狀態', () => {
    const profile = parseIntegrationProfile({ schemaVersion: 1, modes: { dark: { onText: 'tinted' }, light: { onText: 'tinted' } } });
    const mixed = inspectProjectPalette(pair.dark, profile);
    mixed.checks = mixed.checks.filter(x => x.id !== 'onText.inkOnAccent.accentActive');
    Object.assign(mixed.checks.find(x => x.id === 'onText.inkOnAccent.accentHover')!, { ratio: 2, pass: false });
    const lines = renderPairDesign(pair, [mixed, inspectProjectPalette(pair.light, profile)]).split('\n').filter(x => x.startsWith('- `inkOnAccent`'));
    expect(lines[0]).toContain('Use for text on `accent` (default)');
    expect(lines[0]).toContain('Not for ordinary text on `accentHover` (hover)');
    expect(lines[0]).toContain('Text on `accentActive` (active): not verified');
    expect(lines[0]).not.toContain('Project text on `accent` fills.');
    expect(lines[1]).toContain('Project text on `accent` fills.');
  });

  it('缺乏專案證據、報告過期或未涵蓋此模式時，專案用途標示未驗證', () => {
    const missing = renderDesign(dark);
    expect(missing).toContain('- Not verified: no project settings were checked for this palette. Project roles such as `accentText`, `inkOn*` and admin roles are not described.');
    const project = inspectProjectPalette(dark, parseIntegrationProfile(split));
    const stale = renderDesign(withAccent(dark, '#5a8fd8'), undefined, [project]);
    expect(stale).toContain('- Not verified: the supplied project results belong to a different palette, mode or token hash.');
    expect(stale).not.toContain('`accentText` `');
    const uncovered = renderDesign(light, undefined, [inspectProjectPalette(light, parseIntegrationProfile(split))]);
    expect(uncovered).toContain('- Not verified: the project settings have no rules for light.');
    for (const design of [missing, stale, uncovered]) {
      expect(design.split('\n').find((entry) => entry.startsWith('- `accent` '))).toContain('Text use: not verified; checked only as a fill.');
      expect(design).not.toMatch(/Use (it|`accentText`) /);
    }
  });
});

describe('雙主題 DESIGN.md', () => {
  it('兩側各自說明並按角色對照跨模式差異', () => {
    const design = renderPairDesign(pair);
    expect(design).toContain('\n### Color usage\n');
    expect(design.match(/\n### Color usage\n/g)).toHaveLength(2);
    expect(design).toContain('\n## Role comparison\n');
    expect(design).toContain('Strategy `paired`: both sides come from the same seed and hue direction');
    expect(design).toContain('Use dark values only under the dark theme scope and light values only under the light scope.');
    for (const role of tokenRoles) {
      expect(design).toContain(`- \`${role}\`: dark \`${pair.dark.tokens[role].hex}\``);
    }
    expect(design).toMatch(/- `accent`: dark `#[\da-f]{6}` \(L \d\.\d\d, C \d\.\d\d, H \d+°\) · light `#[\da-f]{6}` \(L \d\.\d\d, C \d\.\d\d, H \d+°\)/);
    const project = [pair.dark, pair.light].map((side) => inspectProjectPalette(side, parseIntegrationProfile(split)));
    const checked = renderPairDesign(pair, project);
    const [darkPart, lightPart] = checked.split('\n## Light\n');
    expect(darkPart).toContain('`accentText` `');
    expect(darkPart).toContain('instead of the accent fill for text on `surface`.');
    expect(lightPart).toContain('- Not verified: the project settings have no rules for light.');
    // 淺色側沒有專案檢查，不得引用深色側的通過結果。
    expect(lightPart.split('\n## Role comparison\n')[0]).not.toMatch(/Use (it|`accentText`) /);
    expect(lightPart.split('\n').find((entry) => entry.startsWith('- `accent` '))).toContain('Text use: not verified; checked only as a fill.');
  });
});

describe('CLI 匯出 DESIGN.md', () => {
  const entry = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  // 整合測試循序啟動多個 CLI 子程序，只在這裡放寬逾時。
  const cliTimeout = 30_000;

  it('generate 不提前產生 DESIGN.md；選定配對後以 --integration 分側說明，未涵蓋的模式標示未驗證', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'palette-design-'));
    const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8' });
    await writeFile(join(directory, 'project.json'), JSON.stringify(split));
    const generated = run('generate', '--mode', 'both', '--seed', '20261205', '--candidates', '128', '--count', '2', '--out', 'out');
    expect(generated.status, generated.stderr).toBe(0);
    const files = [...await readdir(join(directory, 'out'), { recursive: true })].map(String);
    expect(files.filter((name) => /design|\.md$/i.test(name))).toEqual([]);

    const input = join('out', 'pairs', '001.json');
    expect(run('export', input, '--format', 'design', '--out', 'plain.md').status).toBe(0);
    const plain = await readFile(join(directory, 'plain.md'), 'utf8');
    expect(plain.match(/Not verified: no project settings were checked/g)).toHaveLength(2);

    const exported = run('export', input, '--format', 'design', '--integration', 'project.json', '--out', 'DESIGN.md', '--json');
    expect(exported.status, exported.stderr).toBe(0);
    const design = await readFile(join(directory, 'DESIGN.md'), 'utf8');
    const selected = JSON.parse(await readFile(join(directory, input), 'utf8')) as ThemePair;
    const [darkPart, lightPart] = design.split('\n## Light\n');
    expect(darkPart).toContain(`- Token hash: \`${selected.dark.tokenHash}\``);
    expect(lightPart).toContain(`- Token hash: \`${selected.light.tokenHash}\``);
    const accentText = inspectProjectPalette(selected.dark, parseIntegrationProfile(split)).derivedTokens!.accentText!;
    expect(darkPart).toContain(`- \`accentText\` \`${accentText}\``);
    expect(lightPart).toContain('- Not verified: the project settings have no rules for light.');
    expect(lightPart).not.toContain('`accentText` `');
    expect(design).toBe(renderPairDesign(selected, [selected.dark, selected.light].map((side) => inspectProjectPalette(side, parseIntegrationProfile(split)))));

    const css = run('export', input, '--format', 'css', '--integration', 'project.json', '--out', 'theme.css');
    expect(css.status).toBe(2);
    expect(css.stderr).toContain('Use --integration only with --map or --format design.');
  }, cliTimeout);
});
