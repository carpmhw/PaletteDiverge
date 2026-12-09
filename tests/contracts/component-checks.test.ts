import { expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminRolesFor, componentChecks, explore, formatRatio, importPalette, summarizeCandidates } from '../../packages/color-engine/src/index.ts';
import { projectContrast, projectSurfaceColor } from '../../packages/color-engine/src/contrast.ts';
import { renderPreview } from '../../packages/preview-components/src/index.ts';

const fixture = fileURLToPath(new URL('../fixtures/project-integration-admin.json', import.meta.url));
const request = { schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12 } as const;
const baseline = () => explore(request).palettes[6];
const integrated = () => {
  const result = explore({ ...request, integration: JSON.parse(readFileSync(fixture, 'utf8')) });
  return { palette: result.palettes[0], project: result.integration!.palettes[0] };
};

test('沒有專案設定時，主色作文字只給參考值', () => {
  const palette = baseline();
  expect(palette.tokens.accent.hex).toBe('#008cb5');
  const rows = componentChecks(palette).filter(({ component }) => component === 'accentAsText');
  expect(rows.map(({ background }) => background)).toEqual(['background', 'surface', 'surfaceRaised']);
  expect(rows.every(({ source }) => source === 'reference')).toBe(true);
  expect(rows.find(({ background }) => background === 'surface')).toMatchObject({ ratio: expect.closeTo(3.306, 2), pass: false });
});

test('required 與 project 列的數字與原報告逐值相同', () => {
  const { palette, project } = integrated();
  for (const outcome of [undefined, project]) {
    const rows = componentChecks(palette, outcome).filter(({ source, component }) => source !== 'reference' && component !== 'fixedColor');
    for (const row of rows) {
      const original = row.source === 'required'
        ? palette.contrast.find((check) => check.foreground === row.foreground && check.background === row.background && check.state === 'default')
        : outcome!.checks.find((check) => check.foreground === row.foreground && check.background === row.background && check.ratio !== undefined);
      expect(row.ratio).toBe(original!.ratio);
      expect(row.required).toBe(original!.required);
      expect(row.pass).toBe(original!.pass);
    }
  }
  const summarize = (outcome?: typeof project) => componentChecks(palette, outcome)
    .map(({ component, foreground, background, source }) => `${component}:${foreground}/${background}:${source}`);
  const required = ['background', 'surface', 'surfaceRaised', 'surfaceHover'].map((on) => `link:link/${on}:required`)
    .concat('primaryButton:onAccent/accent:required');
  expect(summarize()).toEqual([...required,
    ...['background', 'surface', 'surfaceRaised'].map((on) => `accentAsText:accent/${on}:reference`),
    ...['Success', 'Warning', 'Danger', 'Info'].map((status) => `statusBadge:on${status}/${status.toLowerCase()}:required`)]);
  expect(summarize(project).filter((row) => !row.startsWith('fixedColor'))).toEqual([...required,
    ...['background', 'surface', 'surfaceRaised'].map((on) => `accentAsText:accent/${on}:project`),
    ...['success', 'warning', 'danger', 'info'].map((status) => `statusBadge:${status}Text/${status}Subtle:project`)]);
});

test('傳入即時推導的檢查時狀態徽章標為 derived，專案衍生角色仍優先', () => {
  const palette = baseline();
  const derived = adminRolesFor(palette).checks;
  const rows = componentChecks(palette, undefined, derived).filter(({ component }) => component === 'statusBadge');
  expect(rows.map(({ foreground, background, source }) => `${foreground}/${background}:${source}`))
    .toEqual(['success', 'warning', 'danger', 'info'].map((status) => `${status}Text/${status}Subtle:derived`));
  expect(rows[0].ratio).toBe(derived.find(({ id }) => id === 'admin.successText.successSubtle')!.ratio);
  const { palette: checked, project } = integrated();
  expect(componentChecks(checked, project, adminRolesFor(checked).checks).filter(({ component }) => component === 'statusBadge')
    .every(({ source }) => source === 'project')).toBe(true);
});

test('兩個固定色在各自底色各一列', () => {
  const { palette, project } = integrated();
  const rows = componentChecks(palette, project).filter(({ component }) => component === 'fixedColor');
  expect(rows.map(({ foreground, background }) => `${foreground}/${background}`))
    .toEqual(['address-tape/surface', 'address-tape/background', 'address-tape-private/surface']);
  for (const row of rows) {
    const original = project.checks.find((check) => check.hex && check.foreground === row.foreground && check.background === row.background)!;
    expect(row).toMatchObject({ source: 'project', ratio: original.ratio, required: 3, pass: original.pass });
  }
});

test('半透明主色先疊到底色再算參考值', () => {
  const base = baseline();
  const palette = importPalette({ ...base, tokens: { ...base.tokens, accent: { ...base.tokens.accent, hex: '#008cb580' } } });
  const row = componentChecks(palette).find(({ component, background }) => component === 'accentAsText' && background === 'surface')!;
  expect(row.ratio).toBe(projectContrast('#008cb580', projectSurfaceColor(palette, 'surface')));
});

test('摘要的 accentText 取自元件對照的最低值', () => {
  const palette = baseline();
  const ratios = componentChecks(palette).filter(({ component }) => component === 'accentAsText').map(({ ratio }) => ratio);
  expect(summarizeCandidates([palette], 'en')[0].accentText)
    .toEqual({ source: 'reference', minRatio: Math.min(...ratios), pass: false });
});

test('摘要只套用身分相符的專案檢查', () => {
  const { palette, project } = integrated();
  const ratios = project.checks.filter(({ id }) => id.startsWith('textUsage.accent.')).map(({ ratio }) => ratio!);
  expect(summarizeCandidates([palette], 'en', [project])[0].accentText)
    .toEqual({ source: 'project', minRatio: Math.min(...ratios), pass: ratios.every((ratio) => ratio >= 4.5) });
  expect(summarizeCandidates([palette], 'en', [{ ...project, tokenHash: baseline().tokenHash }])[0].accentText.source)
    .toBe('reference');
});

test('split 的元件對照、摘要與主色行都改用 accentText', () => {
  const result = explore({ ...request, integration: { schemaVersion: 1, modes: { dark: {
    textUsage: { accent: ['background', 'surface', 'surfaceRaised'] }, accentUsage: 'split' } } } });
  const index = result.palettes.findIndex(({ tokens }) => tokens.accent.hex === '#008cb5');
  expect(index).toBeGreaterThanOrEqual(0);
  const palette = result.palettes[index];
  const project = result.integration!.palettes[index];
  const ratios = project.checks.filter(({ id }) => id.startsWith('textUsage.accentText.')).map(({ ratio }) => ratio!);
  const rows = componentChecks(palette, project).filter(({ component }) => component === 'accentAsText');
  expect(rows.map(({ foreground, source }) => `${foreground}:${source}`)).toEqual(Array(3).fill('accentText:project'));
  expect(summarizeCandidates([palette], 'en', [project])[0].accentText)
    .toEqual({ source: 'project', minRatio: Math.min(...ratios), pass: true });
  const html = renderPreview([palette], false, undefined, { template: 'admin', project: [project] });
  expect(html).toContain(`Accent: fill ✓ · fill only, text uses accentText (lowest ${formatRatio(Math.min(...ratios))}:1 ✓) · links use link ✓`);
  // 只有 accentText 的報告不算帶有後台角色，版型仍須即時推導。
  expect(html).toContain('19 admin roles derived on demand');
});

test('CLI 的 generate 摘要帶入專案檢查', () => {
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), 'palettediverge-components-'));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  try {
    expect(run('generate', '--mode', 'dark', '--seed', request.seed, '--count', '1', '--integration', fixture, '--summary', '--out', 'out').status).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, 'out', 'candidate-summary.json'), 'utf8'))[0].accentText.source).toBe('project');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 15_000);
