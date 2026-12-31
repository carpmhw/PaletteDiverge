import { closeTool, openTool } from './explorer-tools.ts';
import { holdRead, releaseRead } from './file-read.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { exchanges, expectQueued, failNext, hold, instrumentWorkers, release } from './worker-probe.ts';

for (const [tool, label, file, method] of [
  ['', 'Import lock JSON', { name: 'locks.json', mimeType: 'application/json', buffer: Buffer.from('{"accent":"#abcdef"}') }, 'text'],
  ['Projects', 'Project settings JSON', 'examples/explorer/project.json', 'text'],
  ['Dataset', 'Import color dataset', 'examples/explorer/color-dataset.json', 'text'],
  ['Image colors', 'Inspiration image', 'examples/explorer/inspiration.png', 'arrayBuffer'],
  ['CSS audit', 'Audit project CSS', 'examples/explorer/site.css', 'arrayBuffer'],
] as const) {
  test(`重設後忽略過期讀檔：${label}`, async ({ page }) => {
    await page.goto('/');
    if (tool) await openTool(page, tool);
    else await page.getByText('Advanced generation').click();
    const input = page.getByLabel(label);
    for (const fail of [false, true]) {
      await expect(input).toBeVisible();
      await holdRead(page, method);
      await input.setInputFiles(file);
      await expect(page.locator('body')).toHaveAttribute('data-held', 'yes');
      await page.getByRole('button', { name: 'Reset', exact: true }).click();
      await expect(input).toBeEnabled();
      await releaseRead(page, fail);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByLabel('Accent HEX')).toHaveValue('');
      await expect(page.getByText('Project settings loaded:', { exact: false })).toHaveCount(0);
      await expect(page.locator('#panel-dataset li, #panel-image img')).toHaveCount(0);
    }
  });
}

for (const restore of [false, true]) {
  for (const fail of [false, true]) {
    test(`B3 ${restore ? '恢復快照' : '重設'}後忽略舊色票及文件的${fail ? '錯誤' : '成功'}回覆`, async ({ page }) => {
      await page.goto('/');
      if (restore) {
        await openTool(page, 'Projects');
        await page.locator('#seed').fill('saved');
        await page.getByLabel('New project name').fill('Saved');
        await page.getByRole('button', { name: 'Create project' }).click();
        await page.getByRole('button', { name: 'Save snapshot' }).click();
        await expect(page.getByText('Snapshot saved in this browser.')).toBeVisible();
        await page.reload();
      }
      const json = page.getByLabel('Import palette JSON');
      const design = page.getByLabel('Import DESIGN.md');
      for (const input of [json, design]) {
        await openTool(page, 'Import');
        await holdRead(page, input === json ? 'text' : 'arrayBuffer');
        await input.setInputFiles(input === json ? 'examples/explorer/palette.json' :
          { name: 'old.md', mimeType: 'text/plain', buffer: Buffer.from('## Colors\n\n- Ink (`#101010`)\n') });
        await expect(page.locator('body')).toHaveAttribute('data-held', 'yes');
        if (restore) {
          await page.getByRole('button', { name: 'Review snapshot' }).click();
          await page.getByRole('button', { name: 'Restore this snapshot' }).click();
          await expect(page.locator('#seed')).toHaveValue('saved');
        } else await page.getByRole('button', { name: 'Reset', exact: true }).click();
        await expect(design).toHaveAttribute('aria-busy', 'false');
        await input.setInputFiles({ name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('bad') });
        await expect(input).toHaveAttribute('aria-invalid', 'true');
        const alert = page.locator('#panel-import [role=alert]:visible');
        const message = await alert.innerText();
        await page.locator('#seed').fill('new-work');
        await releaseRead(page, fail);
        await expect(page.locator('#seed')).toBeFocused();
        await expect(page.locator('#seed')).toHaveValue('new-work');
        await expect(alert).toHaveText(message);
        await expect(page.locator('.specimen')).toHaveCount(0);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        if (restore && input === json) await page.reload();
      }
    });
  }
}

test('A1 收合與展開以相同條件生成，種子可用 Enter 重現', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  const seed = page.getByLabel('Seed', { exact: true });
  const generate = page.getByRole('button', { name: 'Generate', exact: true });
  await expect(page.getByLabel('Candidates', { exact: true })).toBeHidden();
  await expect(page.getByLabel('Harmony')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Browse style references' })).toBeVisible();
  await generate.click();
  await expect(page.getByRole('button', { name: /Preview palette/ })).toHaveCount(12);
  await page.getByText('Advanced generation').click();
  await expect(page.getByLabel('Candidates', { exact: true })).toHaveValue('512');
  await expect(page.getByLabel('Harmony')).toHaveValue('any');
  await generate.click();
  await expect(generate).toBeEnabled();
  await seed.fill('manual-42');
  for (let i = 0; i < 2; i++) {
    await seed.press('Enter');
    await expect(generate).toBeEnabled();
  }
  const runs = await exchanges(page);
  expect(runs).toHaveLength(4);
  expect(runs[0].request).toMatchObject({ seed: '20261205', candidates: 512, count: 12, harmony: 'any' });
  expect(runs[1]).toEqual(runs[0]);
  expect(runs[2].request).toMatchObject({ seed: 'manual-42' });
  expect(runs[3]).toEqual(runs[2]);
  await page.getByLabel('Candidates', { exact: true }).fill('1024');
  const harmony = page.getByLabel('Harmony');
  const selected = await harmony.selectOption({ index: 1 });
  await page.locator('.generation-advanced summary').click();
  const summary = page.locator('.active-limits summary');
  await expect(summary).toContainText('Candidates: 1024');
  await expect(summary).not.toContainText('No limits are active.');
  await generate.click();
  await expect(generate).toBeEnabled();
  expect((await exchanges(page)).at(-1)?.request).toMatchObject({ candidates: 1024, harmony: selected[0] });
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(seed).toHaveValue('20261205');
  await expect(harmony).toHaveValue('any');
  await expect(page.getByLabel('Candidates', { exact: true })).toHaveValue('512');
});

test('A2 收合送出聚焦首錯，修正後接受兩端邊界', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  const advanced = page.locator('.generation-advanced summary');
  const candidates = page.getByLabel('Candidates', { exact: true });
  const results = page.getByLabel('Results', { exact: true });
  const accent = page.getByLabel('Accent HEX');
  const generate = page.getByRole('button', { name: 'Generate', exact: true });
  await advanced.click();
  await accent.fill('#bad');
  for (const value of ['0', '4097']) {
    await candidates.fill(value);
    await advanced.click();
    await generate.click();
    await expect(candidates).toBeFocused();
    await expect(candidates).toHaveAccessibleDescription(/1–4096/);
  }
  await candidates.fill('1');
  await advanced.click();
  await generate.click();
  await expect(accent).toBeFocused();
  await expect(accent).toHaveAccessibleDescription(/#RRGGBB/);
  await expect(page.locator('#hex-rule')).toBeVisible();
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.locator('#hex-rule')).toContainText('請使用');
  await page.getByLabel('介面語言').selectOption('en');
  await accent.fill('#a7b8fa');
  await page.getByLabel('Import lock JSON').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(page.locator('#lock-file-error')).toBeVisible();
  await advanced.click();
  await expect(page.locator('#lock-file-error')).toBeVisible();
  await advanced.click();
  await expect(accent).toHaveValue('#a7b8fa');
  await accent.clear();
  for (const value of ['0', '33']) {
    await results.fill(value);
    await generate.click();
    await expect(results).toBeFocused();
    await expect(results).toHaveAccessibleDescription(/1–32/);
  }
  expect(await exchanges(page)).toHaveLength(0);
  for (const [budget, count] of [[1, 1], [4096, 32]]) {
    await candidates.fill(String(budget));
    await results.fill(String(count));
    await generate.click();
    await expect(generate).toBeEnabled();
    expect((await exchanges(page)).at(-1)?.request).toMatchObject({ candidates: budget, count });
  }
});

test('A3 送出後編輯、取消和失敗保留原批次差異，重試才更新', async ({ page }) => {
  await instrumentWorkers(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const seed = page.getByLabel('Seed', { exact: true });
  const results = page.getByLabel('Results', { exact: true });
  const generate = page.locator('#generate-button');
  const limits = page.locator('.active-limits');
  await hold(page, 'explore');
  await generate.click();
  await expectQueued(page, 'explore', 1);
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  const position = await cancel.boundingBox();
  await expect(cancel).toBeInViewport();
  await seed.fill('second');
  await results.fill('2');
  expect(await cancel.boundingBox()).toEqual(position);
  await release(page, 'explore');
  await expect(page.locator('.specimen')).toHaveCount(12);
  await expect(limits.locator('summary')).toContainText('Pending generation');
  await limits.locator('summary').press('Enter');
  await expect(limits.getByText('Not applied to these palettes yet: Seed, Results')).toBeVisible();
  await seed.fill('20261205');
  await expect(limits).toContainText('Not applied to these palettes yet: Results');
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(limits.locator('summary')).toContainText('待生成');
  await page.getByLabel('結果數').fill('12');
  await expect(limits).not.toContainText('待生成');
  await page.getByLabel('介面語言').selectOption('en');
  await results.fill('2');
  await hold(page, 'explore');
  await generate.click();
  await expectQueued(page, 'explore', 1);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await release(page, 'explore');
  await expect(page.locator('.message')).toContainText('Cancelled');
  await expect(page.locator('.specimen')).toHaveCount(12);
  await expect(limits.locator('summary')).toContainText('Pending generation');
  await failNext(page, 'explore', true);
  await generate.click();
  await expect(page.getByText(/Generation failed/)).toBeVisible();
  await expect(page.locator('.specimen')).toHaveCount(12);
  await expect(limits.locator('summary')).toContainText('Pending generation');
  await failNext(page, 'explore', false);
  await generate.click();
  await expect(page.locator('.specimen')).toHaveCount(2);
  await expect(limits).not.toContainText('Pending generation');
});

test('桌面探索表單的欄位與操作按鈕等高對齊', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const theme = page.getByRole('combobox', { name: 'Theme mode' });
  await theme.selectOption('both');
  const themeBounds = (await theme.boundingBox())!;
  for (const control of [
    page.getByRole('combobox', { name: 'Pairing' }),
    page.getByRole('textbox', { name: 'Seed' }),
    page.getByRole('button', { name: 'Randomize' }),
    page.getByRole('spinbutton', { name: 'Results' }),
    page.getByRole('button', { name: 'Generate' }),
    page.getByRole('button', { name: 'Reset' }),
  ]) {
    const bounds = (await control.boundingBox())!;
    expect(bounds.y).toBeCloseTo(themeBounds.y, 1);
    expect(bounds.height).toBeCloseTo(themeBounds.height, 1);
  }
});

test('點色票即預覽，勾選獨立控制比較', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 1 fixed preview');
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 1', exact: true })).not.toBeChecked();
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  const template = (await page.getByRole('combobox', { name: 'Preview template' }).boundingBox())!;
  const vision = (await page.getByRole('combobox', { name: 'Color vision' }).boundingBox())!;
  const heading = (await page.getByRole('heading', { name: 'Preview', exact: true }).boundingBox())!;
  expect(heading.y + heading.height).toBeGreaterThan(template.y);
  const downloadButton = page.getByRole('button', { name: 'Download preview HTML' });
  const downloadControl = (await downloadButton.boundingBox())!;
  expect(vision.y + vision.height).toBeCloseTo(template.y + template.height, 0);
  expect(downloadControl.y + downloadControl.height).toBeCloseTo(template.y + template.height, 0);
  const download = page.waitForEvent('download');
  await downloadButton.click();
  const html = await readFile(await (await download).path(), 'utf8');
  const frame = page.frameLocator('iframe');
  const paletteColors = await frame.locator('.sample').getAttribute('style');
  expect(paletteColors).toBeTruthy();
  expect(html).toContain(`style="${paletteColors}"`);
  await page.getByRole('checkbox', { name: 'Compare candidate 3', exact: true }).check();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  await page.getByRole('button', { name: 'Compare selected (1)', exact: true }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Fixed comparison preview');
  const compareAction = page.getByRole('button', { name: 'Compare selected (1)', exact: true });
  await page.getByRole('heading', { name: 'Workspace', exact: true }).hover();
  const selectedBackground = await compareAction.evaluate((button) => getComputedStyle(button).backgroundColor);
  await compareAction.hover();
  await expect(compareAction).toHaveCSS('background-color', selectedBackground);
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 3', exact: true })).toBeChecked();
  const list = (await page.locator('.candidate-list').boundingBox())!;
  const panel = (await page.locator('.workspace-panel').boundingBox())!;
  expect(list.x + list.width).toBeLessThanOrEqual(panel.x);
  await page.getByRole('checkbox', { name: 'Compare candidate 3', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Compare selected (0)', exact: true }).click();
  await expect(page.getByText('Check palettes in the list to add them to the comparison.')).toBeVisible();
});

test('手機從預覽返回色票並保留勾選與捲動位置', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Palettes', exact: true }).click();
  const checked = page.getByRole('checkbox', { name: 'Compare candidate 10', exact: true });
  await checked.check();
  const card = page.getByRole('button', { name: 'Preview palette 10', exact: true });
  await card.scrollIntoViewIfNeeded();
  const top = await page.locator('.specimens').evaluate((element) => element.scrollTop);
  expect(top).toBeGreaterThan(0);
  await card.press('Enter');
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 10 fixed preview');
  await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Palettes', exact: true }).click();
  await expect(checked).toBeChecked();
  expect(await page.locator('.specimens').evaluate((element) => element.scrollTop)).toBe(top);
});

test('繁中說明與語言偏好不會重設現有色票', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.locator('iframe')).toBeVisible();
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Compare candidate 3', exact: true }).check();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const englishDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  await page.getByLabel('Token HEX').fill('#ABCDEF');
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW');
  await page.getByText('生成說明', { exact: true }).press('Enter');
  await expect(page.getByText('結果數是最多顯示幾組色票。', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '預覽色票 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('checkbox', { name: '比較候選 3', exact: true })).toBeChecked();
  await expect(page.getByLabel('色彩 HEX')).toHaveValue('#ABCDEF');
  const chineseDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '下載 JSON' }).click();
  expect(await readFile(await (await chineseDownload).path(), 'utf8'))
    .toBe(await readFile(await (await englishDownload).path(), 'utf8'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW');
  await page.getByRole('combobox', { name: '介面語言' }).selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('進階生成收合後保留鎖色，零結果不保留上一批預覽', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('checkbox', { name: 'Compare candidate 1', exact: true }).check();
  await page.getByText('Advanced generation', { exact: true }).press('Enter');
  await page.getByLabel('Background HEX').fill('#000000');
  await page.getByLabel('Accent HEX').fill('#000000');
  const advanced = page.getByText('Advanced generation · Active', { exact: true });
  await advanced.click();
  await expect(page.getByLabel('Accent HEX')).toBeHidden();
  await expect(advanced).toBeVisible();
  await advanced.click();
  await expect(page.getByLabel('Accent HEX')).toHaveValue('#000000');
  await advanced.click();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.locator('.message')).toContainText('0 of 12 palettes found.');
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 1', exact: true })).toHaveCount(0);
});

test('瀏覽器拒絕本機儲存時仍可切換語言', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage unavailable', 'SecurityError'); },
    });
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.getByRole('heading', { name: '配色探索器' })).toBeVisible();
});

test('錯類 JSON 指向專用入口，取消與同檔重試只更新自己的回饋', async ({ page }) => {
  await page.goto('/');
  await openTool(page, 'Import');
  const input = page.getByLabel('Import palette JSON');
  const design = page.getByLabel('Import DESIGN.md');
  await design.setInputFiles({ name: 'empty.md', mimeType: 'text/plain', buffer: Buffer.from('# Empty') });
  await expect(design).toHaveAttribute('aria-invalid', 'true');
  for (const [data, hint] of [
    [{ accent: '#123456' }, 'Advanced generation'], [{ colors: ['#abcdef'] }, 'Dataset'],
    [{ schemaVersion: 1, entries: [] }, 'History'], [{ schemaVersion: 1, modes: { dark: {} } }, 'Projects'],
  ] as const) {
    await input.setInputFiles({ name: 'wrong.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await expect(input).toHaveAccessibleDescription(new RegExp(hint));
    await input.setInputFiles([]);
    await expect(input).toHaveAccessibleDescription(new RegExp(hint));
  }
  await expect(page.locator('.specimen')).toHaveCount(0);
  for (const count of [1, 2]) {
    await input.setInputFiles('examples/explorer/theme-pair.json');
    await expect(page.locator('.specimen')).toHaveCount(count);
    await expect(input).toHaveAttribute('aria-invalid', 'false');
    await expect(design).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toHaveValue('');
  }
});

for (const [tool, label, file, method] of [
  ['Import', 'Import palette JSON', 'examples/explorer/palette.json', 'text'],
  ['Import', 'Import DESIGN.md', 'tests/fixtures/design-markdown/front-matter.md', 'arrayBuffer'],
  ['CSS audit', 'Audit project CSS', 'examples/explorer/site.css', 'arrayBuffer'],
] as const) {
  test(`面板仍開啟時 ${label} 不打斷種子輸入`, async ({ page }) => {
    await page.goto('/');
    await openTool(page, tool);
    await holdRead(page, method);
    await page.getByLabel(label).focus();
    await page.getByLabel(label).setInputFiles(file);
    await page.locator('#seed').fill('typing');
    await releaseRead(page);
    if (method === 'text') await expect(page.locator('.specimen')).toHaveCount(1);
    else await expect(page.getByRole('button', { name: 'Continue review' })).toBeVisible();
    await expect(page.locator('#seed')).toBeFocused();
  });
}

test('暫離時色票照常附加但不移走搜尋焦點', async ({ page }) => {
  await page.goto('/');
  await openTool(page, 'Import');
  await holdRead(page, 'text');
  await page.getByLabel('Import palette JSON').setInputFiles('examples/explorer/palette.json');
  await openTool(page, 'History');
  await page.getByLabel('Search seed').fill('keep');
  await releaseRead(page);
  await expect(page.locator('.specimen')).toHaveCount(1);
  await expect(page.getByLabel('Search seed')).toBeFocused();
});

test('慢速匯入會附加到新一批色票，不使比較勾選失效', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Results').fill('1');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const palette = await readFile(await (await download).path());
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === 'slow-palette.json') {
        await new Promise<void>((resolve) => window.addEventListener('release-palette-import', () => resolve(), { once: true }));
      }
      return read.call(this);
    };
  });
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'slow-palette.json', mimeType: 'application/json', buffer: palette });
  await page.getByLabel('Results').fill('12');
  await page.getByRole('button', { name: 'Generate' }).click();
  const compared = page.getByRole('checkbox', { name: 'Compare candidate 12', exact: true });
  await compared.check();
  await page.evaluate(() => window.dispatchEvent(new Event('release-palette-import')));
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 13 fixed preview');
  await expect(compared).toBeChecked();
});

test('切換語言不關閉已開啟的預覽對話框', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  const preview = page.frameLocator('iframe');
  await preview.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(preview.getByRole('dialog')).toBeVisible();
  await expect(page.locator('.metadata', { hasText: /^正在預覽/ })).toContainText('主色');
});

test('操作單張預覽不會重設先前的雙主題偏好', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Results').fill('1');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const palette = await readFile(await (await download).path());
  await page.getByLabel('Theme mode').selectOption('both');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 1 fixed preview');
  const preview = page.frameLocator('iframe');
  await preview.getByLabel('Preview mode').selectOption('dark');
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'single.json', mimeType: 'application/json', buffer: palette });
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  await preview.getByLabel('Filter tasks').fill('Interface');
  await closeTool(page);
  await page.getByRole('button', { name: 'Preview theme pair 1' }).click();
  await expect(preview.getByLabel('Preview mode')).toHaveValue('dark');
  await expect(preview.locator('[data-preview-mode="dark"]').getByLabel('Filter tasks')).toHaveValue('Interface');
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`從頁首生成後把預覽帶入視線並聚焦（${viewport.width}px）`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await page.getByRole('button', { name: 'Generate' }).click();
    const heading = page.getByRole('heading', { name: 'Preview', exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    const frame = await page.locator('iframe').boundingBox();
    expect(frame!.y).toBeLessThan(viewport.height - 160);
    await expect(page.getByRole('textbox', { name: 'Seed', exact: true })).toHaveValue('20261205');
  });
}

test('取消生成時不移動頁面位置與焦點', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  await hold(page, 'explore');
  await page.getByText('Advanced generation').click();
  await page.getByLabel('Candidates').fill('4096');
  await page.getByLabel('Results').fill('32');
  await page.getByText('Advanced generation').click();
  const before = await page.locator('#generate-button').boundingBox();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expectQueued(page, 'explore', 1);
  await expect(page.locator('.generation-actions')).toContainText('Generating palettes…');
  expect(await page.locator('#generate-button').boundingBox()).toEqual(before);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.message')).toContainText('Cancelled.');
  await release(page, 'explore');
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toHaveCount(0);
});

test('桌面比較四組時最多兩欄，不需橫向捲動', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  for (const index of [1, 2, 3, 4]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (4)', exact: true }).click();
  const previews = page.locator('.previews');
  const [frame, area] = await Promise.all([page.locator('iframe').boundingBox(), previews.boundingBox()]);
  expect(frame!.width).toBeLessThanOrEqual(area!.width + 1);
  expect(await previews.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  const samples = page.frameLocator('iframe').locator('.sample');
  await expect(samples).toHaveCount(4);
  const [first, second, third] = await Promise.all([0, 1, 2].map((index) => samples.nth(index).boundingBox()));
  expect(second!.y).toBe(first!.y);
  expect(third!.y).toBeGreaterThan(first!.y);
  await expect(page.getByText('Scroll sideways to see every compared palette.')).toHaveCount(0);
  const fifth = page.getByLabel('Compare candidate 5', { exact: true });
  await expect(fifth).toBeDisabled();
  const baseline = page.getByRole('combobox', { name: 'Baseline', exact: true });
  await baseline.selectOption({ label: 'Palette 3' });
  await openTool(page, 'History');
  await expect(baseline.locator('option:checked')).toHaveText('Palette 3');
  await expect(page.getByRole('heading', { name: 'Differences from baseline' })).toBeVisible();
  await closeTool(page);
  await page.getByLabel('Compare candidate 2', { exact: true }).uncheck();
  await fifth.check();
  await expect(fifth).toBeChecked();
});

// 沙箱 iframe 的回報是非同步的；斷言「沒有提示」前先讓版面觀察與訊息走完。
const settle = (page: Page) => page.frameLocator('iframe').locator('body')
  .evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100)))));
const scrollFrame = async (page: Page, to: 'top' | 'bottom') => {
  await page.frameLocator('iframe').locator('body')
    .evaluate((body, edge) => scrollTo(0, edge === 'top' ? 0 : body.scrollHeight), to);
  await settle(page);
};
const belowHint = /more compared palettes? below|下方還有/;

for (const height of [900, 700]) {
  test(`捲動提示依 iframe 內尚未到達的組數顯示，捲到底後不再出現（1440×${height}）`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height });
    await page.goto('/');
    await page.getByRole('button', { name: 'Generate' }).click();
    for (const index of [1, 2, 3, 4]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
    await page.getByRole('button', { name: 'Compare selected (4)', exact: true }).click();
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('.sample')).toHaveCount(4);
    await settle(page);
    // iframe 高度隨視窗而定，期望值從實際版面量出，不寫死。
    const unreached = () => frame.locator('body').evaluate(() => [...document.querySelectorAll('.compare > article > h2')]
      .filter((heading) => heading.getBoundingClientRect().top > innerHeight).length);
    const hidden = await unreached();
    if (height === 700) expect(hidden).toBeGreaterThan(0);
    if (hidden === 0) {
      await expect(page.getByText(belowHint)).toHaveCount(0);
      return;
    }
    await expect(page.getByText(`${hidden} more compared palettes below. Scroll inside the comparison to see them.`, { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
    // 欄內名稱隨介面語言重繪 iframe；等新文件回報後才能捲動。
    await expect(frame.locator('p.meta', { hasText: '主色' }).first()).toBeVisible();
    await settle(page);
    await expect(page.getByText(`下方還有 ${hidden} 組比較中的色票，請在比較區內往下捲動。`, { exact: true })).toBeVisible();
    await scrollFrame(page, 'bottom');
    await expect(page.getByText(belowHint)).toHaveCount(0);
    await scrollFrame(page, 'top');
    await expect(page.getByText(belowHint)).toHaveCount(0);
    // 勾選改變會重載 iframe，已到達的紀錄與數字都重新計算。
    await page.getByRole('combobox', { name: '介面語言' }).selectOption('en');
    await page.getByRole('checkbox', { name: 'Compare candidate 4', exact: true }).uncheck();
    await expect(frame.locator('.sample')).toHaveCount(3);
    await settle(page);
    expect(await unreached()).toBe(1);
    await expect(page.getByText('1 more compared palette below. Scroll inside the comparison to see it.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByText(belowHint)).toHaveCount(0);
  });
}

test('主題配對只看淺色時，隱藏的深色欄不讓捲動提示殘留', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('both');
  await page.getByRole('button', { name: 'Generate' }).click();
  for (const index of [1, 2, 3, 4]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (4)', exact: true }).click();
  const frame = page.frameLocator('iframe');
  await expect(page.getByText(belowHint)).toBeVisible();
  await frame.getByLabel('Preview mode').selectOption('light');
  await scrollFrame(page, 'bottom');
  await expect(page.getByText(belowHint)).toHaveCount(0);
});

test('寬螢幕比較兩組時標題都已露出，不顯示捲動提示', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1200 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  for (const index of [1, 2]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (2)', exact: true }).click();
  await expect(page.frameLocator('iframe').locator('.sample')).toHaveCount(2);
  await settle(page);
  await expect(page.getByText(belowHint)).toHaveCount(0);
  // 組數只能是非負整數；其他數值一律不採用。
  await page.frameLocator('iframe').locator('body').evaluate(() => {
    for (const hidden of [1.5, -1, Number.POSITIVE_INFINITY]) parent.postMessage({ type: 'palette-preview-visibility', hidden }, '*');
  });
  await settle(page);
  await expect(page.getByText(belowHint)).toHaveCount(0);
});

test('窄螢幕比較一次一組，不顯示捲動提示', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Palettes', exact: true }).click();
  for (const index of [1, 2, 3, 4]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (4)', exact: true }).click();
  await expect(page.frameLocator('iframe').locator('.sample')).toHaveCount(1);
  // 窄畫面的比較控制項可能把預覽推到視窗外，Chromium 會暫停該 iframe 的動畫回呼。
  await page.locator('iframe').scrollIntoViewIfNeeded();
  await settle(page);
  await expect(page.getByText(belowHint)).toHaveCount(0);
});

test('比較區需要橫向捲動時顯示提示', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  for (const index of [1, 2]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (2)', exact: true }).click();
  await expect(page.getByText('Scroll sideways to see every compared palette.')).toBeVisible();
});

test('手機比較以分段按鈕一次顯示一組，下載仍包含全部勾選', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Palettes', exact: true }).click();
  for (const index of [1, 2, 3]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (3)', exact: true }).click();
  const segments = page.getByRole('group', { name: 'Compared palettes' });
  await expect(segments.getByRole('button')).toHaveCount(3);
  await expect(segments.getByRole('button', { name: 'Palette 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const samples = page.frameLocator('iframe').locator('.sample');
  await expect(samples).toHaveCount(1);
  const firstColors = await samples.getAttribute('style');
  await segments.getByRole('button', { name: 'Palette 3', exact: true }).click();
  await expect(segments.getByRole('button', { name: 'Palette 3', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(samples).toHaveCount(1);
  await expect(samples).not.toHaveAttribute('style', firstColors!);
  await expect(page.getByText(/Minimum selected distance/)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download preview HTML' }).click();
  const html = await readFile(await (await download).path(), 'utf8');
  expect(html.match(/<article data-preview-mode=/g)).toHaveLength(3);
});

// iframe 內每欄標題下的名稱行；上方介面不再重複列出。
const columnNames = (page: Page) => page.frameLocator('iframe').locator('p.meta', { hasText: /accent · Nearest distance \d\.\d{3}/ });

test('比較時名稱收進各欄標題下，上方收成一行讓預覽上移', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  for (const index of [1, 2, 3, 6]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (4)', exact: true }).click();
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: 'Palette 6', exact: true })).toBeAttached();
  await expect(columnNames(page)).toHaveCount(4);
  await expect(page.locator('.preview-summary')).toHaveCount(0);
  await expect(page.locator('.comparison-info')).toHaveText(/^Minimum selected distance \(dark\): \d\.\d{3}/);
  await settle(page);
  const [area, heading] = await Promise.all([page.locator('iframe').boundingBox(),
    page.getByRole('heading', { name: 'Comparison', exact: true }).boundingBox()]);
  // 270.6875 是收斂前同一視窗與勾選量到的標題到 iframe 距離。
  expect(area!.y - heading!.y).toBeLessThan(270.6875 - 80);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download preview HTML' }).click();
  const html = await readFile(await (await download).path(), 'utf8');
  expect(html).toContain('<h2>Palette 6</h2>');
  expect(html).not.toContain('<h2>Palette 4</h2>');
});

test('深淺主題的最小色距在同一行，欄內名稱隨介面語言', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('both');
  await page.getByRole('button', { name: 'Generate' }).click();
  for (const index of [1, 3]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (2)', exact: true }).click();
  await expect(page.locator('.comparison-info')).toHaveCount(1);
  await expect(page.locator('.comparison-info')).toContainText(/\(dark\): \d\.\d{3} · Minimum selected distance \(light\): \d\.\d{3}/);
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Theme pair 3 · Light', exact: true })).toBeAttached();
  await expect(columnNames(page)).toHaveCount(4);
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.frameLocator('iframe').locator('p.meta', { hasText: /主色.*Nearest distance/ })).toHaveCount(4);
});

test('比較只勾一組時，名稱仍顯示在 iframe 內', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (1)', exact: true }).click();
  await expect(columnNames(page)).toHaveCount(1);
  await expect(page.locator('.comparison-info')).toHaveCount(0);
});

test('窄螢幕比較在 iframe 內顯示目前組名稱，下載沿用全部勾選的編號', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Palettes', exact: true }).click();
  for (const index of [2, 6]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (2)', exact: true }).click();
  await expect(columnNames(page)).toHaveCount(1);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download preview HTML' }).click();
  const html = await readFile(await (await download).path(), 'utf8');
  expect(html).toContain('<h2>Palette 2</h2>');
  expect(html).toContain('<h2>Palette 6</h2>');
});

test('單組預覽把名稱與最近色距併入正在預覽那行，iframe 內不重複', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  const previewing = page.locator('.preview-header .metadata');
  await expect(previewing).toHaveText(/^Previewing Palette 2 · [^·]+ · [^·]+ accent · Nearest distance \d\.\d{3}$/);
  await expect(columnNames(page)).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('both');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(previewing).toHaveText(/^Previewing Theme pair 1 · Dark: .+ accent · Nearest distance \d\.\d{3} · Light: .+ accent · Nearest distance \d\.\d{3}$/);
  await expect(columnNames(page)).toHaveCount(0);
  const [heading, template] = await Promise.all([page.getByRole('heading', { name: 'Preview', exact: true }).boundingBox(),
    page.getByRole('combobox', { name: 'Preview template' }).boundingBox()]);
  expect(heading!.y + heading!.height).toBeGreaterThan(template!.y - 40);
  expect(template!.x).toBeGreaterThan(heading!.x + heading!.width);
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(previewing).toHaveText(/^正在預覽 主題配對 1 · 深色：.+主色 · 最近色距 \d\.\d{3} · 淺色：.+主色 · 最近色距 \d\.\d{3}$/);
});

test('中等寬度的單組預覽不因名稱行把 iframe 往下推', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/');
  const heading = page.getByRole('heading', { name: 'Preview', exact: true });
  // 106／133 是名稱併行前（8f5afa7）在同一視窗量到的單組與主題配對距離。
  for (const [mode, name, base] of [['dark', /^Previewing Palette 1 · /, 106], ['both', /^Previewing Theme pair 1 · /, 133]] as const) {
    await page.getByRole('combobox', { name: 'Theme mode' }).selectOption(mode);
    await page.getByRole('button', { name: 'Generate' }).click();
    await expect(page.getByText(name)).toBeVisible();
    const [area, title] = await Promise.all([page.locator('iframe').boundingBox(), heading.boundingBox()]);
    expect(area!.y - title!.y).toBeLessThanOrEqual(base);
  }
});

test('頁尾連到 GitHub 儲存庫，語言切換時一併翻譯', async ({ page }) => {
  await page.goto('/');
  const link = page.getByRole('contentinfo').getByRole('link', { name: 'Source, CLI and examples on GitHub' });
  await expect(link).toHaveAttribute('href', 'https://github.com/carpmhw/PaletteDiverge');
  await expect(link).toHaveAttribute('rel', /noopener/);
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.getByRole('contentinfo').getByRole('link', { name: '原始碼、CLI 與範例（GitHub）' })).toBeVisible();
});

test('匯入鎖色檔取代全部鎖色，生成結果保留檔中角色', async ({ page }) => {
  const references = fileURLToPath(new URL('../../examples/references/', import.meta.url));
  // 從檢查檢視下載第 1 組 JSON，以實際生成的 token 驗證鎖色有送進 Worker。
  const firstTokens = async () => {
    // 上一批的色票仍在畫面上；等生成訊息消失，才不會下載到舊批次。
    await expect(page.getByText('Generating palettes…')).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview palette 1', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect', exact: true }).click();
    const request = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download JSON' }).click();
    return JSON.parse(await readFile(await (await request).path(), 'utf8')).tokens as Record<string, { hex: string }>;
  };
  await page.goto('/');
  await page.getByLabel('Results').fill('3');
  await page.getByText('Advanced generation', { exact: true }).click();
  await page.getByLabel('Import lock JSON').setInputFiles(join(references, 'precise-dark', 'locks.json'));
  const others = page.getByRole('list', { name: 'Other locked roles' });
  await expect(page.getByLabel('Background HEX')).toHaveValue('#08090a');
  await expect(others.getByRole('listitem')).toHaveText([/^surface #141517/, /^borderSubtle #26272b/]);
  await openTool(page, 'Dataset');
  await page.getByLabel('Import color dataset').setInputFiles(join(references, 'precise-dark', 'anchors.json'));
  await page.getByRole('button', { name: 'Use dataset anchors' }).click();
  await expect(page.getByText('Applied dataset:', { exact: false })).toContainText('社群整理的科技產品設計語言圖鑑（強調色）');
  await page.getByRole('button', { name: 'Generate' }).click();
  const locked = await firstTokens();
  expect([locked.background.hex, locked.surface.hex, locked.borderSubtle.hex]).toEqual(['#08090a', '#141517', '#26272b']);

  await page.getByRole('button', { name: 'Remove lock surface' }).click();
  await expect(others.getByRole('listitem')).toHaveText([/^borderSubtle #26272b/]);
  await page.getByLabel('Background HEX').fill('');
  await page.getByRole('button', { name: 'Generate' }).click();
  const unlocked = await firstTokens();
  expect(unlocked.background.hex).not.toBe('#08090a');
  expect(unlocked.surface.hex).not.toBe('#141517');
  expect(unlocked.borderSubtle.hex).toBe('#26272b');

  await page.getByLabel('Import lock JSON').setInputFiles({
    name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"border":"#000000"}'),
  });
  const lockError = page.getByRole('alert').filter({ hasText: 'Lock file must map color roles to HEX values.' });
  const invalidLocks = { name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"border":"#000000"}') };
  await expect(lockError).toBeVisible();
  await expect(others.getByRole('listitem')).toHaveText([/^borderSubtle #26272b/]);
  // 錯誤只描述上一次匯入；使用者改用手動欄位或移除角色後就不再適用。
  await page.getByRole('button', { name: 'Remove lock borderSubtle' }).click();
  await expect(lockError).toBeHidden();
  await page.getByLabel('Import lock JSON').setInputFiles(invalidLocks);
  await expect(lockError).toBeVisible();
  await page.getByLabel('Accent HEX').fill('#635bff');
  await expect(lockError).toBeHidden();

  await page.getByLabel('Import lock JSON').setInputFiles(join(references, 'fintech-grid', 'locks.json'));
  await expect(others.getByRole('listitem')).toHaveText([/^surface #ffffff/, /^borderSubtle #e3e8ee/]);
  await expect(page.getByLabel('Background HEX')).toHaveValue('#f6f9fc');
  await expect(page.getByLabel('Accent HEX')).toHaveValue('#635bff');

  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(others).toHaveCount(0);
  await expect(page.getByText('Advanced generation', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Background HEX')).toHaveValue('');
});

test('鎖定背景與主題模式不符時提示切換模式', async ({ page }) => {
  const references = fileURLToPath(new URL('../../examples/references/', import.meta.url));
  await page.goto('/');
  await page.getByText('Advanced generation', { exact: true }).click();
  const theme = page.getByRole('combobox', { name: 'Theme mode' });
  const lightHint = page.getByText('The locked background is light. Switch the theme mode to Light before generating.');
  const darkHint = page.getByText('The locked background is dark. Switch the theme mode to Dark before generating.');
  const bothHint = page.getByText('A locked background applies to both themes, so one side cannot pass. Use a single theme mode.');
  await page.getByLabel('Import lock JSON').setInputFiles(join(references, 'fintech-grid', 'locks.json'));
  await expect(lightHint).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'The locked background is light.' })).toBeVisible();
  await expect(page.getByLabel('Background HEX')).toHaveAccessibleDescription(/switch the theme mode to Light/i);
  // 收合進階生成後仍要看得到模式不符，否則提示形同隱藏。
  await page.getByText('Advanced generation · Active · Theme mode mismatch', { exact: true }).click();
  await expect(page.getByLabel('Background HEX')).toBeHidden();
  await theme.selectOption('light');
  await expect(page.getByText('Advanced generation · Active', { exact: true })).toBeVisible();
  await page.getByText('Advanced generation · Active', { exact: true }).click();
  await expect(lightHint).toBeHidden();
  await theme.selectOption('both');
  await expect(bothHint).toBeVisible();
  await theme.selectOption('light');
  await page.getByLabel('Background HEX').fill('#08090a');
  await expect(darkHint).toBeVisible();
  await page.getByLabel('Background HEX').fill('#0809');
  await expect(darkHint).toBeHidden();
  await page.getByLabel('Background HEX').fill('');
  await expect(darkHint).toBeHidden();
  await expect(bothHint).toBeHidden();
});
