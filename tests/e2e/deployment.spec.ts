import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { paletteSchema } from '../../packages/palette-schema/src/index.ts';

test('靜態入口與資源可讀取，深色和淺色皆可生成及匯出', async ({ page }) => {
  const responses: { url: string; status: number }[] = [];
  page.on('response', (response) => responses.push({ url: response.url(), status: response.status() }));
  const entry = await page.goto('./');
  expect(entry?.ok()).toBe(true);
  // Vite preview 會對不存在的路徑回傳 SPA 入口；這項 HTTP 契約只驗證實際部署。
  if (process.env.EXPLORER_BASE_URL) {
    const missing = await page.request.get(new URL('assets/palette-smoke-missing.js', page.url()).href);
    expect(missing.status()).toBe(404);
  }
  await expect(page.getByRole('heading', { name: 'Palette Explorer' })).toBeVisible();
  // 在頁面內讀取 favicon：Vite 可能內嵌成 data URI 或輸出成 assets/ 檔案，兩者都要能載入。
  const favicon = page.locator('link[rel="icon"]');
  await expect(favicon).toHaveAttribute('type', 'image/svg+xml');
  const icon = await favicon.evaluate(async (link: HTMLLinkElement) => {
    const response = await fetch(link.href);
    return { ok: response.ok, text: await response.text() };
  });
  expect(icon.ok).toBe(true);
  expect(icon.text).toContain('<svg');
  expect(icon.text).toContain('prefers-color-scheme: dark');
  expect(icon.text).toContain('#ececea');
  await page.getByLabel('Results').fill('1');
  const generate = page.getByRole('button', { name: 'Generate', exact: true });
  for (const mode of ['dark', 'light']) {
    await page.getByLabel('Theme mode').selectOption(mode);
    await generate.click();
    await expect(generate).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Preview palette 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Inspect', exact: true }).click();
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download JSON' }).click();
    const path = await (await downloaded).path();
    const palette = paletteSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    expect(palette.mode).toBe(mode);
    if (process.env.EXPLORER_VERSION) expect(palette.engineVersion).toBe(process.env.EXPLORER_VERSION);
  }

  const assets = responses.filter(({ url }) => new URL(url).pathname.includes('/assets/'));
  for (const pattern of [/\/assets\/index-.*\.css$/, /\/assets\/index-.*\.js$/, /\/assets\/explore\.worker-.*\.js$/]) {
    const asset = assets.find(({ url }) => pattern.test(url));
    expect(asset?.status).toBe(200);
    expect(asset?.url.startsWith(new URL('assets/', page.url()).href)).toBe(true);
  }
});
