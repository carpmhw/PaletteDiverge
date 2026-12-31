import { openTool } from './explorer-tools.ts';
import { exchanges, instrumentWorkers } from './worker-probe.ts';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

test('本機縮圖、換圖失敗及復原', async ({ page, context }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  const image = page.getByLabel('Inspiration image');
  const preview = page.getByRole('img', { name: 'Local image preview' });
  const bytes = await readFile(new URL('../fixtures/image/blocks.png', import.meta.url));
  const file = { name: 'private-blocks.png', mimeType: 'image/png', buffer: bytes };
  const requests: string[] = [];
  page.on('request', req => { if (/^https?:/.test(req.url())) requests.push(req.url()); });
  await image.setInputFiles(file);
  await expect(preview).toBeVisible();
  await expect(preview).toHaveCSS('object-fit', 'contain');
  const url = (await preview.getAttribute('src'))!;
  expect(url).toMatch(/^blob:/);
  const use = page.getByRole('button', { name: 'Use anchors' });
  await use.click();
  const summary = page.locator('.active-limits summary');
  await expect(summary).toContainText('Reference colors: 2');
  await openTool(page, 'Projects');
  await page.getByLabel('New project name').fill('Local');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(page.getByText('Snapshot saved in this browser.')).toBeVisible();
  const stored = JSON.stringify(await context.storageState({ indexedDB: true }));
  for (const secret of [url, file.name, bytes.toString('base64')]) expect(stored).not.toContain(secret);
  await openTool(page, 'Image colors');
  await expect(preview).toHaveAttribute('src', url);
  await image.setInputFiles({ ...file, buffer: bytes.subarray(0, 33) });
  await expect(page.locator('#panel-image [role=alert]')).toBeVisible();
  await expect(page.locator('#panel-image [role=alert]')).toContainText('Choose another image or try again.');
  await expect(preview).toHaveCount(0);
  await expect(image).toHaveValue('');
  await expect(page.locator('#panel-image li')).toHaveCount(0);
  await expect(use).toBeDisabled();
  await expect(summary).toContainText('Reference colors: 2');
  expect(await page.evaluate(url => fetch(url).then(() => false, () => true), url)).toBe(true);
  const portrait = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 30;
    canvas.height = 120;
    canvas.getContext('2d')!.fillRect(0, 0, 30, 120);
    return canvas.toDataURL().split(',')[1];
  });
  await image.setInputFiles({ ...file, buffer: Buffer.from(portrait, 'base64') });
  await expect(preview).toBeVisible();
  await expect(use).toBeEnabled();
  expect(requests).toEqual([]);
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByLabel('Pairing').selectOption('independent');
  await expect(use).toBeDisabled();
  await openTool(page, 'Dataset');
  await page.getByLabel('Import color dataset').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from('{"colors":["#abcdef"]}') });
  await expect(page.locator('#panel-dataset li')).toHaveText('#abcdef');
  await expect(page.getByRole('button', { name: 'Use dataset anchors' })).toBeDisabled();
  await page.locator('#generate-button').click();
  await expect(page.locator('iframe')).toBeVisible();
  expect((await exchanges(page))[0].request).not.toHaveProperty('anchors');
  await page.getByLabel('Theme mode').selectOption('dark');
  await page.locator('.active-limits summary').click();
  await page.getByRole('button', { name: 'Remove anchors' }).click();
  await expect(summary).not.toContainText('Reference colors');
});

test('提取五色只改草稿，套用才顯示色塊，獨立配對不列生效', async ({ page }) => {
  await page.goto('/');
  await openTool(page, 'Image colors');
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    for (const [i, color] of ['red', 'blue', 'lime', 'yellow', 'black'].entries()) {
      ctx.fillStyle = color;
      ctx.fillRect(i * 60, 0, 60, 150);
    }
    return canvas.toDataURL().split(',')[1];
  });
  await page.getByLabel('Inspiration image').setInputFiles({ name: 'five.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await expect(page.getByText('Extracted 5 colors')).toBeVisible();
  const summary = page.locator('.active-limits summary');
  await expect(summary).not.toContainText('Reference colors');
  await page.getByText('Use anchors', { exact: true }).click();
  await expect(summary).toContainText('Reference colors: 5');
  await expect(summary.locator('[data-swatch]')).toHaveCount(5);
  await expect(summary).not.toContainText('Pending generation');
  await page.locator('#generate-button').click();
  await expect(page.locator('iframe')).toBeVisible();
  await openTool(page, 'Image colors');
  await page.getByLabel('Color groups').fill('2');
  await page.getByText('Extract colors', { exact: true }).click();
  await expect(page.getByText('Extracted 2 colors')).toBeVisible();
  await expect(summary).toContainText('Reference colors: 5');
  await page.getByText('Use anchors', { exact: true }).click();
  await expect(summary).toContainText('Pending generation');
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByLabel('Pairing').selectOption('independent');
  await expect(summary).not.toContainText('Reference colors');
  await expect(summary.locator('[data-swatch]')).toHaveCount(0);
  await expect(page.getByRole('toolbar').getByRole('button', { name: 'Image colors' })).toHaveText('Image colors');
});

test('色彩資料只在選檔後讀取，保留已套用的歸屬並明示缺項和格式錯誤', async ({ context, page }) => {
  const external: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(new URL(test.info().project.use.baseURL!).origin + '/')) external.push(request.url());
  });
  await page.goto('/');
  await openTool(page, 'Dataset');
  const file = page.getByLabel('Import color dataset');
  const dataset = page.getByRole('region', { name: 'Color dataset' });
  const use = dataset.getByRole('button', { name: 'Use dataset anchors' });
  await expect(use).toBeDisabled();
  await context.setOffline(true);
  await file.setInputFiles({
    name: 'dataset.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ colors: ['#FF0000', '#0000ff', '#ff0000'], source: 'https://example.invalid/colors', license: 'CC0-1.0' })),
  });
  await expect(dataset.getByRole('listitem')).toHaveText(['#ff0000', '#0000ff']);
  await expect(dataset).toContainText('License: CC0-1.0');
  await use.click();
  const applied = page.getByText('Applied dataset:', { exact: false });
  await expect(applied).toContainText('https://example.invalid/colors');
  await expect(applied).toContainText('CC0-1.0');
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByLabel('Pairing').selectOption('independent');
  await expect(page.getByRole('toolbar').getByRole('button', { name: 'Dataset' })).toHaveText('Dataset');
  await expect(applied).toHaveCount(0);
  await page.getByLabel('Theme mode').selectOption('dark');
  await expect(applied).toContainText('CC0-1.0');

  await file.setInputFiles({
    name: 'missing.json', mimeType: 'application/json', buffer: Buffer.from('{"colors":["#abcabc"],"license":23}'),
  });
  await expect(dataset).toContainText('Source: Missing');
  await expect(dataset).toContainText('License: Unrecognized');
  await expect(applied).toContainText('CC0-1.0');

  const full = Array.from({ length: 32 }, (_, index) => `#1234${index.toString(16).padStart(2, '0')}`);
  await file.setInputFiles({
    name: 'full.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ colors: full })),
  });
  await expect(dataset.getByRole('listitem')).toHaveText(full);

  for (const [contents, error] of [
    ['{"colors":["not-a-color"]}', /#RRGGBB/],
    ['{"colors":["#f2bd737f"]}', /opaque #RRGGBB/],
    [JSON.stringify({ colors: [...full, '#ff1234'] }), /1 to 32/],
    ['{', /valid JSON/],
    [' '.repeat(65_537), /64 KiB/],
  ] as const) {
    await file.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from(contents) });
    await expect(dataset.getByRole('alert')).toContainText(error);
    await expect(use).toBeDisabled();
    await expect(dataset.getByRole('listitem')).toHaveCount(0);
  }
  expect(external).toEqual([]);
  await context.setOffline(false);
  await page.getByLabel('Results').fill('1');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText(/Accent distance to/)).toBeVisible();
  expect(external).toEqual([]);
});

test('取色不外傳，CLI 與 Explorer 的 PNG anchors 一致且可用來生成', async ({ context, page }) => {
  await page.goto('/');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 4, 8);
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(4, 0, 4, 8);
    return canvas.toDataURL().split(',')[1];
  });
  const path = test.info().outputPath('inspiration.png');
  await writeFile(path, Buffer.from(png, 'base64'));
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  const anchorsPath = test.info().outputPath('anchors.json');
  const extraction = spawnSync(process.execPath, [cli, 'extract', path, '--seed', '20261205', '--count', '2', '--out', anchorsPath], { encoding: 'utf8' });
  expect(extraction.status, extraction.stderr).toBe(0);
  const cliAnchors: string[] = JSON.parse(await readFile(anchorsPath, 'utf8'));
  expect([...cliAnchors].sort()).toEqual(['#0000ff', '#ff0000']);
  const requests: string[] = [];
  page.on('request', (request) => { if (!request.url().startsWith('blob:')) requests.push(request.url()); });
  await context.setOffline(true);
  await openTool(page, 'Image colors');
  await page.getByLabel('Color groups').fill('2');
  await page.getByLabel('Inspiration image').setInputFiles(path);
  await expect(page.getByRole('list', { name: 'Extracted anchors' }).getByRole('listitem')).toHaveText(cliAnchors);
  expect(requests).toEqual([]);
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Use anchors' }).click();
  await page.getByLabel('Results').fill('1');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText(/Accent distance to/)).toBeVisible();
});
