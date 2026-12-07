import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { explore, exploreThemes } from '../../packages/color-engine/src/index.ts';
import { renderPreview } from '../../packages/preview-components/src/index.ts';

const request = { schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12 } as const;

test('離線預覽列出元件對照，嵌入版只有主色行', () => {
  const palette = explore(request).palettes[6];
  const file = renderPreview([palette]);
  expect(file).toContain('Accent: fill ✓ · text 3.0');            // 最低值落在 3.0x
  expect(file).toContain('(reference, not checked)');
  expect(file).toContain('<caption>Component checks</caption>');
  expect(file).toContain('<p class="meta accent-usage">Accent: fill ✓ · text 3.02:1 ✗ (reference, not checked) · links use link ✓</p>');
  expect(file).toContain('<th scope="row">Accent as text</th><td>accent / surface</td><td>3.31</td><td>4.5:1</td><td>Reference · not checked</td>');
  const embedded = renderPreview([palette], true);
  expect(embedded).toContain('class="meta accent-usage"');
  expect(embedded).not.toContain('component-checks');
});

test('雙主題兩側都有元件對照', () => {
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  expect(renderPreview(result.pairs).match(/Component checks/g)).toHaveLength(2);
});

test('專案檢查改用已驗證的主色行，固定色名稱經跳脫且表格排在專案驗證之前', () => {
  const profile = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  profile.modes.dark.fixedColors[1].id = '<tape>';
  const result = explore({ ...request, integration: profile });
  const file = renderPreview([result.palettes[0]], false, undefined, { project: result.integration!.palettes });
  expect(file).toMatch(/Accent: fill ✓ · text checked on background\/surface\/surfaceRaised, lowest \d+\.\d\d:1 ✓ · links use link ✓/);
  expect(file).toContain('<th scope="row">Fixed color · &lt;tape&gt;</th><td>&lt;tape&gt; / surface</td>');
  expect(file).not.toContain('<tape>');
  expect(file).not.toContain('Reference · not checked');
  expect(file.indexOf('<caption>Component checks</caption>')).toBeLessThan(file.indexOf('<summary>Project validation</summary>'));
});

test('匯入報告的底色名稱是自由文字，主色行與配對欄都須跳脫', () => {
  const profile = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  const result = explore({ ...request, integration: profile });
  const background = '<img src=x onerror=alert(1)>';
  const project = result.integration!.palettes.map((outcome) => ({ ...outcome,
    checks: outcome.checks.map((check) => check.background ? { ...check, background } : check) }));
  for (const embedded of [false, true]) {
    const html = renderPreview([result.palettes[0]], embedded, undefined, { project });
    expect(html).toContain('checked on &lt;img src=x onerror=alert(1)&gt;/');
    expect(html).not.toContain('<img');
  }
});
