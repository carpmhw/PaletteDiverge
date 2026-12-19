import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));

// 檢查頁的生成參數即 Worker 實際收到的請求；取出後交給 CLI 重跑以核對同一規則。
async function generationRequest(page: Page) {
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByText('Generation parameters').click();
  const request = JSON.parse(await page.locator('.parameters pre').innerText());
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  return request;
}

test('以鍵盤套用相似風格並替換主色，偏差與 CLI 一致，編輯後更新、重設後不再套用', async ({ page }) => {
  await page.goto('/');
  const entry = page.getByRole('button', { name: 'Browse style references' });
  await entry.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Style references' });
  await dialog.getByLabel('Purpose or name').fill('deep-teal-data');
  await expect(dialog.getByText('1 style', { exact: true })).toBeVisible();

  const similar = dialog.getByRole('radio', { name: 'Similar style' });
  await similar.focus();
  await page.keyboard.press('Space');
  await expect(similar).toBeChecked();
  await expect(dialog.getByText(/^Style targets: Background hue 230°, Background chroma 0\.044, Surface lightness step \+0\.067, Accent chroma 0\.237$/)).toBeVisible();
  await expect(dialog.getByRole('row', { name: /background.*Style target/ })).toBeVisible();
  const primary = dialog.getByLabel('New primary HEX (optional)');
  await primary.fill('blue');
  await expect(dialog.getByText('Enter the new primary as #RRGGBB, or leave it empty.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Apply style' })).toBeDisabled();
  await primary.fill('#5A8FD8');
  await expect(dialog.getByRole('row', { name: /accent.*Locked as the new primary/ })).toBeVisible();
  await expect(dialog.getByText(/Locked colors: accent #5a8fd8/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply style' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(entry).toBeFocused();
  await expect(page.getByText('Style: 深青資料庫 · Similar style')).toBeVisible();
  await page.getByText('Advanced generation').click();
  await expect(page.getByLabel('Accent HEX')).toHaveValue('#5a8fd8');

  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();
  const deviations = await page.locator('.specimen-result').allInnerTexts();
  expect(deviations).toHaveLength(2);
  expect(deviations.every((line) => /Style deviation \d\.\d{3}/.test(line))).toBe(true);

  // 以 Worker 收到的同一請求跑 CLI，候選順序與偏差逐一相同。
  const request = await generationRequest(page);
  expect(request).toMatchObject({ mode: 'dark', seed: '20261211', count: 2, locks: { accent: '#5a8fd8' } });
  expect(request.styleProfile.modes.dark).toMatchObject({ backgroundHue: 230.173, surfaceLightness: 0.0672 });
  const profile = test.info().outputPath('style.json');
  const locks = test.info().outputPath('locks.json');
  await writeFile(profile, JSON.stringify(request.styleProfile));
  await writeFile(locks, JSON.stringify(request.locks));
  const generated = spawnSync(process.execPath, [cli, 'generate', '--mode', 'dark', '--seed', request.seed, '--count', '2',
    '--locks', locks, '--style-profile', profile, '--out', test.info().outputPath('cli'), '--json'], { encoding: 'utf8' });
  expect(generated.status, generated.stderr).toBe(0);
  const report = JSON.parse(generated.stdout).style.palettes as { deviation: number }[];
  expect(deviations.map((line) => line.match(/Style deviation (\d\.\d{3})/)![1])).toEqual(report.map(({ deviation }) => deviation.toFixed(3)));

  await page.getByRole('button', { name: 'Preview palette 1', exact: true }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  // 偏差表屬於檢查區塊：位在「Inspect」標題之後，與生成參數同在一區。
  const table = page.getByRole('region', { name: 'Inspect' }).locator('table.style-deviation');
  await expect(table.locator('caption')).toHaveText(`Style deviation: ${report[0].deviation.toFixed(3)} · 4 targets compared`);
  await expect(table.getByRole('row', { name: /Surface lightness step \+0\.067/ })).toBeVisible();
  // 把背景改成與目標差很遠的色值：偏差依新色值重算，不沿用生成時的分數。
  await page.getByLabel('Semantic role').selectOption('background');
  await page.getByLabel('Token HEX').fill('#3a1520');
  await page.getByRole('button', { name: 'Apply HEX' }).click();
  await expect(table.locator('caption')).not.toHaveText(`Style deviation: ${report[0].deviation.toFixed(3)} · 4 targets compared`);
  await expect(table.getByRole('row', { name: /Background hue 230°/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('style-deviation.png'), fullPage: true });

  await page.getByRole('button', { name: 'Reset style' }).click();
  await expect(entry).toBeFocused();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText(/of \d+ palettes found\./)).toBeVisible();
  await expect(page.locator('.specimen-result', { hasText: 'Style deviation' })).toHaveCount(0);
  expect(await generationRequest(page)).not.toHaveProperty('styleProfile');
});

test('改用其他套用方式或切換模式時，請求不帶風格目標', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Browse style references' }).click();
  const dialog = page.getByRole('dialog', { name: 'Style references' });
  await dialog.getByLabel('Purpose or name').fill('emerald-platform');
  await dialog.getByRole('radio', { name: 'Similar style' }).check();
  await expect(dialog.getByText('Style targets apply to one theme mode. Confirm the mode switch to apply them.')).toBeVisible();
  await dialog.getByLabel('Switch the theme mode to Light').check();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('dark');
  await expect(page.getByText(/Similar style · Style targets are off in this theme mode/)).toBeVisible();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText(/of \d+ palettes found\./)).toBeVisible();
  expect(await generationRequest(page)).not.toHaveProperty('styleProfile');
  await expect(page.locator('.specimen-result', { hasText: 'Style deviation' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Browse style references' }).click();
  await dialog.getByRole('radio', { name: 'Extend freely' }).check();
  await dialog.getByLabel(/Switch the theme mode/).check();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText(/of \d+ palettes found\./)).toBeVisible();
  expect(await generationRequest(page)).not.toHaveProperty('styleProfile');

  await page.getByLabel('Language').selectOption('zh-TW');
  await page.getByRole('button', { name: '瀏覽風格參考' }).click();
  const zh = page.getByRole('dialog', { name: '風格參考' });
  await zh.getByRole('radio', { name: '相似風格' }).check();
  await expect(zh.getByLabel('新主色 HEX（選填）')).toBeVisible();
  await expect(zh.getByText(/^風格目標：背景彩度 0\.000, 表面明度差 -0\.015, 邊框對比 1\.28:1, 文字對比 17\.93:1, 主色彩度 0\.154$/)).toBeVisible();
});
