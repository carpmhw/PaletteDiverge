import { openMore } from './explorer-tools.ts';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('比較項共享模板、雙主題互動狀態與離線分享設定', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/');
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByLabel('Results').fill('2');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('checkbox', { name: 'Compare candidate 1' }).check();
  await page.getByRole('checkbox', { name: 'Compare candidate 2' }).check();
  await page.getByRole('button', { name: 'Compare selected (2)', exact: true }).click();
  await page.getByLabel('Preview template').selectOption('admin');
  const preview = page.frameLocator('iframe[title="Fixed comparison preview"]');
  await expect(preview.getByRole('heading', { name: 'Inventory register' })).toHaveCount(4);
  const dark = preview.locator('[data-preview-mode="dark"]').first();
  const light = preview.locator('[data-preview-mode="light"]').first();
  await dark.getByLabel('Filter items').fill('Item 104');
  await expect(light.getByLabel('Filter items')).toHaveValue('Item 104');
  await expect(preview.locator('[data-preview-mode="light"]').last().getByLabel('Filter items')).toHaveValue('Item 104');
  await preview.getByLabel('Preview mode').selectOption('light');
  await expect(dark).toBeHidden();
  await expect(light.getByLabel('Filter items')).toHaveValue('Item 104');
  const groups = preview.locator('.pair-views');
  const [left, right] = await Promise.all([groups.first().boundingBox(), groups.last().boundingBox()]);
  expect(right?.y).toBe(left?.y);
  await page.getByLabel('Preview template').selectOption('content');
  await page.getByLabel('Color vision').selectOption('protan');
  await expect(preview.getByRole('heading', { name: 'Stories from the coast' })).toHaveCount(2);
  await expect(light.getByText(/protan simulation/)).toBeVisible();
  await expect(dark).toBeHidden();
  await expect(light.getByLabel('Filter stories')).toHaveValue('Item 104');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download preview HTML' }).click();
  const file = await (await download).path();
  const html = await readFile(file, 'utf8');
  expect(html).toContain('data-template="content"');
  expect(html.match(/<article data-preview-mode=/g)).toHaveLength(4);
  expect(html).toContain('protan simulation');
  expect(html).toContain('Contrast report');
});

test('灰階與加強文字檢視：列出相近狀態色與未達 7:1 的文字，必檢結果、來源色與下載檔一致', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Results').fill('2');
  await page.getByRole('button', { name: 'Generate' }).click();
  const preview = page.frameLocator('iframe');
  await expect(preview.getByRole('heading', { name: 'Sprint overview' })).toBeVisible();
  await expect(preview.getByText(/Enhanced text contrast/)).toHaveCount(0);
  await page.getByLabel('Enhanced text contrast').check();
  const summary = preview.getByText(/^Enhanced text contrast: \d+ of \d+ text pairs meet 7:1$/);
  await summary.click();
  const table = preview.getByRole('region', { name: 'Enhanced text contrast' });
  await expect(table.getByRole('row').filter({ hasText: 'text / background' })).toContainText('Pass');
  const original = await table.innerText();
  const order = await page.getByRole('button', { name: /^Preview palette \d+$/ }).allInnerTexts();
  for (const mode of ['protan', 'deutan', 'tritan', 'grayscale']) {
    await page.getByLabel('Color vision').selectOption(mode);
    await expect(preview.getByText(new RegExp(`^${mode} (view|simulation)\\.`))).toBeVisible();
    await summary.click();
    expect(await table.innerText()).toBe(original);
  }
  expect(await page.getByRole('button', { name: /^Preview palette \d+$/ }).allInnerTexts()).toEqual(order);
  await expect(preview.getByText(/Similar status colors: .+\(0\.0\d\d\).*Add text or an icon/)).toBeVisible();
  // 進入局部調整與推薦工作區後，預覽沿用相同檢視。
  for (const name of ['Refine colors', /^Recommend matching/]) {
    await openMore(page);
    await page.getByRole('button', { name }).click();
    await expect(preview.getByText(/^Enhanced text contrast:/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Back to batch' }).click();
  }
  // 灰階只改變顯示；三個通道相同，檢查頁的來源色不變。
  const background = await preview.locator('.sample').evaluate((element) => getComputedStyle(element).getPropertyValue('--accent').trim());
  expect(background).toMatch(/^#([\da-f]{2})\1\1$/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download preview HTML' }).click();
  const html = await readFile(await (await download).path(), 'utf8');
  expect(html).toContain('grayscale view');
  expect(html).toContain('Enhanced text contrast');
  expect(html).not.toMatch(/(?:src|href)="https?:/);
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByLabel('Enhanced text contrast')).not.toBeChecked();
});
