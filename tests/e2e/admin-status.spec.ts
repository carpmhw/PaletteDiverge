import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const profile = fileURLToPath(new URL('../fixtures/project-integration-admin.json', import.meta.url));
const mapping = fileURLToPath(new URL('../fixtures/css-mapping-admin.json', import.meta.url));

// 以固定的預設種子生成，讓各案例從相同的色票出發。
async function generate(page: Page, results: string) {
  await page.getByLabel('Results').fill(results);
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  // 清單筆數可能與上一輪相同，以按鈕恢復可用判斷這一輪已完成。
  await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeEnabled();
  await expect(page.locator('.specimen')).toHaveCount(Number(results));
}

// 透過檢查頁把目前色票的背景改成純黑，製造可重現的推導失敗。
async function blackenBackground(page: Page) {
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Inspect' });
  await inspector.getByLabel('Semantic role').selectOption('background');
  await inspector.getByLabel('Token HEX').fill('#000000');
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
}

test('後台版型顯示角色來源與推導失敗，其他版型不顯示', async ({ page }) => {
  await page.goto('/');
  await generate(page, '1');
  const line = page.locator('.admin-status');
  // 播報區要先於文字存在，第一次出現的狀態才會被螢幕報讀播報。
  const region = page.locator('.workspace-panel > [role="status"]');
  await expect(region).toHaveCount(1);
  await expect(region).toBeEmpty();
  await expect(line).toHaveCount(0);
  await page.getByLabel('Preview template').selectOption('admin');
  await expect(line).toHaveText('Admin roles: derived on demand');
  await expect(line).toHaveAttribute('role', 'status');
  await expect(line).not.toHaveClass(/\berror\b/);

  await blackenBackground(page);
  // 檢查頁期間播報區保持常駐但清空，回到預覽才寫入失敗文案。
  await expect(region).toHaveText('');
  // 播報區要留在無障礙樹內：仍在 DOM，且祖先沒有 [hidden]（否則切回預覽時容器重現與寫入同時發生，不會播報）。
  await expect(region).toBeAttached();
  await expect(region.locator('xpath=ancestor-or-self::*[@hidden]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(line).toContainText('with failing checks: admin.navBackground');
  await expect(line).toHaveClass(/\berror\b/);
  await expect(page.frameLocator('iframe').locator('[data-admin-roles]')).toBeVisible();

  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(line).toHaveText('後台角色：即時推導 · 1 組有檢查未通過：admin.navBackground');

  await page.getByLabel('介面語言').selectOption('en');
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(profile);
  await generate(page, '1');
  await expect(line).toHaveText('Admin roles: project profile');
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(line).toHaveText('後台角色：專案設定');

  await page.getByLabel('預覽模板').selectOption('dashboard');
  await expect(line).toHaveCount(0);
});

test('比較時以候選計組，混合來源列出專案組數', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Theme mode').selectOption('light');
  await generate(page, '1');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('region', { name: 'Inspect' }).getByRole('button', { name: 'Download JSON' }).click();
  const light = await (await download).path();

  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(profile);
  await page.getByLabel('Theme mode').selectOption('dark');
  await generate(page, '1');
  await page.getByLabel('Import palette JSON').setInputFiles(light);
  await page.getByLabel('Preview template').selectOption('admin');
  await page.getByLabel('Compare candidate 1').check();
  await page.getByLabel('Compare candidate 2').check();
  await page.getByRole('button', { name: /^Compare selected/ }).click();
  await expect(page.locator('.admin-status')).toHaveText('Admin roles: project profile for 1 of 2, derived for the rest');
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.locator('.admin-status')).toHaveText('後台角色：專案設定 1 組，其餘即時推導');
});

test('主題配對的後台角色狀態一個配對算一組', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(profile);
  await generate(page, '2');
  await page.getByLabel('Preview template').selectOption('admin');
  await page.getByLabel('Compare candidate 1').check();
  await page.getByLabel('Compare candidate 2').check();
  await page.getByRole('button', { name: /^Compare selected/ }).click();
  // 每個配對只有深色面來自專案設定；若逐面計數會變成「4 面中 2 面為專案設定」。
  await expect(page.locator('.admin-status')).toHaveText('Admin roles: derived on demand');

  // 深色面沿用專案角色，推導失敗只能從淺色面製造。
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByRole('combobox', { name: /Inspect theme/ }).selectOption('light');
  await blackenBackground(page);
  await page.getByRole('button', { name: /^Compare selected/ }).click();
  await expect(page.locator('.admin-status')).toContainText('· 1 with failing checks: admin.');
});

test('CSS 映射審閱顯示後台角色來源', async ({ page }) => {
  await page.goto('/');
  await generate(page, '1');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByText('Review CSS mapping', { exact: true }).click();
  await page.getByLabel('CSS mapping JSON').setInputFiles(mapping);
  await expect(page.getByText('Admin role source: derived on demand')).toBeVisible();
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.getByText('後台角色來源：即時推導')).toBeVisible();

  await page.getByLabel('介面語言').selectOption('en');
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(profile);
  await generate(page, '1');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText('Admin role source: project profile')).toBeVisible();
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.getByText('後台角色來源：專案設定')).toBeVisible();
});
