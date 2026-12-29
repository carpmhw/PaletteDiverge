import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { canonicalJson } from '../../packages/color-engine/src/index.ts';

const references = fileURLToPath(new URL('../../examples/references/', import.meta.url));
const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
const json = async (path: string) => JSON.parse(await readFile(`${references}${path}`, 'utf8'));

// 記錄所有非同源請求並直接中止，模擬隔離外網；風格庫必須只靠同源資源運作。
async function isolate(page: Page) {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const external: string[] = [];
  await page.route('**/*', (route) => {
    if (route.request().url().startsWith(`${origin}/`)) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  return external;
}

// 開啟風格對話框並選取指定風格；以 ID 搜尋，避免依賴清單順序。
async function openStyle(page: Page, id: string) {
  await page.getByRole('button', { name: 'Browse style references' }).click();
  const dialog = page.getByRole('dialog', { name: 'Style references' });
  await dialog.getByLabel('Purpose or name').fill(id);
  await expect(dialog.getByText('1 style', { exact: true })).toBeVisible();
  return dialog;
}

// 先核對檢查頁顯示的 Worker 請求與配方檔一致，再下載第一組色票，與 CLI 用同一份配方檔生成的第一組逐欄比對。
async function expectCliMatch(page: Page, args: string[], name: string, request: Record<string, unknown>) {
  await page.getByRole('button', { name: 'Preview palette 1', exact: true }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByText('Generation parameters').click();
  const sent = JSON.parse(await page.locator('.parameters pre').innerText());
  expect(sent).toMatchObject(request);
  // 未指定鎖色的配方（自由延伸）不得殘留先前風格的鎖色。
  if (!('locks' in request)) expect(sent.locks).toBeUndefined();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const browser = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  const generated = spawnSync(process.execPath, [cli, 'generate', ...args, '--out', test.info().outputPath(name), '--json'], { encoding: 'utf8' });
  expect(generated.status, generated.stderr).toBe(0);
  expect(canonicalJson(browser)).toBe(canonicalJson(JSON.parse(generated.stdout).palettes[0]));
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
}

test('窄畫面以鍵盤篩選、切換語言後取消，既有輸入與結果不變且沒有外站請求', async ({ page }) => {
  const external = await isolate(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByLabel('Results', { exact: true }).fill('2');
  await page.getByText('Advanced generation').click();
  await page.getByLabel('Accent HEX').fill('#a7b8fa');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();

  const entry = page.getByRole('button', { name: 'Browse style references' });
  await entry.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Style references' });
  await expect(dialog.getByText('30 styles', { exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Mode', exact: true }).selectOption('dark');
  await expect(dialog.getByText('10 styles', { exact: true })).toBeVisible();
  await dialog.getByLabel('Purpose or name').fill('no-such-style');
  await expect(dialog.getByRole('status')).toHaveText('No styles match these filters. Clear the search or choose All modes.');
  await expect(dialog.getByRole('button', { name: 'Apply style' })).toBeDisabled();
  await dialog.getByLabel('Purpose or name').fill('emerald');
  await dialog.getByRole('combobox', { name: 'Mode', exact: true }).selectOption('all');
  await expect(dialog.getByRole('heading', { name: '翡翠平台' })).toBeVisible();
  await expect(dialog.getByText(/Source: VoltAgent\/awesome-design-md @ f263c87 · License: MIT/)).toBeVisible();
  await expect(dialog.getByRole('row', { name: /primary.*accent.*#3ecf8e.*Reference color/ })).toBeVisible();
  await expect(dialog.getByRole('row', { name: /canvas.*background.*#ffffff.*Locked/ })).toBeVisible();
  await dialog.getByText('License notice').click();
  await expect(dialog.getByText('Permission is hereby granted', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: test.info().outputPath('style-picker-mobile.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(entry).toBeFocused();

  await page.getByLabel('Language').selectOption('zh-TW');
  const zhEntry = page.getByRole('button', { name: '瀏覽風格參考' });
  await zhEntry.focus();
  await page.keyboard.press('Enter');
  const zhDialog = page.getByRole('dialog', { name: '風格參考' });
  await expect(zhDialog.getByText('1 種風格', { exact: true })).toBeVisible();
  await expect(zhDialog.getByRole('heading', { name: '套用後的變更' })).toBeVisible();
  await zhDialog.getByRole('button', { name: '取消' }).click();
  await expect(zhEntry).toBeFocused();
  await page.getByLabel('介面語言').selectOption('en');

  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261205');
  await expect(page.getByLabel('Results', { exact: true })).toHaveValue('2');
  await expect(page.getByLabel('Accent HEX')).toHaveValue('#a7b8fa');
  await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('dark');
  // 窄畫面在預覽檢視會隱藏色票清單，改以卡片數與結果訊息確認結果沒被清掉。
  await expect(page.locator('.specimen')).toHaveCount(2);
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();
  await expect(page.getByText('Style:')).toHaveCount(0);
  expect(external).toEqual([]);
});

test('風格庫無效、取消或未確認模式切換時都不改動目前設定', async ({ page }) => {
  await isolate(page);
  await page.route('**/style-library.json', (route) => route.fulfill({ json: { schemaVersion: 1, sources: [], styles: [{ id: 'broken' }] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Browse style references' }).click();
  const broken = page.getByRole('dialog', { name: 'Style references' });
  await expect(broken.getByRole('alert')).toHaveText('The style library is invalid, so nothing can be applied.');
  await expect(broken.getByRole('button', { name: 'Apply style' })).toHaveCount(0);
  await broken.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261205');

  await page.unroute('**/style-library.json');
  await page.reload();
  await page.getByText('Advanced generation').click();
  await page.getByLabel('Accent HEX').fill('#a7b8fa');
  const dialog = await openStyle(page, 'emerald-platform');
  await expect(dialog.getByText('Theme mode: Dark → Light')).toBeVisible();
  await expect(dialog.getByText('Seed: 20261205 → 20261211')).toBeVisible();
  await expect(dialog.getByText('Results: 12 → 3')).toBeVisible();
  await expect(dialog.getByText(/Replaces 1 current locks/)).toBeVisible();
  const apply = dialog.getByRole('button', { name: 'Apply style' });
  await expect(apply).toBeDisabled();
  await expect(dialog.getByText('Locked colors apply to one theme mode. Confirm the mode switch to apply them.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('dark');
  await expect(page.getByLabel('Accent HEX')).toHaveValue('#a7b8fa');
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261205');

  await page.getByRole('button', { name: 'Browse style references' }).click();
  await dialog.getByLabel('Switch the theme mode to Light').check();
  await apply.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('light');
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261211');
  await expect(page.getByLabel('Results', { exact: true })).toHaveValue('3');
  await expect(page.getByLabel('Accent HEX')).toHaveValue('');
  await expect(page.getByLabel('Background HEX')).toHaveValue('#ffffff');
  await expect(page.locator('.active-limits summary')).toContainText('Reference colors: 1');
  await page.locator('.active-limits summary').click();
  await expect(page.getByText(/Applied dataset: Source: VoltAgent\/awesome-design-md@f263c87 design-md\/supabase/)).toBeVisible();
  await expect(page.getByText('Style: 翡翠平台 · Keep source colors')).toBeVisible();
  await expect(page.getByRole('button', { name: /Preview palette/ })).toHaveCount(0);
});

test('保留原色的全鎖與參考色配方、自由延伸都與 CLI 結果一致，重設後回到套用前', async ({ page }) => {
  await isolate(page);
  await page.goto('/');
  await page.getByLabel('Seed', { exact: true }).fill('keep-me');

  let dialog = await openStyle(page, 'deep-teal-data');
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();
  await expectCliMatch(page, ['--mode', 'dark', '--seed', '20261211', '--count', '2',
    '--locks', `${references}deep-teal-data/locks.json`, '--anchors', `${references}deep-teal-data/anchors.json`], 'deep-teal-data', {
    mode: 'dark', seed: '20261211', count: 2, candidates: 512,
    locks: await json('deep-teal-data/locks.json'), anchors: (await json('deep-teal-data/anchors.json')).colors,
  });

  dialog = await openStyle(page, 'emerald-platform');
  await dialog.getByLabel('Switch the theme mode to Light').check();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('3 of 3 palettes found.')).toBeVisible();
  await expectCliMatch(page, ['--mode', 'light', '--seed', '20261211', '--count', '3',
    '--locks', `${references}emerald-platform/locks.json`, '--anchors', `${references}emerald-platform/anchors.json`], 'emerald-platform', {
    mode: 'light', seed: '20261211', count: 3, candidates: 512,
    locks: await json('emerald-platform/locks.json'), anchors: (await json('emerald-platform/anchors.json')).colors,
  });

  dialog = await openStyle(page, 'luxury-gold');
  await dialog.getByLabel('Extend freely').check();
  await expect(dialog.getByRole('row', { name: /Absolute Black.*Not locked/ })).toBeVisible();
  await dialog.getByLabel('Switch the theme mode to Dark').check();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await expect(page.getByLabel('Background HEX')).toHaveValue('');
  await expect(page.getByRole('list', { name: 'Other locked roles' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('3 of 3 palettes found.')).toBeVisible();
  const anchors = test.info().outputPath('luxury-primary.json');
  await writeFile(anchors, JSON.stringify(['#ffc000']));
  await expectCliMatch(page, ['--mode', 'dark', '--seed', '20261211', '--count', '3', '--anchors', anchors], 'luxury-extend', {
    mode: 'dark', seed: '20261211', count: 3, anchors: ['#ffc000'],
  });

  // 連續套用時，重設回到最後一次套用前的設定（上一個風格的值），並清除鎖色與參考色。
  await page.getByRole('button', { name: 'Reset style' }).click();
  await expect(page.getByRole('button', { name: 'Browse style references' })).toBeFocused();
  await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('light');
  await expect(page.getByLabel('Results', { exact: true })).toHaveValue('3');
  await expect(page.locator('.active-limits summary')).not.toContainText('Reference colors');
  await expect(page.getByText('Style:')).toHaveCount(0);
  await expect(page.getByText('Style settings cleared.')).toBeVisible();
});

test('套用後改色、匯入鎖色或資料集會標示自訂並更新出處；雙主題品牌配對可直接自由延伸', async ({ page }) => {
  await isolate(page);
  await page.goto('/');
  let dialog = await openStyle(page, 'deep-teal-data');
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  const status = page.getByText(/^Style: 深青資料庫/);
  await expect(status).toHaveText('Style: 深青資料庫 · Keep source colors');

  await page.getByText('Advanced generation').click();
  await page.getByLabel('Accent HEX').fill('#00ee66');
  await expect(status).toContainText('Customized');
  await page.getByLabel('Import lock JSON').setInputFiles({
    name: 'locks.json', mimeType: 'application/json', buffer: await readFile(`${references}deep-teal-data/locks.json`),
  });
  await expect(status).not.toContainText('Customized');

  await page.locator('summary', { hasText: 'Dataset tools' }).click();
  await page.getByLabel('Import color dataset').setInputFiles({
    name: 'dataset.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ colors: ['#123456'], source: 'Local swatches', license: 'CC0-1.0' })),
  });
  await page.getByRole('button', { name: 'Use dataset anchors' }).click();
  await page.locator('.active-limits summary').click();
  await expect(page.getByText('Applied dataset: Source: Local swatches · License: CC0-1.0')).toBeVisible();
  await expect(status).toContainText('Customized');

  // 改用圖片取色：參考色換成圖片的顏色，資料集出處隨之移除，風格仍標示已自訂。
  await page.getByRole('button', { name: 'Reset style' }).click();
  dialog = await openStyle(page, 'deep-teal-data');
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await expect(page.getByText(/Applied dataset: Source: VoltAgent/)).toBeVisible();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 4, 4);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('summary', { hasText: 'Image tools' }).click();
  await page.getByLabel('Inspiration image').setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(page.getByRole('list', { name: 'Extracted anchors' }).getByRole('listitem')).toHaveText(['#ff0000']);
  await page.getByRole('button', { name: 'Use anchors', exact: true }).click();
  await expect(page.getByText('Applied dataset:', { exact: false })).toHaveCount(0);
  await expect(status).toContainText('Customized');

  await page.getByRole('button', { name: 'Reset style' }).click();
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('both');
  dialog = await openStyle(page, 'midnight-violet');
  await dialog.getByLabel('Extend freely').check();
  await expect(dialog.getByText('Theme mode: Both (unchanged)')).toBeVisible();
  await expect(dialog.getByLabel(/Switch the theme mode/)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('both');
  await expect(page.locator('.active-limits summary')).toContainText('Reference colors: 1');
  await page.getByLabel('Pairing').selectOption('independent');
  await page.getByLabel('Pairing').selectOption('paired');

  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('dark');
  dialog = await openStyle(page, 'midnight-violet');
  await dialog.getByLabel('Keep source colors').check();
  await expect(dialog.getByLabel(/Switch the theme mode/)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: test.info().outputPath('style-picker-desktop.png'), fullPage: true });
});

test('重新取材的原十組：三種套用方式都與 CLI 一致，跨文件來源逐色標示', async ({ page }) => {
  const external = await isolate(page);
  await page.goto('/');
  const path = 'refreshed/dot-matrix';

  let dialog = await openStyle(page, 'dot-matrix');
  await expect(dialog.getByText(/Source: VoltAgent\/awesome-design-md @ f263c87 · License: MIT/)).toBeVisible();
  await expect(dialog.getByRole('row', { name: /primary.*accent.*#da291c.*Locked/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();
  await expectCliMatch(page, ['--mode', 'dark', '--seed', '20261211', '--count', '2',
    '--locks', `${references}${path}/locks.json`, '--anchors', `${references}${path}/anchors.json`], 'dot-matrix-keep', {
    mode: 'dark', seed: '20261211', count: 2, candidates: 512,
    locks: await json(`${path}/locks.json`), anchors: (await json(`${path}/anchors.json`)).colors,
  });

  dialog = await openStyle(page, 'dot-matrix');
  await dialog.getByLabel('Extend freely').check();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();
  const anchors = test.info().outputPath('dot-matrix-primary.json');
  await writeFile(anchors, JSON.stringify(['#da291c']));
  await expectCliMatch(page, ['--mode', 'dark', '--seed', '20261211', '--count', '2', '--anchors', anchors], 'dot-matrix-extend', {
    mode: 'dark', seed: '20261211', count: 2, anchors: ['#da291c'],
  });

  dialog = await openStyle(page, 'dot-matrix');
  await dialog.getByRole('radio', { name: 'Similar style' }).check();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByText('Generation parameters').click();
  const { styleProfile } = JSON.parse(await page.locator('.parameters pre').innerText());
  // 收合生成參數，讓 expectCliMatch 自行展開讀取同一份請求。
  await page.getByText('Generation parameters').click();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const profile = test.info().outputPath('dot-matrix-style.json');
  await writeFile(profile, JSON.stringify(styleProfile));
  await expectCliMatch(page, ['--mode', 'dark', '--seed', '20261211', '--count', '2', '--style-profile', profile], 'dot-matrix-similar', {
    mode: 'dark', seed: '20261211', count: 2, styleProfile,
  });

  // 工業硬體跨文件：主色列標出第二來源，原值為 zapier 的 #ff4f00，鎖定的是推導後的 #d74100。
  dialog = await openStyle(page, 'industrial-hardware');
  await expect(dialog.getByRole('row', { name: /primary（zapier）.*accent.*#ff4f00/ })).toBeVisible();
  await expect(dialog.getByText(/#d74100/).first()).toBeVisible();
  await page.keyboard.press('Escape');
  expect(external).toEqual([]);
});

test('已載入的專案設定不涵蓋目標模式時阻擋套用，合法單側與雙主題不受影響', async ({ page }) => {
  await isolate(page);
  await page.goto('/');
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(fileURLToPath(new URL('../fixtures/project-integration.json', import.meta.url)));
  await expect(page.getByText('Project settings loaded: dark.')).toBeVisible();

  let dialog = await openStyle(page, 'emerald-platform');
  const apply = dialog.getByRole('button', { name: 'Apply style' });
  const conflict = 'The loaded project settings have no rules for Light. Remove them or choose a style for a mode they cover.';
  await expect(dialog.getByText(conflict)).toBeVisible();
  // 衝突時不提供切換確認，勾選也不能取代現有設定。
  await expect(dialog.getByLabel(/Switch the theme mode/)).toHaveCount(0);
  await expect(apply).toBeDisabled();
  for (const approach of ['Extend freely', 'Similar style']) {
    await dialog.getByLabel(approach).check();
    await expect(dialog.getByText(conflict)).toBeVisible();
    await expect(apply).toBeDisabled();
  }
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.getByRole('dialog', { name: '風格參考' }).getByText('已載入的專案設定沒有淺色規則。請移除專案設定，或選擇其涵蓋模式的風格。')).toBeVisible();
  await page.getByLabel('介面語言').selectOption('en');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('dark');
  await expect(page.getByText('Project settings loaded: dark.')).toBeVisible();

  dialog = await openStyle(page, 'deep-teal-data');
  await dialog.getByLabel('Keep source colors').check();
  await expect(dialog.getByText('Project settings stay loaded and keep applying their rules.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Style: 深青資料庫 · Keep source colors')).toBeVisible();
  await page.getByRole('button', { name: 'Reset style' }).click();

  // 雙主題只在有規則的一側套用專案設定，不因淺色風格被擋下。
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('both');
  dialog = await openStyle(page, 'emerald-platform');
  await dialog.getByLabel('Extend freely').check();
  await expect(dialog.getByText('Theme mode: Both (unchanged)')).toBeVisible();
  await expect(dialog.getByText(conflict)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Apply style' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('both');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByText('3 of 3 theme pairs found.', { exact: false })).toBeVisible();
});

test('取消、關閉或按 Escape 後重開，模式切換須重新確認且焦點回到入口', async ({ page }) => {
  await isolate(page);
  await page.goto('/');
  const entry = page.getByRole('button', { name: 'Browse style references' });
  const dialog = await openStyle(page, 'emerald-platform');
  const confirm = dialog.getByLabel('Switch the theme mode to Light');
  const apply = dialog.getByRole('button', { name: 'Apply style' });
  const dismissals: [string, () => Promise<void>][] = [
    ['Cancel', () => dialog.getByRole('button', { name: 'Cancel' }).click()],
    ['Close', () => dialog.getByRole('button', { name: 'Close' }).click()],
    ['Escape', () => page.keyboard.press('Escape')],
  ];
  for (const [name, dismiss] of dismissals) {
    await confirm.focus();
    await page.keyboard.press('Space');
    await expect(confirm, name).toBeChecked();
    await expect(apply).toBeEnabled();
    await dismiss();
    await expect(dialog).toBeHidden();
    await expect(entry, name).toBeFocused();
    await expect(page.getByRole('combobox', { name: 'Theme mode' })).toHaveValue('dark');
    await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261205');
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('heading', { name: '翡翠平台' })).toBeVisible();
    await expect(confirm, name).not.toBeChecked();
    await expect(apply, name).toBeDisabled();
  }
  await page.keyboard.press('Escape');
  await expect(page.getByText('Style:')).toHaveCount(0);
});

test('依特徵篩選並與目前色票比較：雙向排序、列出略過理由，未確認前不套用', async ({ page }) => {
  const external = await isolate(page);
  await page.goto('/');
  const entry = page.getByRole('button', { name: 'Browse style references' });
  const dialog = page.getByRole('dialog', { name: 'Style references' });
  const list = dialog.getByRole('list', { name: 'Styles' }).getByRole('button');
  const ids = () => list.locator('[translate="no"]').allTextContents();
  const sort = dialog.getByRole('combobox', { name: 'Sort by' });
  await entry.click();
  await expect(dialog.getByText('30 styles', { exact: true })).toBeVisible();
  const index = await ids();
  expect(index).toHaveLength(30);
  await expect(sort.locator('option:not(:disabled)')).toHaveCount(1);
  await expect(dialog.getByText('Generate or open a palette to compare styles with it.')).toBeVisible();

  await dialog.getByRole('combobox', { name: 'Temperature' }).selectOption('neutral');
  expect(await ids()).toEqual(['magazine-mono', 'monochrome'].sort((a, b) => index.indexOf(a) - index.indexOf(b)));
  await dialog.getByRole('combobox', { name: 'Temperature' }).selectOption('');
  await dialog.getByRole('combobox', { name: 'Text contrast' }).selectOption('high');
  // 五組來源沒有文字色：不猜測、不列入，並說明原因。
  await expect(dialog.getByText('5 styles are left out because their source has no value for this feature.')).toBeVisible();
  // 已被其他條件排除的風格不算在缺值數量內。
  await dialog.getByRole('combobox', { name: 'Background lightness' }).selectOption('bright');
  await expect(dialog.getByText(/left out because/)).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Background lightness' }).selectOption('deep');
  await dialog.getByRole('combobox', { name: 'Accent intensity' }).selectOption('low');
  await expect(list).toHaveCount(1);
  expect(await ids()).toEqual(['monochrome']);
  await dialog.getByRole('button', { name: 'Clear style filters' }).click();
  await expect(list).toHaveCount(30);
  await page.keyboard.press('Escape');

  await page.getByLabel('Results', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('2 of 2 palettes found.')).toBeVisible();
  await entry.click();
  const deviations = async () => (await list.locator('.style-deviation-value').allTextContents()).map((text) => Number(/\d\.\d{3}/.exec(text)?.[0] ?? NaN));
  await sort.selectOption('similar');
  await expect(dialog.getByRole('status')).toContainText('Most similar to Palette 1 first');
  const similar = await ids();
  const ascending = (await deviations()).filter((value) => !Number.isNaN(value));
  expect(ascending).toHaveLength(10);
  expect(ascending).toEqual(ascending.toSorted((a, b) => a - b));
  await sort.selectOption('different');
  const different = await ids();
  const descending = (await deviations()).filter((value) => !Number.isNaN(value));
  expect(descending).toEqual(ascending.toReversed());
  // 沒有同模式版本的淺色風格在兩個方向都置末，並維持索引順序。
  expect(different.slice(10)).toEqual(similar.slice(10));
  expect(similar.slice(10)).toEqual(index.filter((id) => similar.slice(10).includes(id)));
  await expect(list.last()).toContainText('Not comparable: no Dark version');

  await dialog.getByLabel('Purpose or name').fill('monochrome');
  await dialog.getByText('Compared features').click();
  await expect(dialog.getByRole('row', { name: /Border contrast.*Not compared: value unavailable/ })).toBeVisible();
  await expect(dialog.getByRole('row', { name: /Background hue.*Not compared: near-neutral color has no hue/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Style:')).toHaveCount(0);
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261205');
  await expect(page.locator('.specimen')).toHaveCount(2);
  expect(external).toEqual([]);
});
