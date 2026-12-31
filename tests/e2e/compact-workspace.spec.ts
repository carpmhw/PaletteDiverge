import { expect, test, type Page } from '@playwright/test';
import { openMore, openTool } from './explorer-tools.ts';
import { expectQueued, failNext, hold, instrumentWorkers, release } from './worker-probe.ts';

const wide = { width: 1440, height: 900 };
const listTitle = (page: Page) => page.locator('.tool-sidebar h2').first();

async function generate(page: Page, count = 12) {
  await page.goto('/');
  if (count !== 12) await page.locator('input[name=count]').fill(String(count));
  await page.locator('#generate-button').click();
  await expect(page.locator('.specimen')).toHaveCount(count);
}

// 以控制項的垂直中心分列；同列的欄位高度可能略有不同，中心相差不到半個控制項即視為同列。
const controlRows = (page: Page) => page.locator('.explore form').evaluate((form) => {
  const centers = [...form.querySelectorAll('button, select, input, summary')].filter((el) => el.checkVisibility())
    .map((el) => { const { top, bottom } = el.getBoundingClientRect(); return (top + bottom) / 2; }).sort((a, b) => a - b);
  return centers.filter((center, index) => index === 0 || center - centers[index - 1] > 12).length;
});

for (const [language, pending] of [['zh-TW', '待生成'], ['en', 'Pending generation']] as const) {
  test(`1440 × 900 探索操作至多兩列，預覽上移且不受組數影響（${language}）`, async ({ page }) => {
    await page.setViewportSize(wide);
    await page.goto('/');
    await page.locator('.header-tools select').selectOption(language);
    // 改版前在同一視窗、頁頂位置量到的預覽上緣。
    const before = language === 'en' ? 1024.71875 : 992.71875;
    const tops: number[] = [];
    for (const count of [12, 32]) {
      await page.locator('input[name=count]').fill(String(count));
      await page.locator('#generate-button').click();
      await expect(page.locator('.specimen')).toHaveCount(count);
      await expect(page.locator('.preview-header h3')).toBeFocused();
      // 生成後自動捲動時，標題不能被固定工具列遮住。
      const [bar, heading] = await Promise.all([page.locator('.tool-bar').boundingBox(), page.locator('.preview-header h3').boundingBox()]);
      expect(heading!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height);
      await page.evaluate(() => scrollTo(0, 0));
      const frame = (await page.locator('.previews iframe').boundingBox())!;
      tops.push(frame.y);
      expect(frame.y).toBeLessThanOrEqual(before - 56);
      await expect(page.locator('.previews iframe')).toBeInViewport({ ratio: 0.5 });
      expect(await controlRows(page)).toBeLessThanOrEqual(2);
    }
    expect(Math.abs(tops[1] - tops[0])).toBeLessThanOrEqual(1);
    const limits = page.locator('.active-limits summary');
    const [summary, advanced] = await Promise.all([limits.boundingBox(), page.locator('.generation-advanced summary').boundingBox()]);
    expect(Math.abs(summary!.y + summary!.height / 2 - advanced!.y - advanced!.height / 2)).toBeLessThan(12);
    await expect(limits).not.toContainText(pending);
    await page.locator('#seed').fill('changed');
    await expect(limits).toContainText(pending);
    expect(await controlRows(page)).toBeLessThanOrEqual(2);
  });
}

test('左欄依序顯示空狀態、候選與工具，只有成功的非空批次會收回工具', async ({ page }) => {
  await instrumentWorkers(page);
  await page.setViewportSize(wide);
  await page.goto('/');
  const image = page.locator('#panel-image');
  const list = page.locator('.candidate-list');
  await expect(image).toBeVisible();
  await page.getByLabel('Color groups').fill('3');
  await page.getByRole('button', { name: 'Close tool' }).click();
  await expect(image).toBeHidden();
  await expect(page.locator('.tool-sidebar')).toContainText('Generate or import to list palettes here.');
  await openTool(page, 'Image colors');

  await failNext(page, 'explore', true);
  await page.locator('#generate-button').click();
  await expect(page.getByText(/Generation failed/)).toBeVisible();
  await expect(image).toBeVisible();
  await failNext(page, 'explore', false);
  await hold(page, 'explore');
  await page.locator('#generate-button').click();
  await expectQueued(page, 'explore', 1);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await release(page, 'explore');
  await expect(image).toBeVisible();

  await page.locator('#generate-button').click();
  await expect(list).toBeVisible();
  await expect(image).toBeHidden();
  await expect(listTitle(page)).toHaveText('Palette candidates (12)');
  await expect(page.locator('.preview-header h3')).toBeFocused();
  await page.locator('.specimen input').nth(1).check();
  await page.locator('.specimen input').nth(4).check();
  await page.getByRole('button', { name: 'Compare selected (2)' }).click();
  const baseline = page.getByRole('combobox', { name: 'Baseline', exact: true });
  await baseline.selectOption({ label: 'Palette 5' });
  const scroller = page.locator('.specimens');
  await scroller.evaluate((el) => { el.scrollTop = 120; });
  await expect(scroller).toHaveJSProperty('scrollTop', 120);
  for (const name of ['Image colors', 'Dataset', 'Import', 'Projects', 'History', 'CSS audit']) {
    await openTool(page, name);
    await expect(list).toBeHidden();
  }
  await expect(page.getByLabel('Color groups')).toHaveValue('3');
  await page.getByRole('button', { name: 'Close tool' }).click();
  await expect(list).toBeVisible();
  await expect(scroller).toHaveJSProperty('scrollTop', 120);
  await expect(baseline.locator('option:checked')).toHaveText('Palette 5');
  await expect(page.locator('.specimen input:checked')).toHaveCount(2);

  // 零結果沒有候選可看，不收回使用中的工具。
  await openTool(page, 'History');
  await page.getByText('Advanced generation').click();
  await page.getByLabel('Background HEX').fill('#ffffff');
  await page.locator('#generate-button').click();
  await expect(page.getByText('No palettes to compare')).toBeVisible();
  await expect(page.locator('#panel-history')).toBeVisible();
});

test('候選清單呈現長版本名稱、決策與四組上限，且只在清單內捲動', async ({ page }) => {
  await page.setViewportSize(wide);
  await page.goto('/');
  await page.getByLabel('Theme mode').selectOption('both');
  await page.locator('#generate-button').click();
  await expect(page.locator('.specimen')).toHaveCount(12);
  await page.getByRole('button', { name: 'Reject candidate' }).click();
  await expect(page.locator('.specimen').first()).toContainText('Rejected');
  await openMore(page);
  await page.getByRole('button', { name: 'Add to project', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('New project name').fill('Long');
  const name = 'checkout-redesign-'.repeat(5).slice(0, 80);
  await dialog.getByLabel('Version name').fill(name);
  await dialog.getByRole('button', { name: /^(Save|Add|Create)/ }).click();
  await expect(dialog).toHaveCount(0);
  await openTool(page, 'Projects');
  await page.locator('#panel-projects').getByRole('button', { name: /^Open / }).click();
  await expect(page.locator('.specimen')).toHaveCount(13);
  await page.getByRole('button', { name: 'Close tool' }).click();
  await expect(page.locator('.specimen').last()).toContainText(name);
  const inside = await page.locator('.specimens').evaluate((el) => ({ sideways: el.scrollWidth > el.clientWidth, scrolls: el.scrollHeight > el.clientHeight }));
  expect(inside).toEqual({ sideways: false, scrolls: true });
  for (const index of [0, 1, 2, 12]) await page.locator('.specimen input').nth(index).check();
  await expect(page.locator('.specimen input').nth(3)).toBeDisabled();
  await page.locator('.specimen button').nth(3).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 4 fixed preview');
  await expect(page.locator('.specimen input:checked')).toHaveCount(4);
});

test('窄畫面清單可取消或改選，與工具不重疊並保留各尺寸的捲動位置', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 });
  await generate(page, 32);
  const toggle = page.locator('.show-palettes');
  const list = page.locator('.candidate-list');
  const scroller = page.locator('.specimens');
  const heading = page.locator('.preview-header h3');
  const frame = page.locator('.previews iframe');
  await expect(list).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const place = await frame.boundingBox();

  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await toggle.press('Enter');
  await expect(list).toBeVisible();
  await expect(listTitle(page)).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(page.getByRole('button', { name: 'Inspect', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // 工具與清單共用同一塊面板，開啟其中一項就收起另一項，草稿保留。
  await openTool(page, 'Image colors');
  await page.getByLabel('Color groups').fill('3');
  await toggle.click();
  await expect(page.locator('#panel-image')).toBeHidden();
  await expect(list).toBeVisible();
  await expect(page.getByRole('toolbar').locator('[aria-expanded=true]')).toHaveCount(0);
  await scroller.evaluate((el) => { el.scrollTop = 200; });
  await openTool(page, 'Image colors');
  await expect(list).toBeHidden();
  await expect(page.getByLabel('Color groups')).toHaveValue('3');
  await toggle.click();
  await expect(scroller).toHaveJSProperty('scrollTop', 200);
  await page.getByRole('button', { name: 'Close palettes' }).click();
  await expect(toggle).toBeFocused();

  await toggle.click();
  await page.getByRole('button', { name: 'Preview palette 12', exact: true }).press('Enter');
  await expect(list).toBeHidden();
  await expect(heading).toBeFocused();
  await expect(frame).toHaveAttribute('title', 'Palette 12 fixed preview');
  await expect(page.frameLocator('.previews iframe').getByRole('heading', { name: 'Sprint overview' })).toBeInViewport();
  // 重選同一組也要收起清單並移交焦點。
  await toggle.click();
  await page.getByRole('button', { name: 'Preview palette 12', exact: true }).press('Enter');
  await expect(list).toBeHidden();
  await expect(heading).toBeFocused();
  expect((await frame.boundingBox())!.width).toBe(place!.width);

  await toggle.click();
  await expect(scroller).toHaveJSProperty('scrollTop', 200);
  const narrowTop = await scroller.evaluate((el) => el.scrollTop);
  await page.setViewportSize({ width: 769, height: 844 });
  await expect(list).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close palettes' })).toHaveCount(0);
  await expect(scroller).toHaveJSProperty('scrollTop', 0);
  // 等捲動事件送達再縮放，否則位置還沒被記下。
  await scroller.evaluate((el) => new Promise<void>((resolve) => {
    el.addEventListener('scroll', () => resolve(), { once: true });
    el.scrollTop = 500;
  }));
  await page.setViewportSize({ width: 768, height: 844 });
  await expect(list).toBeVisible();
  await expect(scroller).toHaveJSProperty('scrollTop', narrowTop);
  await page.setViewportSize({ width: 769, height: 844 });
  await expect(scroller).toHaveJSProperty('scrollTop', 500);
});

test('跨斷點時，工具佔用左欄也不遺失焦點', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 });
  await generate(page);
  await openTool(page, 'History');
  await page.locator('.show-palettes').focus();
  await page.setViewportSize({ width: 769, height: 844 });
  await expect(page.locator('#tool-history')).toBeFocused();
});

test('色值對話框分側列出角色，關閉後回到入口', async ({ page }) => {
  await page.setViewportSize(wide);
  await generate(page);
  await page.getByRole('button', { name: 'Preview palette 3', exact: true }).click();
  const srcdoc = await page.locator('iframe').getAttribute('srcdoc');
  const entry = page.getByRole('button', { name: 'Color values' });
  await entry.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Color values: Palette 3' });
  await expect(dialog.getByRole('heading', { name: 'Dark' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Light' })).toHaveCount(0);
  const swatch = await page.locator('.specimen').nth(2).locator('.ribbon > span').first().evaluate((el) => (el as HTMLElement).style.getPropertyValue('--swatch'));
  await expect(dialog.locator('.role-color').filter({ hasText: /^background/ })).toContainText(swatch);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  await expect(page.getByRole('button', { name: 'Preview palette 3', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.locator('iframe').getAttribute('srcdoc')).toBe(srcdoc);

  await page.getByLabel('Theme mode').selectOption('both');
  await page.locator('#generate-button').click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 1 fixed preview');
  await page.getByLabel('Language').selectOption('zh-TW');
  await page.getByRole('button', { name: '色值' }).click();
  const pair = page.getByRole('dialog', { name: '色值：主題配對 1' });
  await expect(pair.getByRole('heading', { name: '深色' })).toBeVisible();
  await expect(pair.getByRole('heading', { name: '淺色' })).toBeVisible();
  await pair.getByRole('button', { name: '關閉' }).click();
  await expect(page.getByRole('button', { name: '色值' })).toBeFocused();
});

test('常用決策直接可達，次要操作由更多操作開啟並能以鍵盤返回', async ({ page }) => {
  await page.setViewportSize(wide);
  await generate(page);
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  const actions = page.getByRole('group', { name: 'Actions for Palette 2' });
  for (const name of ['Accept candidate', 'Reject candidate', 'Save candidate', 'Export']) await expect(actions.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(page.getByLabel('Preview template')).toBeVisible();
  await expect(page.getByLabel('Color vision')).toBeVisible();
  const more = actions.getByText('More actions', { exact: true });
  const refine = actions.getByRole('button', { name: 'Refine colors' });
  const recommend = actions.getByRole('button', { name: 'Recommend matching light theme' });
  await expect(refine).toBeHidden();
  await more.press('Enter');
  await expect(actions.getByRole('button', { name: 'Add to project', exact: true })).toBeVisible();
  await refine.focus();
  await page.keyboard.press('Escape');
  await expect(refine).toBeHidden();
  await expect(more).toBeFocused();
  await more.press('Enter');
  for (const entry of [refine, recommend]) {
    await entry.press('Enter');
    await expect(page.locator('.candidate-list')).toHaveCount(0);
    await expect(page.locator('.tool-sidebar')).toContainText(/background.*#[a-f0-9]{6}/);
    await page.getByRole('button', { name: 'Back to batch' }).click();
    await expect(entry).toBeFocused();
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  }
  await page.getByRole('button', { name: 'Accept candidate' }).click();
  await expect(page.locator('.specimen').nth(1)).toContainText('Accepted');
});

for (const language of ['zh-TW', 'en']) {
  test(`320 px 與放大文字時不水平溢出，各檢視可操作（${language}）`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/');
    await page.locator('.header-tools select').selectOption(language);
    for (const size of ['', '200%']) {
      await page.evaluate((value) => { document.documentElement.style.fontSize = value; }, size);
      await page.locator('#generate-button').click();
      await expect(page.locator('.preview-header h3')).toBeFocused();
      const views = page.locator('.workspace-controls button:not(.show-palettes)');
      await page.locator('.show-palettes').click();
      await expect(page.locator('.candidate-list')).toBeVisible();
      for (const index of [0, 1]) await page.locator('.specimen input').nth(index).check();
      await page.locator('.specimen button').nth(1).click();
      await openMore(page);
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(await overflow()).toBeLessThanOrEqual(0);
      const download = page.waitForEvent('download');
      await page.locator('.preview-controls button').click();
      await download;
      for (const index of [1, 2, 0]) {
        await views.nth(index).click();
        await expect(views.nth(index)).toHaveAttribute('aria-pressed', 'true');
        expect(await overflow()).toBeLessThanOrEqual(0);
      }
    }
  });
}

test('生成完成收起工具時，仍開著的清空確認保持可見可關閉', async ({ page }) => {
  await instrumentWorkers(page);
  await page.setViewportSize(wide);
  await generate(page);
  await page.getByRole('button', { name: 'Save candidate' }).click();
  await hold(page, 'explore');
  await page.locator('#generate-button').click();
  await expectQueued(page, 'explore', 1);
  await openTool(page, 'History');
  await page.getByRole('button', { name: 'Clear history' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await release(page, 'explore');
  await expect(page.locator('.candidate-list')).toBeVisible();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // 原入口已隨工具收起，焦點不能掉到 body。
  await expect(page.locator('.preview-header h3')).toBeFocused();
});

for (const [width, height, size] of [[320, 720, '200%'], [667, 375, '']] as const) {
  test(`窄畫面清單在 ${width} × ${height}${size && ' 放大文字'} 仍能捲到並看見整張候選`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await generate(page);
    await page.evaluate((value) => { document.documentElement.style.fontSize = value; }, size);
    await page.locator('.show-palettes').click();
    // 以滑鼠滾輪操作，避免程式捲動掩蓋使用者捲不到的情況。
    const list = page.locator('.list-panel');
    await list.hover();
    await page.mouse.wheel(0, 5000);
    await expect(page.locator('.specimen').last().locator('input')).toBeInViewport({ ratio: 1 });
    const visible = await page.locator('.specimens').evaluate((el) => {
      const box = el.closest('.list-panel')!.getBoundingClientRect();
      const { top, bottom } = el.getBoundingClientRect();
      return Math.min(bottom, box.bottom) - Math.max(top, box.top);
    });
    expect(visible).toBeGreaterThanOrEqual(60);
  });
}

test('窄畫面從清單後方匯出、桌面改選後縮窄或捲動後關閉，清單都不遮住內容與焦點', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 });
  await generate(page, 32);
  const toggle = page.locator('.show-palettes');
  const list = page.locator('.candidate-list');
  await toggle.click();
  await page.getByRole('button', { name: 'Export', exact: true }).evaluate((el: HTMLElement) => el.click());
  await expect(page.getByLabel('Export format')).toBeFocused();
  await expect(list).toBeHidden();

  await toggle.click();
  await page.setViewportSize({ width: 769, height: 844 });
  await page.getByRole('button', { name: 'Preview palette 3', exact: true }).click();
  await page.setViewportSize({ width: 768, height: 844 });
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 3 fixed preview');
  await expect(list).toBeHidden();

  await toggle.click();
  // 把開關捲到固定工具列底下，再關閉清單。
  await toggle.evaluate((el) => scrollBy(0, el.getBoundingClientRect().top - 10));
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  const [bar, button] = await Promise.all([page.locator('.tool-bar').boundingBox(), toggle.boundingBox()]);
  expect(button!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height);
});

test('關閉對話框後立刻收起工具，焦點留在工具按鈕', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 844 });
  await generate(page);
  await openTool(page, 'CSS audit');
  await page.locator('#audit-css-input').focus();
  await page.locator('#audit-css-input').setInputFiles({ name: 'site.css', mimeType: 'text/css', buffer: Buffer.from(':root{--bg:#101418;--text:#f4f7fa}') });
  await expect(page.getByRole('dialog')).toBeVisible();
  // close 事件晚於焦點交還；在同一個工作內接著按 Esc，固定重現「面板先收起、事件後到」的順序。
  await page.evaluate(() => new Promise<void>((resolve) => {
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
    dialog.addEventListener('close', () => setTimeout(resolve), { once: true });
    dialog.close();
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }));
  await expect(page.locator('.tool-sidebar')).toBeHidden();
  await expect(page.locator('#tool-audit')).toBeFocused();
});
