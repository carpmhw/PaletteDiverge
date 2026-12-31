import { closeTool, openTool } from './explorer-tools.ts';
import { exchanges, instrumentWorkers } from './worker-probe.ts';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { canonicalJson, formatRatio } from '../../packages/color-engine/src/index.ts';

test('匯入面板只有兩個具名入口，鍵盤可依序讀到選檔後果', async ({ page }) => {
  await page.goto('/');
  await openTool(page, 'Import');
  const palette = page.getByLabel('Import palette JSON');
  const design = page.getByLabel('Import DESIGN.md');
  await expect(page.locator('#panel-import input[type=file]')).toHaveCount(2);
  await expect(palette).toHaveAccessibleDescription(/append.*candidate/i);
  await palette.focus();
  await page.keyboard.press('Tab');
  await expect(design).toBeFocused();
  await expect(design).toHaveAccessibleDescription(/confirm.*settings.*generate/i);
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.getByLabel('匯入色票 JSON')).toHaveAccessibleDescription(/新增.*候選/);
  await expect(page.getByLabel('匯入 DESIGN.md')).toHaveAccessibleDescription(/確認.*設定.*生成/);
});

test('Explorer 產生、並排、編輯及匯出固定 seed 方案', async ({ context, page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Palette Explorer' })).toBeVisible();
  const generate = page.getByRole('button', { name: 'Generate' });
  await generate.focus();
  await expect(generate).toBeFocused();
  await expect(generate).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /Preview palette/ })).toHaveCount(12);
  for (const index of [1, 2, 3, 4]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (4)', exact: true }).click();
  await expect(page.frameLocator('iframe').locator('.sample')).toHaveCount(4);
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 5', exact: true })).toBeDisabled();
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Sprint overview' })).toHaveCount(4);
  await page.getByRole('button', { name: 'Preview palette 1', exact: true }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const request = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const download = await request;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const browserPalette = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  const root = test.info().outputPath('cli');
  const generated = spawnSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--out', root, '--json'], { encoding: 'utf8' });
  expect(generated.status).toBe(0);
  expect(canonicalJson(browserPalette)).toBe(canonicalJson(JSON.parse(generated.stdout).palettes[0]));
  const bundle = fileURLToPath(new URL('../../skills/color-exploration/scripts/color-explore.mjs', import.meta.url));
  const bundled = spawnSync(process.execPath, [bundle, 'generate', '--seed', '20261205', '--out', test.info().outputPath('bundle'), '--json'], { encoding: 'utf8' });
  expect(bundled.status).toBe(0);
  expect(bundled.stdout).toBe(generated.stdout);
  await page.getByLabel('Semantic role').selectOption('onAccent');
  await page.getByLabel('Token HEX').fill(browserPalette.tokens.accent.hex);
  await page.getByRole('button', { name: 'Apply HEX' }).click();
  await expect(page.getByText('Required contrast failed', { exact: true })).toBeVisible();
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({
    name: 'source.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(browserPalette)),
  });
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 13 fixed preview');
  await closeTool(page);
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 1', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText('Required contrast passed', { exact: true })).toBeVisible();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByLabel('Export format').selectOption('css');
  await page.getByRole('button', { name: 'Copy CSS' }).click();
  await expect(page.getByText('CSS copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('[data-theme="dark"]');
  await page.getByLabel('Semantic role').selectOption('accent');
  await expect(page.locator('.token-value code')).toHaveText(browserPalette.tokens.accent.oklch);
  await page.getByLabel('Hue').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.token-value code')).not.toHaveText(browserPalette.tokens.accent.oklch);
  await page.screenshot({ path: test.info().outputPath('desktop.png'), fullPage: true });
});

test('頁首顯示固定淺色的 logo，不受系統深色模式影響', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const header = page.locator('.site-header');
  await expect(header.locator('strong')).toHaveText('PaletteDiverge');
  const logo = header.locator('strong svg');
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute('aria-hidden', 'true');
  await expect(logo.locator('circle')).toHaveCount(4);
  await expect(logo.locator('line').first()).toHaveCSS('stroke', 'rgb(32, 32, 34)');
});

test('窄螢幕不水平溢出，生成可取消後重新執行', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByText('Advanced generation').click();
  await page.getByLabel('Candidates', { exact: true }).fill('4096');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.message')).toContainText('Cancelled');
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Sprint overview' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.locator('iframe').scrollIntoViewIfNeeded();
  await page.locator('iframe').screenshot({ path: test.info().outputPath('mobile-preview.png') });
  await page.screenshot({ path: test.info().outputPath('mobile.png'), fullPage: true });
});

test('雙主題共用固定布局，手動選項優先，匯出符合 CLI 與 bundle', async ({ page }) => {
  await instrumentWorkers(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  const frameColor = await page.locator('.shell').evaluate((shell) => getComputedStyle(shell).backgroundColor);
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByLabel('Results').fill('2');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 theme pairs found.')).toBeVisible();
  const preview = page.frameLocator('iframe[title="Theme pair 1 fixed preview"]');
  const dark = preview.locator('[data-preview-mode="dark"]');
  const light = preview.locator('[data-preview-mode="light"]');
  for (const panel of [dark, light]) {
    await expect(panel.getByRole('heading', { name: 'Sprint overview' })).toBeVisible();
  }
  const preference = preview.getByLabel('Preview mode');
  await dark.getByLabel('Filter tasks').fill('Interface');
  await expect(light.getByLabel('Filter tasks')).toHaveValue('Interface');
  await preference.selectOption('system');
  await expect(dark).toBeHidden();
  await expect(light).toBeVisible();
  await expect(light.getByLabel('Filter tasks')).toHaveValue('Interface');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(dark).toBeVisible();
  await expect(light).toBeHidden();
  await preference.selectOption('light');
  await expect(dark).toBeHidden();
  await expect(light).toBeVisible();
  await expect(page.locator('.shell')).toHaveCSS('background-color', frameColor);
  await preference.selectOption('both');

  for (const pairing of ['paired', 'independent']) {
    if (pairing === 'independent') {
      await page.getByLabel('Pairing').selectOption(pairing);
      await page.getByRole('button', { name: 'Generate' }).click();
      await expect(page.getByText('2 of 2 theme pairs found.')).toBeVisible();
    }
    await page.getByRole('button', { name: 'Inspect', exact: true }).click();
    const request = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download JSON' }).click();
    const browserPair = await readFile(await (await request).path(), 'utf8');
    let output: string | undefined;
    for (const [name, relative] of [
      ['cli', '../../apps/cli/src/index.ts'],
      ['bundle', '../../skills/color-exploration/scripts/color-explore.mjs'],
    ]) {
      const entry = fileURLToPath(new URL(relative, import.meta.url));
      const generated = spawnSync(process.execPath, [entry, 'generate', '--mode', 'both', '--pairing', pairing,
        '--seed', '20261205', '--count', '2', '--out', test.info().outputPath(`${name}-${pairing}`), '--json'], { encoding: 'utf8' });
      expect(generated.status, generated.stderr).toBe(0);
      const batch = (await exchanges(page)).at(-1)!.response as { result: { pairs: unknown[] } };
      expect(canonicalJson(batch.result.pairs)).toBe(canonicalJson(JSON.parse(generated.stdout).pairs));
      expect(browserPair.trim()).toBe(canonicalJson(JSON.parse(generated.stdout).pairs[0]));
      if (output) expect(generated.stdout).toBe(output);
      output = generated.stdout;
    }
  }
  const report = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download diagnostics' }).click();
  const reportFile = await report;
  expect(reportFile.suggestedFilename()).toBe('theme-pair-diagnostics.json');
  expect(JSON.parse(await readFile(await reportFile.path(), 'utf8'))).toMatchObject({
    dark: { requested: 2, contrast: expect.any(Array) },
    light: { requested: 2, contrast: expect.any(Array) },
  });
  await page.screenshot({ path: test.info().outputPath('dual-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: test.info().outputPath('dual-mobile.png'), fullPage: true });
});

// 檢查頁的對比表顯示無條件捨去的數字；JSON 內仍是原值，兩者以 formatRatio 對照。
test('檢查頁的對比值無條件捨去，與四捨五入不同', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('button', { name: /Preview palette/ })).toHaveCount(12);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const request = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const palette = JSON.parse(await readFile((await (await request).path())!, 'utf8')) as { contrast: { ratio: number }[] };
  const index = palette.contrast.findIndex(({ ratio }) => formatRatio(ratio) !== ratio.toFixed(2));
  expect(index).toBeGreaterThanOrEqual(0);
  const ratio = palette.contrast[index].ratio;
  await expect(page.getByRole('region', { name: 'Contrast matrix' }).locator('tbody tr').nth(index).locator('td').nth(2)).toHaveText(formatRatio(ratio));
});
