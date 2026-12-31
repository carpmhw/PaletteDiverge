import { expect, test, type Page } from '@playwright/test';
import { simulateHex } from '../../packages/color-engine/src/index.ts';
import { openTool } from './explorer-tools.ts';

// 預設的 headless shell 不會重現空白預覽，須用同一鎖定版本的完整 Chromium。
// 像素比以啟動參數設定：Playwright 模擬的 deviceScaleFactor 會讓沙箱 iframe 的排版寬度縮成 2/3。
test.use({ channel: 'chromium', viewport: null, launchOptions: { args: ['--force-device-scale-factor=1.5'] } });

// 未使用模擬視窗，改調整真實視窗外框，扣除標題列後取得指定的頁面尺寸。
async function resize(page: Page, width: number, height: number) {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  const [chromeWidth, chromeHeight] = await page.evaluate(() => [outerWidth - innerWidth, outerHeight - innerHeight]);
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: width + chromeWidth, height: height + chromeHeight } });
  await cdp.detach();
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
}

// 布局正確仍可能沒有繪製，因此直接檢查頁面截圖中預覽區的像素；單組與比較共用。
async function expectPainted(page: Page) {
  const frame = page.locator('.previews iframe');
  await frame.scrollIntoViewIfNeeded();
  await expect(frame).toBeInViewport();
  // 外框底色固定為 #111；模板有畫出來時，可見區必定含多種顏色。
  await expect.poll(async () => {
    const png = (await page.screenshot()).toString('base64');
    return page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const scale = image.width / innerWidth;
      const area = document.querySelector('.previews iframe')!.getBoundingClientRect();
      const top = Math.max(0, area.top + 8);
      const height = Math.min(innerHeight, area.bottom - 8) - top;
      const { data: pixels } = context.getImageData((area.left + 8) * scale, top * scale, (area.width - 16) * scale, height * scale);
      const colors = new Set<number>();
      for (let i = 0; i < pixels.length; i += 4) colors.add(pixels[i] << 16 | pixels[i + 1] << 8 | pixels[i + 2]);
      return colors.size;
    }, png);
  }).toBeGreaterThan(20);
}

// 只驗標題或 srcdoc 會漏報全黑預覽：同時核對實際色值、框內布局，以及頁面截圖中預覽區的像素。
async function expectPreview(page: Page, number: number, sampleHeading: string, vision: 'original' | 'protan' = 'original') {
  await expect(page.locator('.preview-header .metadata')).toContainText(`正在預覽 色票 ${number} `);
  const swatches = await page.locator('.specimen').nth(number - 1).locator('.ribbon > span')
    .evaluateAll(items => items.map(el => (el as HTMLElement).style.getPropertyValue('--swatch')));
  const [background, , color] = swatches.map(hex =>
    `rgb(${simulateHex(hex, vision).match(/[\da-f]{2}/gi)!.map(part => parseInt(part, 16)).join(', ')})`);
  const frame = page.locator('.previews iframe');
  const sample = page.frameLocator('.previews iframe').locator('.sample');
  await expect(sample).toHaveCSS('background-image', `linear-gradient(${background}, ${background}), none`);
  await expect(sample).toHaveCSS('color', color);
  const heading = sample.getByRole('heading', { name: sampleHeading, exact: true });
  await expect(heading).toBeVisible();
  // 模板需填滿外框寬度，避免只畫出一角也算通過。
  const outer = await frame.boundingBox();
  expect((await sample.boundingBox())!.width).toBeGreaterThan(outer!.width * 0.9);
  await expectPainted(page);
}

// 依回報步驟：桌面生成並關閉工具，縮窄後把工作區捲入視窗。
async function narrowAfterGenerating(page: Page) {
  await resize(page, 1440, 850);
  await page.goto('/');
  await page.getByLabel('Language').selectOption('zh-TW');
  await page.locator('#generate-button').click();
  await expect(page.locator('.specimen')).toHaveCount(12);
  await page.getByRole('button', { name: '關閉工具' }).click();
  await expectPreview(page, 1, 'Sprint overview');
  await resize(page, 718, 713);
  await expect(page.locator('.show-palettes')).toBeVisible();
  await page.locator('.compare-section').evaluate(el => el.scrollIntoView({ block: 'start' }));
}

test('桌面縮窄後首次改選第 4 組即顯示內容', async ({ page }, testInfo) => {
  await narrowAfterGenerating(page);
  await page.locator('.show-palettes').click();
  await page.getByRole('button', { name: '預覽色票 4', exact: true }).click();
  // 首次返回時不經捲動，模板標題就要在頁面可見區。
  const heading = page.frameLocator('.previews iframe').getByRole('heading', { name: 'Sprint overview', exact: true });
  try {
    await expect(heading).toBeInViewport();
    await expectPreview(page, 4, 'Sprint overview');
  } finally {
    await page.screenshot({ path: testInfo.outputPath('narrow-palette-4.png') });
  }
});

test('窄畫面開啟清單時，隱藏的預覽不占高度也不接收焦點', async ({ page }) => {
  await narrowAfterGenerating(page);
  await page.locator('.show-palettes').click();
  await expect(page.locator('.candidate-list')).toBeVisible();
  await expect(page.locator('.preview-header h3')).toBeHidden();
  await expect(page.locator('.previews iframe')).toBeHidden();
  const [workspace, list] = await page.locator('.candidate-workspace, .candidate-list')
    .evaluateAll(items => items.map(el => el.getBoundingClientRect().height));
  expect(workspace).toBe(list);
  // scrollHeight 會取整數，容許不足 1px 的誤差。
  expect(await page.evaluate(() => {
    const { scrollWidth, clientWidth, scrollHeight } = document.documentElement;
    const below = scrollHeight - scrollY - document.querySelector('footer')!.getBoundingClientRect().bottom;
    return { sideways: scrollWidth > clientWidth, below: below >= 1 };
  })).toEqual({ sideways: false, below: false });
  await page.getByRole('checkbox', { name: '比較候選 12', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('footer a')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('checkbox', { name: '比較候選 12', exact: true })).toBeFocused();
});

test('鍵盤連選 4、6、1 並跨斷點，預覽、設定與焦點都正確', async ({ page }) => {
  await narrowAfterGenerating(page);
  const list = page.locator('.show-palettes');
  const frame = page.locator('.previews iframe');
  const compare = page.locator('.workspace-controls').getByRole('button', { name: /^比較已選色票/ });
  const filter = page.frameLocator('.previews iframe').getByLabel('Filter items');
  await page.getByLabel('預覽模板').selectOption('admin');
  await page.getByLabel('色覺模擬').selectOption('protan');
  await filter.fill('Item 104');
  await list.click();
  for (const index of [2, 5]) await page.getByRole('checkbox', { name: `比較候選 ${index}`, exact: true }).check();
  // 從清單直接進入比較，同樣是恢復顯示又換文件。
  await compare.click();
  await expect(page.frameLocator('.previews iframe').getByRole('heading', { name: 'Inventory register' })).toBeVisible();
  const baseline = page.getByRole('combobox', { name: '比較基準' });
  await baseline.selectOption({ label: '色票 5' });
  const baselineValue = await baseline.inputValue();

  for (const number of [4, 6, 1]) {
    await list.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: `預覽色票 ${number}`, exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.candidate-list')).toBeHidden();
    await expect(page.locator('.preview-header h3')).toBeFocused();
    await expect(page.locator('.preview-header h3')).toBeInViewport();
    await expectPreview(page, number, 'Inventory register', 'protan');
    await expect(page.getByLabel('預覽模板')).toHaveValue('admin');
    await expect(page.getByLabel('色覺模擬')).toHaveValue('protan');
    await expect(filter).toHaveValue('Item 104');
  }

  // 單純調整視窗或切換工具不得重新載入框架。
  await frame.evaluate((el) => {
    el.dataset.loads = '0';
    el.addEventListener('load', () => { el.dataset.loads = String(Number(el.dataset.loads) + 1); });
  });
  for (const width of [768, 769, 768, 1440]) {
    // 1.5 倍縮放的真實視窗無法剛好是 769px，精確斷點改用 1 倍的模擬視窗。
    await page.setViewportSize({ width, height: 850 });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    await openTool(page, '歷史');
    await openTool(page, '匯入');
    await page.getByRole('button', { name: '關閉工具' }).click();
    await expectPreview(page, 1, 'Inventory register', 'protan');
    await expect(filter).toHaveValue('Item 104');
  }
  await expect(frame).toHaveAttribute('data-loads', '0');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms');

  await expect(page.locator('.specimen input:checked')).toHaveCount(2);
  for (const index of [2, 5]) await expect(page.getByRole('checkbox', { name: `比較候選 ${index}`, exact: true })).toBeChecked();
  await compare.click();
  await expect(baseline).toHaveValue(baselineValue);
});

for (const [name, narrow] of [['桌面', false], ['窄畫面', true]] as const) {
  test(`${name}從檢查頁改選或進入比較，預覽立即顯示內容`, async ({ page }, testInfo) => {
    await narrowAfterGenerating(page);
    if (!narrow) await resize(page, 1440, 850);
    const controls = page.locator('.workspace-controls');
    const inspect = controls.getByRole('button', { name: '檢查', exact: true });
    const list = page.locator('.show-palettes');
    if (narrow) await list.click();
    for (const index of [2, 5]) await page.getByRole('checkbox', { name: `比較候選 ${index}`, exact: true }).check();

    await inspect.click();
    await expect(page.locator('.workspace-panel .inspector').first()).toBeVisible();
    if (narrow) await list.click();
    await page.getByRole('button', { name: '預覽色票 4', exact: true }).click();
    await expectPreview(page, 4, 'Sprint overview');
    await page.screenshot({ path: testInfo.outputPath('inspect-to-palette-4.png') });

    await inspect.click();
    await expect(page.locator('.workspace-panel .inspector').first()).toBeVisible();
    await controls.getByRole('button', { name: '比較已選色票 (2)' }).click();
    const headings = page.frameLocator('.previews iframe').getByRole('heading', { name: 'Sprint overview', exact: true });
    await expect(headings).toHaveCount(narrow ? 1 : 2);
    for (const heading of await headings.all()) await expect(heading).toBeVisible();
    await expectPainted(page);
    await page.screenshot({ path: testInfo.outputPath('inspect-to-compare.png') });
  });

  test(`${name}開啟檢查頁時，隱藏的預覽不占高度也不接收焦點`, async ({ page }) => {
    await narrowAfterGenerating(page);
    if (!narrow) await resize(page, 1440, 850);
    await page.locator('.workspace-controls').getByRole('button', { name: '檢查', exact: true }).click();
    const inspector = page.locator('.workspace-panel .inspector').first();
    await expect(inspector).toBeVisible();
    await expect(page.locator('.preview-header h3')).toBeHidden();
    await expect(page.locator('.previews iframe')).toBeHidden();
    // 決策列之後應直接接檢查內容，中間只容許一般區塊間距。
    const [bar, content] = await page.locator('.decision-bar, .workspace-panel .inspector').evaluateAll(items => items.map(el => el.getBoundingClientRect()));
    expect(content.top - bar.bottom).toBeLessThan(60);
    await page.locator('.decision-bar button').last().focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.workspace-panel .inspector')))).toBe(true);
  });
}
