import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

test('本機整合設定可生成，編輯後即重算專案文字用途', async ({ page, context }) => {
  await page.goto('/');
  const requested: string[] = [];
  page.on('request', (request) => requested.push(request.url()));
  await page.getByText('Project settings', { exact: true }).click();
  const input = page.getByLabel('Project settings JSON');
  const profile = fileURLToPath(new URL('../fixtures/project-integration.json', import.meta.url));
  await expect(page.getByText('No project settings loaded.')).toBeVisible();
  await context.setOffline(true);
  await input.setInputFiles(profile);
  await expect(page.getByText('Project settings loaded: dark.')).toBeVisible();
  expect(requested).toEqual([]);
  await context.setOffline(false);
  await page.getByLabel('Results').fill('2');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Preview palette 2' })).toBeVisible();
  const previewing = page.locator('.metadata', { hasText: /^Previewing/ });
  await expect(previewing).toContainText('Nearest distance');
  const bundled = fileURLToPath(new URL('../../skills/color-exploration/scripts/color-explore.mjs', import.meta.url));
  const output = spawnSync(process.execPath, [bundled, 'generate', '--integration', profile, '--summary', '--count', '2',
    '--seed', '20261205', '--out', test.info().outputPath('工作 目錄'), '--json'], { encoding: 'utf8' });
  expect(output.status, output.stderr).toBe(0);
  const cli = JSON.parse(output.stdout);
  await expect(previewing).toContainText(cli.summaries[0].label);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Inspect' });
  await expect(inspector.getByText('Project checks passed', { exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await inspector.getByRole('button', { name: 'Download JSON' }).click();
  expect(JSON.parse(await readFile(await (await download).path(), 'utf8'))).toEqual(cli.palettes[0]);
  await inspector.getByLabel('Semantic role').selectOption('accent');
  await inspector.getByLabel('Token HEX').fill('#000000');
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
  await expect(inspector.getByText('Project checks failed', { exact: true })).toBeVisible();
  await page.getByLabel('Theme mode').selectOption('light');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('does not apply to light');
});

test('Admin 離線預覽使用衍生角色，CSS 先審閱再下載', async ({ page, context }) => {
  await page.goto('/');
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles({
    name: 'admin.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, modes: { dark: {
      roleSet: 'admin', fixedColors: [{ id: 'stock-tag', hex: '#f6e27a', on: ['surface'], minContrast: 3 }],
    } } })),
  });
  await page.getByLabel('Results').fill('1');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await page.getByRole('button', { name: 'Preview palette 1' }).waitFor();
  await context.setOffline(true);
  await page.getByLabel('Preview template').selectOption('admin');
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('[data-admin-roles]')).toBeVisible();
  await expect(frame.getByText('stock-tag', { exact: true })).toBeVisible();
  await frame.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(frame.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByText('Review CSS mapping', { exact: true }).click();
  await page.getByLabel('CSS mapping JSON').setInputFiles({
    name: 'mapping.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, modes: { dark: {
      variables: [{ name: '--sidebar', role: 'navBackground' }],
    } } })),
  });
  await expect(page.getByText(/--sidebar ← navBackground/)).toBeVisible();
  const result = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download mapped CSS' }).click();
  expect((await result).suggestedFilename()).toBe('mapped-theme.css');
});

test('切換檢查模式後沿用同一份 CSS 映射', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByLabel('Results').fill('1');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await page.getByRole('button', { name: 'Preview theme pair 1' }).waitFor();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByText('Review CSS mapping', { exact: true }).click();
  await page.getByLabel('CSS mapping JSON').setInputFiles({
    name: 'dual-map.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, modes: {
      dark: { variables: [{ name: '--dark-panel', role: 'surface' }] },
      light: { variables: [{ name: '--light-panel', role: 'surface' }] },
    } })),
  });
  await expect(page.getByText(/--dark-panel ← surface/)).toBeVisible();
  await page.getByRole('combobox', { name: /Inspect theme/ }).selectOption('light');
  await expect(page.getByText(/--light-panel ← surface/)).toBeVisible();
  await expect(page.getByText(/--dark-panel ← surface/)).toHaveCount(0);
});
