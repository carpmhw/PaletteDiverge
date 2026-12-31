import { expect, test } from '@playwright/test';
import { openMore, openTool } from './explorer-tools.ts';
import { exchanges, instrumentWorkers } from './worker-probe.ts';
import { fileURLToPath } from 'node:url';

const blocks = fileURLToPath(new URL('../fixtures/image/blocks.png', import.meta.url));

test('C2 四組比較跨斷點與語言保留原檔、草稿和基準', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 });
  await page.goto('/');
  await page.locator('#seed').fill('mobile-four');
  await page.getByLabel('Results', { exact: true }).fill('8');
  await page.locator('#generate-button').click();
  const template = page.locator('.preview-controls select').first();
  await template.selectOption('admin');
  await page.locator('.show-palettes').click();
  const checked = [0, 2, 4, 6];
  for (const index of checked) await page.locator('.specimen input').nth(index).check();
  await page.getByText('Compare selected (4)').click();
  const baseline = page.getByRole('combobox', { name: /^(Baseline|比較基準)$/ });
  await baseline.selectOption({ label: 'Palette 5' });
  const value = await baseline.inputValue();
  await openTool(page, 'Image colors');
  await page.getByLabel('Color groups').fill('2');
  const image = page.locator('#panel-image input[type=file]');
  await image.setInputFiles(blocks);
  const thumb = page.locator('#panel-image img');
  await expect(thumb).toBeVisible();
  const url = await thumb.getAttribute('src');
  const inputs = page.locator('.tool-sidebar input[type=file]');
  const original = await inputs.elementHandles();
  const samples = page.frameLocator('iframe').locator('.sample');
  const segments = page.locator('.segments button');
  const styles: string[] = [];
  for (const width of [768, 769, 768]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 769) await page.getByLabel('Language').selectOption('zh-TW');
    else if (styles.length) await page.getByLabel('介面語言').selectOption('en');
    await expect(baseline).toHaveValue(value);
    await expect(template).toHaveValue('admin');
    await expect(page.locator('#seed')).toHaveValue('mobile-four');
    await expect(page.locator('.specimen')).toHaveCount(8);
    await expect(page.locator('.specimen input:checked')).toHaveCount(4);
    for (const index of checked) await expect(page.locator('.specimen input').nth(index)).toBeChecked();
    await expect(inputs).toHaveCount(original.length);
    for (const input of original) expect(await input.evaluate(el => el.isConnected)).toBe(true);
    expect(await image.evaluate(el => (el as HTMLInputElement).files?.[0].name)).toBe('blocks.png');
    await expect(thumb).toHaveAttribute('src', url!);
    await expect(page.locator('#panel-image input[type=number]')).toHaveValue('2');
    await expect(page.locator('#panel-image li')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 769) {
      await expect(samples).toHaveCount(4);
      const rows = await samples.evaluateAll(items => items.map(el => el.getBoundingClientRect().top));
      expect(rows[0]).toBe(rows[1]);
      expect(rows[2]).toBe(rows[3]);
      expect(rows[2]).toBeGreaterThan(rows[0]);
      expect(await samples.evaluateAll(items => items.map(el => el.getAttribute('style')))).toEqual(styles);
      await samples.last().scrollIntoViewIfNeeded();
      await expect(samples.last()).toBeInViewport();
    } else {
      await expect(segments).toHaveCount(4);
      await expect(samples).toHaveCount(1);
      for (let i = 0; i < 4; i++) {
        await segments.nth(i).press('Enter');
        await expect(segments.nth(i)).toHaveAttribute('aria-pressed', 'true');
        if (i) await expect(samples).not.toHaveAttribute('style', styles[i - 1]);
        if (styles[i]) await expect(samples).toHaveAttribute('style', styles[i]);
        else styles.push((await samples.getAttribute('style'))!);
      }
      expect(new Set(styles).size).toBe(4);
    }
  }
});

for (const width of [320, 390]) {
  test(`C1 ${width} 手機鍵盤取消選檔、匯入預覽及套用後回摘要`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
    await instrumentWorkers(page);
    await page.goto('/');
    await page.locator('#generate-button').press('Enter');
    await expect(page.locator('iframe')).toBeVisible();
    const sidebar = page.locator('.tool-sidebar');
    const json = page.getByLabel('Import palette JSON');
    await page.locator('#tool-import').press('Enter');
    await json.focus();
    await json.setInputFiles([]);
    await expect(json).toBeFocused();
    await expect(sidebar).toBeVisible();
    await json.setInputFiles('examples/explorer/palette.json');
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 13 fixed preview');
    await expect(sidebar).toBeHidden();
    await expect(page.locator('.preview-header h3')).toBeFocused();
    await expect(page.locator('iframe')).toBeInViewport();
    await page.locator('#tool-image').press('Space');
    await page.getByLabel('Inspiration image').setInputFiles(blocks);
    const use = page.getByRole('button', { name: 'Use anchors' });
    await expect(use).toBeEnabled();
    await use.press('Enter');
    await expect(sidebar).toBeHidden();
    const summary = page.locator('.active-limits summary');
    await expect(summary).toBeFocused();
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(summary).toContainText(/Reference colors: 2.*Pending generation/);
    await page.getByLabel('Language').selectOption('zh-TW');
    await page.locator('#tool-dataset').press('Enter');
    await page.getByLabel('匯入色彩資料集').setInputFiles('examples/explorer/color-dataset.json');
    const apply = page.getByRole('button', { name: '套用資料集參考色' });
    await expect(apply).toBeEnabled();
    await apply.press('Space');
    await expect(summary).toBeFocused();
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(summary).toContainText(/參考色：\d+.*待生成/);
    await expect(sidebar).toBeHidden();
    expect(await exchanges(page)).toHaveLength(1);
  });
}

for (const [width, height] of [[320, 720], [390, 844]]) {
  test(`C1 ${width} 觸控尺寸、面板捲動與縮小視窗`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await openTool(page, 'Image colors');
    const close = page.getByRole('button', { name: 'Close tool' });
    await expect(page.locator('.tool-sidebar h2:visible').first()).toHaveText('Image colors');
    const targets = page.locator('.tool-bar button, .tool-sidebar button:visible, #generate-button');
    const sizes = await targets.evaluateAll(items => items.map(el => {
      const { width, height } = el.getBoundingClientRect();
      return Math.min(width, height);
    }));
    expect(sizes.length).toBeGreaterThanOrEqual(10);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
    const top = (await close.boundingBox())!.y;
    const panel = page.locator('#panel-image');
    await panel.evaluate(el => { el.scrollTop = el.scrollHeight; });
    expect(await panel.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    expect((await close.boundingBox())!.y).toBe(top);
    await close.focus();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Color groups')).toBeFocused();
    await page.getByText('Advanced generation').click();
    for (const field of [page.locator('#seed'), page.getByLabel('Results', { exact: true }), page.getByLabel('Accent HEX')]) {
      await field.focus();
      await page.setViewportSize({ width, height: 360 });
      await expect.poll(() => field.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= document.querySelector('.tool-sidebar')!.getBoundingClientRect().top;
      })).toBe(true);
      await expect(close).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width, height });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test('跨斷點讓候選和清單按鈕交還焦點', async ({ page }) => {
  await page.goto('/');
  await page.locator('#generate-button').click();
  const card = page.locator('.specimen button').first();
  await card.focus();
  await page.setViewportSize({ width: 768, height: 720 });
  const list = page.locator('.show-palettes');
  await expect(list).toBeFocused();
  await page.setViewportSize({ width: 769, height: 720 });
  await expect(card).toBeFocused();
});

test('手機捲回頁首關閉底部面板仍看得到入口', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto('/');
  await page.getByText('Advanced generation').click();
  await openTool(page, 'History');
  await page.evaluate(() => scrollTo(0, 0));
  await page.keyboard.press('Escape');
  const entry = page.locator('#tool-history');
  await expect(entry).toBeFocused();
  await expect(entry).toBeInViewport();
});

test('獨立捲動及專案表單不觸發生成', async ({ page }) => {
  await instrumentWorkers(page);
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.goto('/');
  await openTool(page, 'Projects');
  await page.getByLabel('New project name').fill('Studio');
  await page.getByLabel('New project name').press('Enter');
  await expect(page.getByLabel('Current project')).toContainText('Studio');
  const visible = page.locator('.tool-panel:visible');
  for (const [tool, offset] of [['Projects', 90], ['Image colors', 54]] as const) {
    await openTool(page, tool);
    await expect(visible).toHaveCount(1);
    await visible.evaluate((el, y) => { el.scrollTop = y; }, offset);
    await expect(visible).toHaveJSProperty('scrollTop', offset);
  }
  for (const [tool, offset] of [['Projects', 90], ['Image colors', 54]] as const) {
    await openTool(page, tool);
    await expect(visible).toHaveJSProperty('scrollTop', offset);
    await page.getByText('Close tool').click();
    await openTool(page, tool);
    await expect(visible).toHaveJSProperty('scrollTop', offset);
  }
  await page.getByLabel('Color groups').fill('3');
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.getByLabel('色群數量')).toHaveValue('3');
  expect(await exchanges(page)).toHaveLength(0);
});

for (const width of [390, 320, 768]) {
  test(`底部工具與跨斷點 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
    await page.goto('/');
    const bar = page.getByRole('toolbar');
    await expect(page.locator('.tool-sidebar')).toBeHidden();
    await page.locator('#generate-button').click();
    await page.getByRole('button', { name: 'Palettes', exact: true }).click();
    const checks = page.locator('.specimen input');
    await checks.first().check();
    await checks.nth(2).check();
    await page.getByText('Compare selected (2)').click();
    const baseline = page.getByRole('combobox', { name: 'Baseline', exact: true });
    await baseline.selectOption({ label: 'Palette 3' });
    await openTool(page, 'Image colors');
    await page.getByLabel('Inspiration image').setInputFiles(blocks);
    const thumb = page.locator('#panel-image img');
    await expect(thumb).toBeVisible();
    const url = await thumb.getAttribute('src');
    const inputs = await page.locator('.tool-sidebar input[type=file]').elementHandles();
    expect(inputs.length).toBeGreaterThanOrEqual(6);
    for (const w of [width, 769, width]) {
      await page.setViewportSize({ width: w, height: width === 320 ? 720 : 844 });
      await expect(page.locator('.tool-sidebar')).toHaveCSS('position', w === 769 ? 'sticky' : 'fixed');
      await expect(thumb).toHaveAttribute('src', url!);
      await expect(page.locator('#panel-image li')).toHaveCount(2);
      await expect(page.locator('.tool-sidebar input[type=file]')).toHaveCount(inputs.length);
      for (const input of inputs) expect(await input.evaluate(el => el.isConnected)).toBe(true);
      await expect(baseline.locator('option:checked')).toHaveText('Palette 3');
      await expect(page.locator('.specimen input:checked')).toHaveCount(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
    await openTool(page, 'CSS audit');
    await page.locator('#audit-css-input').focus();
    await page.locator('#audit-css-input').setInputFiles({ name: 'site.css', mimeType: 'text/css', buffer: Buffer.from(':root{--bg:#101418;--text:#f4f7fa}') });
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#audit-css-input')).toBeFocused();
    await expect(page.locator('.tool-sidebar')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.tool-sidebar')).toBeHidden();
    const audit = bar.getByRole('button', { name: 'CSS audit' });
    await expect(audit).toBeFocused();
    await expect(audit).toBeInViewport();
    await page.evaluate(() => { document.documentElement.style.zoom = '1.25'; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.evaluate(() => { document.documentElement.style.zoom = ''; });
    await openTool(page, 'Projects');
    await page.locator('.workspace-controls button').first().focus();
    await expect.poll(() => page.evaluate(() => {
      const rect = document.activeElement!.getBoundingClientRect();
      return rect.top >= document.querySelector('.tool-bar')!.getBoundingClientRect().bottom &&
        rect.bottom <= document.querySelector('.tool-sidebar')!.getBoundingClientRect().top;
    })).toBe(true);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 769, height: 844 });
    await expect(bar.locator('[aria-expanded=true]')).toHaveCount(0);
  });
}

test('B2 圖片草稿、語言、比較基準及明確套用', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  await page.locator('#generate-button').click();
  const cards = page.locator('.specimen button');
  await cards.nth(2).click();
  const checks = page.locator('.specimen input');
  await checks.nth(1).check();
  await checks.nth(3).check();
  await page.getByText('Compare selected (2)').click();
  const baseline = page.getByRole('combobox', { name: 'Baseline', exact: true });
  await baseline.selectOption({ label: 'Palette 4' });
  await cards.nth(2).click();
  await page.getByLabel('Preview template').selectOption('admin');
  await openTool(page, 'Image colors');
  await page.getByLabel('Color groups').fill('2');
  await page.getByLabel('Inspiration image').setInputFiles(blocks);
  const thumb = page.locator('#panel-image img');
  await expect(thumb).toBeVisible();
  const url = await thumb.getAttribute('src');
  const colors = page.locator('#panel-image li');
  await expect(colors).toHaveCount(2);
  const order = await colors.allTextContents();
  await openTool(page, 'History');
  await page.getByLabel('Language').selectOption('zh-TW');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.tool-sidebar')).toHaveCSS('position', 'fixed');
  await page.setViewportSize({ width: 1280, height: 800 });
  await openTool(page, '圖片取色');
  expect(await page.getByLabel('參考圖片').evaluate(el => (el as HTMLInputElement).files?.[0].name)).toBe('blocks.png');
  await expect(thumb).toHaveAttribute('src', url!);
  await expect(page.getByLabel('色群數量')).toHaveValue('2');
  await page.getByText('提取顏色', { exact: true }).click();
  await expect(colors).toHaveText(order);
  await expect(page.locator('.active-limits summary')).not.toContainText('參考色');
  await page.getByText('使用參考色', { exact: true }).click();
  await expect(page.locator('.active-limits summary')).toContainText(/參考色：2.*待生成/);
  await expect(cards.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(checks.nth(1)).toBeChecked();
  await expect(checks.nth(3)).toBeChecked();
  await page.getByLabel('介面語言').selectOption('en');
  await expect(page.getByLabel('Preview template')).toHaveValue('admin');
  await page.getByText('Compare selected (2)').click();
  await expect(baseline.locator('option:checked')).toHaveText('Palette 4');
  expect(await exchanges(page)).toHaveLength(1);
  await page.locator('#generate-button').click();
  await expect(cards.first()).toHaveAttribute('aria-pressed', 'true');
  const runs = await exchanges(page);
  expect(runs).toHaveLength(2);
  expect(runs[1].request).toMatchObject({ anchors: order });
  await openTool(page, 'Image colors');
  await page.getByText('Use anchors', { exact: true }).click();
  await expect(page.locator('.active-limits summary')).not.toContainText('Pending generation');
  await page.reload();
  await expect(page.getByLabel('Inspiration image')).toHaveValue('');
  await expect(thumb).toHaveCount(0);
  await expect(colors).toHaveCount(0);
});

for (const [width, height] of [[1363, 936], [1280, 800], [1920, 1080]]) {
  test(`工作區穩定 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.locator('#generate-button').click();
    await page.getByLabel('Preview template').selectOption('admin');
    const filter = page.frameLocator('iframe').getByLabel('Filter items');
    await filter.fill('Item 104');
    const frame = await page.locator('iframe').elementHandle();
    let loads = 0;
    await page.exposeFunction('extraLoad', () => loads++);
    await frame!.evaluate(el => el.addEventListener('load', () => Reflect.get(window, 'extraLoad')()));
    // 連續兩幀一致才取樣，所有差值都對照同一初始畫面。
    const measure = () => page.evaluate(async () => {
      await document.fonts.ready;
      const elements = [...document.querySelectorAll('.tool-bar button, #compare-title, .previews iframe')];
      const read = () => elements.flatMap(el => {
        const { x, y, width } = el.getBoundingClientRect();
        return el.matches('iframe') ? [x, y, width] : [x, y];
      });
      let values = read();
      for (;;) {
        await new Promise(requestAnimationFrame);
        const next = read();
        if (next.every((v, i) => v === values[i])) break;
        values = next;
      }
      return { values, y: scrollY, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    const initial = await measure();
    expect(initial.values).toHaveLength(17);
    let max = 0;
    for (const name of ['History', 'Projects', 'Dataset', 'Import', 'CSS audit', '', 'Image colors']) {
      if (name) await openTool(page, name);
      else await page.getByRole('button', { name: 'Close tool' }).click();
      const result = await measure();
      max = Math.max(max, ...result.values.map((v, i) => Math.abs(v - initial.values[i])));
      expect(max, name).toBeLessThanOrEqual(1);
      expect(result.y).toBe(initial.y);
      expect(result.overflow).toBeLessThanOrEqual(0);
      expect(await frame!.evaluate(el => el.isConnected && el === document.querySelector('iframe'))).toBe(true);
      await expect(filter).toHaveValue('Item 104');
      expect(loads).toBe(0);
    }
    console.log({ width, max, scrollY: initial.y, loads });
  });
}

test('工具列鍵盤、固定欄寬與目前角色', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  const bar = page.getByRole('toolbar', { name: 'Explorer tools' });
  const buttons = bar.getByRole('button');
  await expect(buttons).toHaveText(['Image colors', 'Dataset', 'Import', 'Projects', 'History', 'CSS audit']);
  await expect(page.getByLabel('Inspiration image')).toBeVisible();
  const aside = page.locator('.tool-sidebar');
  const width = (await aside.boundingBox())!.width;
  await buttons.first().focus();
  for (const [key, index] of [['End', 5], ['Home', 0], ['ArrowLeft', 5], ['ArrowRight', 0], ['ArrowRight', 1]] as const) {
    await page.keyboard.press(key);
    await expect(buttons.nth(index)).toBeFocused();
  }
  await page.keyboard.press('Space');
  await expect(page.getByLabel('Import color dataset')).toBeVisible();
  await page.keyboard.press('Tab');
  const close = page.getByRole('button', { name: 'Close tool' });
  await expect(close).toBeFocused();
  await close.press('Enter');
  await expect(buttons.nth(1)).toBeFocused();
  await expect(aside).toContainText('Generate or import');
  expect((await aside.boundingBox())!.width).toBe(width);
  expect(await exchanges(page)).toHaveLength(0);
  for (const mode of ['dark', 'both']) {
    await page.getByLabel('Theme mode').selectOption(mode);
    await page.locator('#generate-button').click();
    await expect(page.locator('#generate-button')).toBeEnabled();
    await expect(aside.getByRole('button', { name: mode === 'both' ? 'Preview theme pair 12' : 'Preview palette 12' })).toBeAttached();
    expect((await aside.boundingBox())!.width).toBe(width);
  }
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByText('No palettes to compare')).toBeVisible();
  await openTool(page, 'Projects');
});

for (const mode of ['dark', 'both']) for (const count of [12, 32]) {
  test(`鍵盤走到第 ${count} 組並返回原批次 ${mode}`, async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Theme mode').selectOption(mode);
    if (count === 32) {
      await page.getByText('Advanced generation').click();
      await page.getByLabel('Candidates', { exact: true }).fill('4096');
      await page.getByLabel('Results').fill('32');
    }
    await page.locator('#generate-button').click();
    const list = page.locator('.specimens');
    const cards = list.locator('button');
    await expect(cards).toHaveCount(count);
    await cards.first().focus();
    const y = await page.evaluate(() => scrollY);
    for (let i = 1; i < count; i++) {
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
    }
    await expect(cards.last()).toBeFocused();
    await expect(cards.last()).toBeInViewport();
    expect(await page.evaluate(() => scrollY)).toBe(y);
    expect(await list.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await cards.last().press('Enter');
    await expect(cards.last()).toHaveAttribute('aria-pressed', 'true');
    await list.locator('input').last().check();
    const top = await list.evaluate(el => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    const refine = page.getByRole('button', { name: 'Refine colors' });
    await openMore(page);
    await refine.click();
    await page.getByRole('button', { name: 'Back to batch' }).click();
    await expect(refine).toBeFocused();
    await expect(cards.last()).toHaveAttribute('aria-pressed', 'true');
    await expect(list.locator('input').last()).toBeChecked();
    expect(await list.evaluate(el => el.scrollTop)).toBe(top);
  });
}
