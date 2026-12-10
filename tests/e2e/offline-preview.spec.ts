import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { buildPalette, explore, exploreThemes, mapToGamut } from '../../packages/color-engine/src/index.ts';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderPreview } from '../../packages/preview-components/src/index.ts';

test('自包含預覽可從檔案離線比較、檢查對比及操作原生對話框', async ({ context, page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'palette offline '));
  const path = join(directory, '預覽.html');
  try {
    const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
    await writeFile(path, renderPreview(palettes));
    await context.setOffline(true);
    const external: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith('http')) external.push(request.url());
    });
    await page.goto(pathToFileURL(path).href);
    await expect(page.getByRole('heading', { name: 'Sprint overview' })).toHaveCount(2);
    await page.getByText('Contrast report', { exact: true }).first().click();
    await expect(page.getByRole('table', { name: 'Color pairs' }).first()).toBeVisible();
    const trigger = page.getByRole('button', { name: 'Review', exact: true }).first();
    await trigger.focus();
    await trigger.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Review sprint' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    expect(external).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('透明預覽採對比報告使用的黑色底層', async ({ page }) => {
  const [original] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const candidate = buildPalette(original, {
    ...original.tokens,
    background: mapToGamut('#00000000'),
    textMuted: mapToGamut('#777777'),
  });
  const pair = candidate.contrast.find(({ foreground, background }) => foreground === 'textMuted' && background === 'background');
  expect(pair?.pass).toBe(true);
  for (const embedded of [false, true]) {
    await page.setContent(renderPreview([candidate], embedded));
    await expect(page.locator('.sample')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  }
});

test('CLI 預覽不需展開即可看到元件對照', async ({ context, page }) => {
  const output = test.info().outputPath('checks');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--mode', 'dark', '--seed', '20261205', '--count', '2', '--out', output]);
  await context.setOffline(true);
  await page.goto(pathToFileURL(join(output, 'preview.html')).href);
  await expect(page.locator('details[open]')).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'Component checks' }).first()).toBeVisible();
  // 窄螢幕由表格容器捲動，整頁不得橫向溢出。
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('CLI 雙主題 HTML 離線支援系統偏好、手動覆寫與並排', async ({ context, page }) => {
  const output = test.info().outputPath('dual');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--mode', 'both', '--seed', '20261205', '--count', '1', '--out', output]);
  await context.setOffline(true);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(pathToFileURL(join(output, 'preview.html')).href);
  const preview = page.getByLabel('Preview mode');
  await expect(page.getByRole('heading', { name: 'Sprint overview' })).toHaveCount(2);
  await page.locator('[data-preview-mode="dark"]').getByLabel('Filter tasks').fill('Release');
  await preview.selectOption('system');
  await expect(page.locator('[data-preview-mode="light"]')).toBeVisible();
  await expect(page.locator('[data-preview-mode="light"]').getByLabel('Filter tasks')).toHaveValue('Release');
  await expect(page.locator('[data-preview-mode="dark"]')).toBeHidden();
  await preview.selectOption('dark');
  await expect(page.locator('[data-preview-mode="dark"]')).toBeVisible();
  await expect(page.locator('[data-preview-mode="light"]')).toBeHidden();
  await preview.selectOption('light');
  await page.locator('[data-preview-mode="light"]').getByRole('button', { name: 'Review', exact: true }).click();
  const close = page.getByRole('button', { name: 'Close', exact: true });
  await close.hover();
  await expect(close).toHaveCSS('background-clip', 'padding-box');
});

test('窄螢幕切換候選不需捲動', async ({ context, page }) => {
  const output = test.info().outputPath('review');
  const file = test.info().outputPath('審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '12', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  const external: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('http')) external.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(pathToFileURL(file).href);
  const position = page.locator('output.position');
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await expect(position).toHaveText('Palette 1 of 12');
  await expect(page.locator('.sample:visible')).toHaveCount(1);
  const scrollY = await page.evaluate(() => window.scrollY);
  await next.click();
  await expect(position).toHaveText('Palette 2 of 12');
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  const box = (await next.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  // 範例緊接在切換列下方，首屏即可看到。
  expect((await page.locator('.sample:visible').boundingBox())!.y).toBeLessThan(844 / 2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // 清單內方向鍵切換並帶著焦點走；超出視野的目前項目只捲動清單本身。
  const list = page.getByRole('navigation', { name: 'Candidates' });
  const item = (n: number) => list.getByRole('button', { name: `Palette ${n}`, exact: true });
  await item(2).focus();
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('Palette 3 of 12');
  await expect(item(3)).toBeFocused();
  await expect(item(3)).toHaveAttribute('aria-pressed', 'true');
  await expect(list.locator('[aria-pressed="true"]')).toHaveCount(1);
  await page.keyboard.press('ArrowLeft');
  await expect(position).toHaveText('Palette 2 of 12');
  await item(1).click();
  // 以 Tab 移到別的項目後，方向鍵從焦點所在項目起算。
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(item(3)).toBeFocused();
  await expect(position).toHaveText('Palette 1 of 12');
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('Palette 4 of 12');
  await expect(item(4)).toBeFocused();
  await item(1).click();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(position).toHaveText('Palette 12 of 12');
  await expect(item(12)).toBeInViewport({ ratio: 0.9 });
  await next.click();
  await expect(position).toHaveText('Palette 1 of 12');

  // 往下看範例時清單固定在頂端，仍可直接換組。
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect(list).toBeInViewport({ ratio: 1 });

  // 寬螢幕時範例與元件對照左右並排。
  await page.setViewportSize({ width: 1280, height: 800 });
  const sample = (await page.locator('.sample:visible').boundingBox())!;
  const checks = (await page.getByRole('table', { name: 'Component checks' }).boundingBox())!;
  expect(checks.x).toBeGreaterThanOrEqual(sample.x + sample.width);
  expect(external).toEqual([]);
});

test('雙主題審閱每步移動一組配對', async ({ context, page }) => {
  const output = test.info().outputPath('review-dual');
  const file = test.info().outputPath('配對審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--mode', 'both', '--seed', '20261205', '--count', '2', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.goto(pathToFileURL(file).href);
  const position = page.locator('output.position');
  const visible = page.locator('[data-preview-mode]:visible');
  await expect(position).toHaveText('Theme pair 1 of 2');
  await expect(visible).toHaveCount(2);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(position).toHaveText('Theme pair 2 of 2');
  await expect(visible).toHaveCount(2);
  await expect(visible.first()).toHaveAttribute('data-preview-group', '1');
  await expect(page.locator('[data-preview-mode="dark"]:visible')).toHaveCount(1);
  await expect(page.locator('[data-preview-mode="light"]:visible')).toHaveCount(1);
  // 模式選擇仍作用於目前配對，換組後維持。
  await page.getByLabel('Preview mode').selectOption('light');
  await expect(visible).toHaveCount(1);
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(visible).toHaveCount(1);
  await expect(visible).toHaveAttribute('data-preview-mode', 'light');
  await expect(visible).toHaveAttribute('data-preview-group', '0');
});

test('審閱頁兩組並排時名稱與主色用途在範例之上，中文候選項只佔一行', async ({ context, page }) => {
  const output = test.info().outputPath('review-heading');
  const file = test.info().outputPath('標題審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '3', '--summary', '--lang', 'zh-TW', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  const articles = page.locator('.review article:visible');
  await expect(articles).toHaveCount(2);
  for (const index of [0, 1]) {
    const article = articles.nth(index);
    const sample = (await article.locator('.sample').boundingBox())!;
    const meta = (await article.locator('.review-heading .meta').first().boundingBox())!;
    const accent = (await article.locator('.review-heading .accent-usage').boundingBox())!;
    expect(meta.y).toBeLessThan(sample.y);
    expect(accent.y).toBeLessThan(sample.y);
  }
  // 每個候選項可見文字只佔一列；排除色條與隱藏的 (pinned) 標記，另以按鈕高度涵蓋釘選項。
  const measure = () => page.locator('.candidate-list button').evaluateAll((buttons) => buttons.map((button) => {
    const rows = new Set<number>();
    for (const node of button.childNodes) {
      if (node instanceof Element && node.matches('.swatches, .visually-hidden')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const { top, width } of range.getClientRects()) if (width > 0) rows.add(Math.round(top));
    }
    return { rows: rows.size, height: button.getBoundingClientRect().height, pinned: button.hasAttribute('data-pinned') };
  }));
  const measured = await measure();
  expect(measured).toHaveLength(3);
  expect(Math.max(...measured.map(({ rows }) => rows))).toBe(1);
  expect(measured.filter(({ pinned }) => pinned)).toHaveLength(1);
  expect(new Set(measured.map(({ height }) => Math.round(height))).size).toBe(1);
});

test('釘選後兩組並排，同一徽章同高', async ({ context, page }) => {
  const output = test.info().outputPath('review-pin');
  const file = test.info().outputPath('釘選審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '3', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(pathToFileURL(file).href);
  const next = page.getByRole('button', { name: 'Next', exact: true });
  const previous = page.getByRole('button', { name: 'Previous', exact: true });
  const samples = page.locator('.sample:visible');
  const headings = page.locator('.review h2:visible');
  const list = page.getByRole('navigation', { name: 'Candidates' });

  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  const unpin = page.getByRole('button', { name: 'Unpin', exact: true });
  await expect(unpin).toBeVisible();
  await expect(samples).toHaveCount(1);
  await expect(list.getByRole('button', { name: 'Palette 1 (pinned)', exact: true })).toHaveAttribute('data-pinned', '');
  await next.click();
  await expect(samples).toHaveCount(2);
  await expect(headings).toHaveText(['Palette 1', 'Palette 2']);
  const badges = page.locator('.badge.success:visible');
  const left = (await badges.nth(0).boundingBox())!;
  const right = (await badges.nth(1).boundingBox())!;
  expect(right.x).toBeGreaterThan(left.x);
  expect(right.y).toBe(left.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);

  // 範例欄位仍跨組同步。
  await page.getByLabel('Filter tasks').first().fill('Release');
  await expect(page.getByLabel('Filter tasks').nth(1)).toHaveValue('Release');

  // 較窄時上下排列，目前組（Palette 2）在上、釘選組在下。
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(headings).toHaveText(['Palette 2', 'Palette 1']);
  const top = (await samples.nth(0).boundingBox())!;
  const bottom = (await samples.nth(1).boundingBox())!;
  expect(bottom.x).toBe(top.x);
  expect(bottom.y).toBeGreaterThanOrEqual(top.y + top.height);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(headings).toHaveText(['Palette 1', 'Palette 2']);

  // 目前組即釘選組時只顯示一份。
  await previous.click();
  await expect(headings).toHaveText(['Palette 1']);
  await unpin.click();
  await expect(list.locator('[data-pinned]')).toHaveCount(0);
  await expect(list.getByRole('button', { name: 'Palette 1', exact: true })).toBeVisible();

  // 釘選較後面的組，切到較前面的組時釘選組仍在左側。
  await previous.click();
  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  await next.click();
  await expect(headings).toHaveText(['Palette 3', 'Palette 1']);
  await next.click();
  await expect(headings).toHaveText(['Palette 3', 'Palette 2']);
  await page.getByRole('button', { name: 'Unpin Palette 3', exact: true }).click();
  await expect(headings).toHaveText(['Palette 2']);
  await expect(page.getByRole('button', { name: 'Pin for comparison', exact: true })).toBeVisible();
});

test('釘選可一鍵改釘，並可從其他組取消', async ({ context, page }) => {
  const output = test.info().outputPath('review-repin');
  const file = test.info().outputPath('改釘審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '3', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(file).href);
  const next = page.getByRole('button', { name: 'Next', exact: true });
  const headings = page.locator('.review h2:visible');
  const list = page.getByRole('navigation', { name: 'Candidates' });
  const pinThis = page.getByRole('button', { name: 'Pin this instead', exact: true });
  const unpinOther = page.getByRole('button', { name: /^Unpin Palette \d$/ });

  await expect(unpinOther).toBeHidden();
  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  await expect(unpinOther).toBeHidden();
  await next.click();
  await expect(pinThis).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unpin Palette 1', exact: true })).toBeVisible();
  await pinThis.click();
  await expect(list.getByRole('button', { name: 'Palette 2 (pinned)', exact: true })).toHaveAttribute('data-pinned', '');
  await expect(list.getByRole('button', { name: 'Palette 1', exact: true })).not.toHaveAttribute('data-pinned', '');
  await expect(list.locator('[data-pinned]')).toHaveCount(1);
  await expect(headings).toHaveText(['Palette 2']);
  await expect(page.getByRole('button', { name: 'Unpin', exact: true })).toBeVisible();
  await expect(pinThis).toBeHidden();
  await expect(unpinOther).toBeHidden();
  await next.click();
  await expect(headings).toHaveText(['Palette 2', 'Palette 3']);
  await page.getByRole('button', { name: 'Unpin Palette 2', exact: true }).click();
  await expect(page.locator('.pin')).toBeFocused();
  await expect(headings).toHaveText(['Palette 3']);
  await expect(list.locator('[data-pinned]')).toHaveCount(0);
});

test('只有一組時釘選後取消不會出錯', async ({ context, page }) => {
  const output = test.info().outputPath('review-single');
  const file = test.info().outputPath('單組審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '1', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  await expect(page.locator('.unpin-other')).toBeHidden();
  await page.getByRole('button', { name: 'Unpin', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pin for comparison', exact: true })).toBeVisible();
  await expect(page.locator('.unpin-other')).toBeHidden();
  expect(errors).toEqual([]);
});

test('配對審閱的取消按鈕使用 Theme pair 編號', async ({ context, page }) => {
  const output = test.info().outputPath('review-pair-pin');
  const file = test.info().outputPath('配對釘選.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--mode', 'both', '--seed', '20261205', '--count', '2', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unpin Theme pair 1', exact: true })).toBeVisible();
});

test('窄螢幕目前組在上，跨斷點順序跟著改變', async ({ context, page }) => {
  const output = test.info().outputPath('review-narrow');
  const file = test.info().outputPath('窄螢幕審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '3', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  const articles = page.locator('.review article:visible');
  await expect(articles).toHaveCount(2);
  await expect(articles.first().locator('h2')).toHaveText('Palette 2');
  const box = (await articles.first().locator('.sample').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeLessThan(844);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(articles.first().locator('h2')).toHaveText('Palette 1');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(articles.first().locator('h2')).toHaveText('Palette 2');
});

test('順序未變時跨斷點縮放不搬動節點，輸入框保有焦點', async ({ context, page }) => {
  const output = test.info().outputPath('review-focus');
  const file = test.info().outputPath('焦點審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '2', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(file).href);
  const filter = page.getByLabel('Filter tasks').first();
  await filter.focus();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(filter).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(filter).toBeFocused();
});

test('對話框開啟時跨斷點不重排，關閉後下次切換才重排', async ({ context, page }) => {
  const output = test.info().outputPath('review-dialog');
  const file = test.info().outputPath('對話框審閱.html');
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  execFileSync(process.execPath, [cli, 'generate', '--seed', '20261205', '--count', '3', '--out', output]);
  execFileSync(process.execPath, [cli, 'preview', output, '--layout', 'review', '--out', file]);
  await context.setOffline(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('button', { name: 'Pin for comparison', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.locator('.review article:visible').last().getByRole('button', { name: 'Review', exact: true }).click();
  const dialog = page.locator('.review dialog[open]');
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((element) => element.matches(':modal'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(page.locator('.review article:visible').first().locator('h2')).toHaveText('Palette 2');
});

test('內嵌比較最多兩欄', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.setContent(renderPreview(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 4 }).palettes, true));
  const samples = page.locator('.sample');
  await expect(samples).toHaveCount(4);
  const [first, second, third] = await Promise.all([0, 1, 2].map((index) => samples.nth(index).boundingBox()));
  expect(second!.y).toBe(first!.y);
  expect(third!.y).toBeGreaterThan(first!.y);
});

// 獨立成案：同一頁第二次 setContent 會讓內嵌腳本的頂層宣告衝突而不執行。
test('內嵌配對比較每列一組，只看單側時每列兩組', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 3 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  await page.setContent(renderPreview(result.pairs, true));
  const pairs = page.locator('.pair-views');
  await expect(pairs).toHaveCount(3);
  const [upper, lower] = await Promise.all([0, 1].map((index) => pairs.nth(index).boundingBox()));
  expect(lower!.y).toBeGreaterThan(upper!.y);
  const sides = pairs.first().locator('.sample');
  const [dark, light] = await Promise.all([0, 1].map((index) => sides.nth(index).boundingBox()));
  expect(light!.y).toBe(dark!.y);

  // 只看單側時每組剩一個面板，上限仍以面板計，所以一列兩組。
  await page.getByLabel('Preview mode').selectOption('light');
  const [one, two, three] = await Promise.all([0, 1, 2].map((index) => pairs.nth(index).boundingBox()));
  expect(two!.y).toBe(one!.y);
  expect(three!.y).toBeGreaterThan(one!.y);
});

const cliEntry = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
// 轉成 rgb(r, g, b)，與 getComputedStyle 的格式比對。
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16)).join(', ')})`;

// 每個可見範本：外框寬度與所在欄的可用寬度、縮放比例、範本看到的視窗寬度、iframe 自身高度、內容高度與側欄方向。
const measureTemplates = (page: Page) => page.locator('article:visible .template-frame').evaluateAll((boxes) => boxes.map((box) => {
  const frame = box.querySelector('iframe')!;
  const doc = frame.contentDocument!;
  const side = doc.querySelector('nav');
  return {
    available: box.parentElement!.clientWidth, width: box.getBoundingClientRect().width, height: box.getBoundingClientRect().height,
    scale: frame.getBoundingClientRect().width / frame.offsetWidth, innerWidth: frame.contentWindow!.innerWidth,
    frameHeight: frame.offsetHeight, content: doc.documentElement.scrollHeight, side: side ? getComputedStyle(side).flexDirection : undefined,
  };
}));

test('自訂範本在審閱頁以各組變數呈現，離線、無外部請求，並以設計寬度渲染後縮放到可用寬度', async ({ context, page }) => {
  const output = test.info().outputPath('custom');
  const run = (...args: string[]) => execFileSync(process.execPath, [cliEntry, ...args]);
  run('generate', '--mode', 'dark', '--seed', '20261205', '--count', '3', '--integration', fixture('project-integration-admin.json'), '--out', output);
  run('export', output, '--format', 'css', '--map', fixture('css-mapping-admin.json'), '--integration', fixture('project-integration-admin.json'), '--out', join(output, 'css'));
  run('preview', output, '--layout', 'review', '--template', fixture('review-template-equipment.html'), '--map', fixture('css-mapping-admin.json'),
    '--integration', fixture('project-integration-admin.json'), '--out', join(output, 'review.html'));
  const paper = async (name: string) => (await readFile(join(output, 'css', name), 'utf8')).match(/--paper:\s*(#[0-9a-f]{6})/)![1];
  await context.setOffline(true);
  const external: string[] = [];
  // CSP 擋下的請求仍會觸發 request 事件，只計實際完成的外部請求。
  page.on('requestfinished', (request) => {
    if (request.url().startsWith('http')) external.push(request.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(join(output, 'review.html')).href);
  await expect(page.locator('article:visible iframe')).toHaveCount(1);
  const inner = page.frameLocator('article:visible iframe');
  await expect(inner.locator('.tape').first()).toHaveCSS('background-color', rgb('#f6e27a'));
  await expect(inner.locator('body')).toHaveCSS('background-color', rgb(await paper('001.css')));
  // 範本看到設計寬度而呈現桌面版（側欄直排）；外框填滿可用寬度，高度為內容高度乘上縮放比例。
  await expect.poll(async () => {
    const [{ available, width, height, scale, innerWidth, frameHeight, content, side }] = await measureTemplates(page);
    return innerWidth === 1280 && side === 'column' && Math.abs(width - available) <= 2 && scale < 1 && Math.abs(frameHeight - content) <= 2
      && Math.abs(scale - available / 1280) <= 0.01 && Math.abs(height - content * scale) <= 2;
  }).toBe(true);
  // 不分欄：資訊欄在範本下方。
  const panel = page.locator('article:visible .review-panel');
  const [template, info] = await Promise.all([panel.locator('.template-frame').boundingBox(), panel.locator('> div').nth(1).boundingBox()]);
  expect(info!.y).toBeGreaterThanOrEqual(template!.y + template!.height);
  // 釘選並排後兩側都縮到一半以下，範本仍是桌面版。
  await page.getByRole('button', { name: 'Pin for comparison' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(inner.first().locator('body')).toHaveCSS('background-color', rgb(await paper('001.css')));
  await expect.poll(async () => {
    const both = await measureTemplates(page);
    return both.length === 2 && both.every(({ scale, innerWidth, side, height, frameHeight, content }) =>
      scale < 0.5 && innerWidth === 1280 && side === 'column' && Math.abs(frameHeight - content) <= 2 && Math.abs(height - content * scale) <= 2);
  }).toBe(true);
  expect(external).toEqual([]);
});

test('--template-width 390 時範本視窗寬度為 390，可用寬度足夠就不縮放', async ({ page }) => {
  const output = test.info().outputPath('narrow');
  const run = (...args: string[]) => execFileSync(process.execPath, [cliEntry, ...args]);
  run('generate', '--mode', 'dark', '--seed', '20261205', '--count', '2', '--out', output);
  run('preview', output, '--layout', 'review', '--template', fixture('review-template-equipment.html'), '--template-width', '390', '--out', join(output, 'review.html'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(join(output, 'review.html')).href);
  await expect.poll(async () => {
    const [{ scale, innerWidth, height, frameHeight, content }] = await measureTemplates(page);
    return innerWidth === 390 && scale === 1 && Math.abs(frameHeight - content) <= 2 && Math.abs(height - content) <= 2;
  }).toBe(true);
});

test('390 寬視窗開啟通用範例審閱頁，範本內容不被截掉，只有表格容器可水平捲動', async ({ page }) => {
  const output = test.info().outputPath('example');
  const run = (...args: string[]) => execFileSync(process.execPath, [cliEntry, ...args]);
  run('generate', '--mode', 'dark', '--seed', '20261205', '--count', '2', '--out', output);
  run('preview', output, '--layout', 'review', '--template', fileURLToPath(new URL('../../skills/color-exploration/assets/template-example.html', import.meta.url)),
    '--template-width', '390', '--out', join(output, 'review.html'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(pathToFileURL(join(output, 'review.html')).href);
  const frame = page.locator('article:visible .template-frame iframe');
  await expect.poll(async () => (await measureTemplates(page))[0]?.innerWidth).toBe(390);
  const overflow = await frame.evaluate((element: HTMLIFrameElement) => {
    const doc = element.contentDocument!;
    return {
      page: doc.documentElement.scrollWidth - doc.documentElement.clientWidth,
      scrolling: [...doc.body.querySelectorAll('*')].filter((node) => node.scrollWidth > node.clientWidth && getComputedStyle(node).display !== 'inline')
        .map((node) => ({ tag: node.tagName, overflowX: getComputedStyle(node).overflowX })),
    };
  });
  expect(overflow.page).toBe(0);
  expect(overflow.scrolling).toEqual([{ tag: 'DIV', overflowX: 'auto' }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('範本內含 .sample、.review class 時不影響審閱頁版面', async ({ page }) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 3 });
  const measure = async () => page.locator('.candidate-list').first().evaluate((element) => element.getBoundingClientRect().width);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setContent(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<p>x</p>' }));
  const before = await measure();
  await page.setContent(renderPreview(palettes, false, undefined, {
    layout: 'review', customTemplate: '<div class="sample review" style="width:3000px;padding:40px">x</div><style>.review{display:none}.sample{position:fixed}</style>',
  }));
  expect(await measure()).toBe(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
});

test('繞過檢查的外部圖片被 CSP 擋下，頁面沒有外部請求完成', async ({ context, page }) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
  const external: string[] = [];
  page.on('requestfinished', (request) => {
    if (request.url().startsWith('http')) external.push(request.url());
  });
  await context.route('http://**/*', (route) => route.fulfill({ body: 'x' }));
  await page.setContent(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<img src="http://example.test/a.png" alt="">' }));
  await expect(page.locator('article:visible iframe')).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  expect(external).toEqual([]);
});

// CSP 不管導覽：範本內的外部連結（含以字元參照繞過文字檢查者）點擊後不得讓 iframe 前往該網址。
test('自訂範本內的外部連結不會導覽，# 錨點仍可用', async ({ context, page }) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
  const template = '<a id="ext" href="&#104;ttps://e.test/x">x</a><a id="local" href="#s">s</a><div style="height:3000px"></div><p id="s">s</p>';
  const finished: string[] = [];
  await context.route(/^https?:\/\//, (route) => route.fulfill({ contentType: 'text/html', body: '<p id="foreign">foreign</p>' }));
  page.on('requestfinished', (request) => finished.push(request.url()));
  await page.setContent(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: template }));
  // 預設視窗比設計寬度窄，連結與錨點都在縮放狀態下操作。
  await expect.poll(async () => (await measureTemplates(page))[0]?.scale).toBeLessThan(1);
  const frame = page.frameLocator('.template-frame iframe').first();
  await frame.locator('#ext').click();
  await page.waitForTimeout(500);
  expect(finished.filter((url) => url.includes('e.test'))).toEqual([]);
  await expect(frame.locator('#ext')).toHaveCount(1);
  await frame.locator('#local').click();
  // 範本內容高度等於 iframe 高度，錨點捲動由審閱頁承接。
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  // 外框不得自行捲動，否則範本上方被裁掉且無法捲回。
  expect(await page.locator('.template-frame').first().evaluate((box) => box.scrollTop)).toBe(0);
  await expect(frame.locator('#ext')).toHaveCount(1);
  await expect(frame.locator('#foreign')).toHaveCount(0);
});

// 影像地圖的 <area>、SVG 的 xlink:href 與 name 錨點都是導覽入口，同樣不得離開範本。
test('自訂範本內的影像地圖與 SVG 連結不會導覽，name 錨點仍可用', async ({ context, page }) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
  const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const template = `<img id="img" usemap="#m" src="${gif}" width="50" height="50"><map name="m"><area shape="rect" coords="0,0,50,50" href="&#104;ttps://e.test/a"></map>`
    + '<svg id="svg" width="60" height="30"><a xlink:href="https://e.test/s"><rect id="rect" width="60" height="30"/></a></svg>'
    + '<a id="byname" href="#n%">n</a><a id="named" name="n%">n</a><a id="bad" href="#%E0%A4%A">b</a>';
  const finished: string[] = [];
  await context.route(/^https?:\/\//, (route) => route.fulfill({ contentType: 'text/html', body: '<p id="foreign">foreign</p>' }));
  page.on('requestfinished', (request) => finished.push(request.url()));
  await page.setContent(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: template }));
  await expect.poll(async () => (await measureTemplates(page))[0]?.scale).toBeLessThan(1);
  const frame = page.frameLocator('.template-frame iframe').first();
  await frame.locator('#img').click({ position: { x: 10, y: 10 } });
  await frame.locator('#rect').click();
  await frame.locator('#byname').click();
  await frame.locator('#bad').click();
  await page.waitForTimeout(500);
  expect(finished.filter((url) => url.includes('e.test'))).toEqual([]);
  await expect(frame.locator('#img')).toHaveCount(1);
  await expect(frame.locator('#foreign')).toHaveCount(0);
});

test('縮放的範本可在同頁以原尺寸檢視，關閉後焦點回到觸發按鈕', async ({ context, page }) => {
  const output = test.info().outputPath('full-size');
  const run = (...args: string[]) => execFileSync(process.execPath, [cliEntry, ...args]);
  run('generate', '--mode', 'dark', '--seed', '20261205', '--count', '3', '--out', output);
  run('preview', output, '--layout', 'review', '--template', fixture('review-template-equipment.html'), '--out', join(output, 'review.html'));
  await context.setOffline(true);
  const external: string[] = [];
  page.on('requestfinished', (request) => {
    if (request.url().startsWith('http')) external.push(request.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(pathToFileURL(join(output, 'review.html')).href);
  const trigger = page.getByRole('button', { name: 'Open at full size' });
  const dialog = page.getByRole('dialog', { name: 'Palette 1 full size' });
  await trigger.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((element) => element.matches(':modal'))).toBe(true);
  // 原寬、不縮放、高度等於內容高度，由對話框內的容器捲動；srcdoc 與沙箱和縮放版相同。
  const scaled = page.locator('article:visible .template-frame > iframe');
  await expect.poll(() => dialog.locator('iframe').evaluate((frame: HTMLIFrameElement) => ({
    innerWidth: frame.contentWindow!.innerWidth, width: frame.getBoundingClientRect().width,
    fits: Math.abs(frame.offsetHeight - frame.contentDocument!.documentElement.scrollHeight) <= 2,
  }))).toEqual({ innerWidth: 1280, width: 1280, fits: true });
  await expect(dialog.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin');
  expect(await dialog.locator('iframe').getAttribute('srcdoc')).toBe(await scaled.getAttribute('srcdoc'));
  const scroller = dialog.getByRole('region', { name: 'Full size template' });
  expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight && getComputedStyle(element).overflow === 'auto')).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  // 焦點在範本內時 Escape 也要能關閉。
  await trigger.click();
  await dialog.frameLocator('iframe').locator('input').first().click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  // 開啟中跨斷點不重排，對話框仍是 modal。
  await page.getByRole('button', { name: 'Pin for comparison' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  // 新顯示那組的按鈕要等量完比例才出現，兩顆都在才點得到目前組的。
  await expect(trigger).toHaveCount(2);
  // 並排時按鈕文字相同，靠面板標題的描述區分。
  await expect(trigger.first()).toHaveAccessibleDescription('Palette 1');
  await expect(trigger.last()).toHaveAccessibleDescription('Palette 2');
  await trigger.last().click();
  const second = page.getByRole('dialog', { name: 'Palette 2 full size' });
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(second).toBeVisible();
  expect(await second.evaluate((element) => element.matches(':modal'))).toBe(true);
  expect(external).toEqual([]);
});

test('可用寬度足夠時不顯示原尺寸按鈕，視窗變窄開始縮放才顯示', async ({ page }) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setContent(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<p>x</p>', templateWidth: 600 }));
  await expect.poll(async () => (await measureTemplates(page))[0]?.scale).toBe(1);
  const trigger = page.getByRole('button', { name: 'Open at full size' });
  await expect(trigger).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(trigger).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(trigger).toBeHidden();
});

test('原尺寸對話框內的外部連結不會導覽，# 錨點捲動對話框內容', async ({ context, page }) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
  const template = '<a id="ext" href="&#104;ttps://e.test/x">x</a><a id="local" href="#s">s</a><div style="height:3000px"></div><p id="s">s</p>';
  const finished: string[] = [];
  await context.route(/^https?:\/\//, (route) => route.fulfill({ contentType: 'text/html', body: '<p id="foreign">foreign</p>' }));
  page.on('requestfinished', (request) => finished.push(request.url()));
  await page.setContent(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: template }));
  await page.getByRole('button', { name: 'Open at full size' }).click();
  const dialog = page.getByRole('dialog');
  const frame = dialog.frameLocator('iframe');
  await frame.locator('#ext').click();
  await page.waitForTimeout(500);
  expect(finished.filter((url) => url.includes('e.test'))).toEqual([]);
  await expect(frame.locator('#ext')).toHaveCount(1);
  await frame.locator('#local').click();
  await expect.poll(() => dialog.getByRole('region', { name: 'Full size template' }).evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
  await expect(frame.locator('#foreign')).toHaveCount(0);
});

test('對話框開著時觸發按鈕被隱藏，關閉後焦點移到釘選按鈕', async ({ page }) => {
  const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<p>x</p>', templateWidth: 600 }));
  const trigger = page.getByRole('button', { name: 'Open at full size' });
  await trigger.click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('.open-full').first()).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('.pin')).toBeFocused();
});
