import { closeTool, openTool } from './explorer-tools.ts';
import { holdRead, releaseRead } from './file-read.ts';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { readProjectCss } from '../../packages/palette-schema/src/project-css.ts';
import type { AuditReport } from '../../packages/palette-schema/src/project-audit.ts';
import { exchanges, expectQueued, failNext, hold, instrumentWorkers, release } from './worker-probe.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const siteCss = `${repo}examples/explorer/site.css`;

test('健檢暫離後不搶焦點，返回才接續審閱', async ({ page }) => {
  await page.goto('/');
  await openTool(page, 'CSS audit');
  await holdRead(page, 'arrayBuffer');
  await page.getByLabel('Audit project CSS').setInputFiles(siteCss);
  await openTool(page, 'History');
  await page.getByLabel('Search seed').fill('keep');
  await releaseRead(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Search seed')).toBeFocused();
  await openTool(page, 'CSS audit');
  await page.getByRole('button', { name: 'Continue review' }).click();
  await expect(page.getByRole('dialog', { name: 'Review project colors' })).toContainText('site.css');
  const source = page.getByLabel('Source (optional)');
  await source.fill('review in progress');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  const resume = page.getByRole('button', { name: 'Continue review' });
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(source).toHaveValue('review in progress');
});
const css = (name: string, buffer: string | Buffer) => ({ name, mimeType: 'text/css', buffer: Buffer.from(buffer) });

// 記錄所有非同源請求並直接中止；健檢流程必須完全不連外。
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

// 展開健檢區並選檔，回傳審閱對話框。
async function openReview(page: Page, file: string | ReturnType<typeof css>) {
  if (!await page.getByLabel('Audit project CSS').isVisible()) await openTool(page, 'CSS audit');
  // 真實操作時選檔欄位已有焦點；setInputFiles 不會聚焦，先補上才能核對關閉後的焦點。
  await page.getByLabel('Audit project CSS').focus();
  await page.getByLabel('Audit project CSS').setInputFiles(file);
  const dialog = page.getByRole('dialog', { name: 'Review project colors' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const setUnknown = (dialog: Locator, mode: string) => dialog.getByRole('group', { name: 'Set unknown modes' }).getByRole('button', { name: mode, exact: true }).click();
const run = (dialog: Locator) => dialog.getByRole('button', { name: 'Run audit' });
const results = (dialog: Locator) => dialog.getByRole('region', { name: 'Audit results', exact: true });

// 以畫面下載的審閱清單執行 CLI，核對兩邊報告。對比值保留原始精度，瀏覽器與 Node 的末位可能不同；其餘內容與順序須逐字相同。
async function expectCliReport(page: Page, dialog: Locator, cssPath: string, status: number) {
  const report = await download(page, dialog.getByRole('button', { name: 'Download report' }));
  const review = test.info().outputPath('review.json');
  await writeFile(review, await download(page, dialog.getByRole('button', { name: 'Download review' })));
  const cli = spawnSync(process.execPath, [`${repo}apps/cli/src/index.ts`, 'audit', cssPath, '--map', review, '--json'], { encoding: 'utf8' });
  expect(cli.status, cli.stderr).toBe(status);
  const settle = (json: string) => json.replace(/"ratio":([\d.]+)/g, (_, ratio) => `"ratio":${Number(ratio).toFixed(10)}`);
  expect(settle(report)).toBe(settle(cli.stdout));
  return JSON.parse(report) as AuditReport;
}

// 按下載鈕並取回檔案內容。
async function download(page: Page, button: Locator) {
  const pending = page.waitForEvent('download');
  await button.click();
  return readFile(await (await pending).path(), 'utf8');
}

test('審閱後執行，下載的報告與 CLI 相同，全程不連外也不寫入儲存區', async ({ page }) => {
  const external = await isolate(page);
  await page.goto('/');
  const dialog = await openReview(page, siteCss);
  await expect(dialog.getByText('15 color variables · 2 skipped')).toBeVisible();
  await expect(run(dialog)).toBeDisabled();
  await expect(dialog.getByText('Line 3 --background: choose a mode.')).toBeVisible();
  await expect(dialog.getByLabel('Role for line 3 --background in :root')).toHaveValue('background');
  await expect(dialog.getByLabel('Mode for line 17 --background in [data-theme="dark"]')).toHaveValue('dark');
  await dialog.getByText('Skipped sources (2)').click();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Line 12 --overlay' })).toContainText('Color function, calculation or var() with a fallback');
  await setUnknown(dialog, 'Light');

  // 同模式同角色的不同值要先解決，錯誤指出兩個位置。
  await dialog.getByLabel('Role for line 11 --card-tint in :root').selectOption('surface');
  await expect(dialog.getByText('Line 11 --card-tint: conflicts with line 4 --surface.')).toBeVisible();
  await expect(run(dialog)).toBeDisabled();
  await dialog.getByLabel('Role for line 11 --card-tint in :root').selectOption('');
  await dialog.getByLabel('Source (optional)').fill('brand/site.css');
  await dialog.getByLabel('License (optional)').fill('MIT');
  await run(dialog).click();

  await expect(results(dialog).getByRole('heading', { name: 'Audit results' })).toBeFocused();
  await expect(results(dialog).getByText('2 of 14 checked pairs fail. 28 pairs are unverified.')).toBeVisible();
  await expect(results(dialog).getByText(/not a result for the whole site/)).toBeVisible();
  const light = results(dialog).getByRole('region', { name: 'Light', exact: true });
  await expect(light.getByRole('row').filter({ hasText: 'textMuted / background' })).toContainText('3.24');
  await expect(light.getByRole('row').filter({ hasText: 'textMuted / background' })).toContainText('Fail');
  await light.getByText('Similar colors (1)').click();
  await expect(light.getByText(/--surface #f6f7f9 · line 11 --card-tint #f5f7f9/)).toBeVisible();
  await light.getByText('Repeated values (2)').click();
  await expect(light.getByRole('listitem').filter({ hasText: '--brand' }).first()).toContainText('share one definition');
  await dialog.screenshot({ path: test.info().outputPath('audit-results.png') });

  await expectCliReport(page, dialog, siteCss, 3);
  expect(external).toEqual([]);
  expect(await page.evaluate(async () => [JSON.stringify(localStorage), JSON.stringify(sessionStorage), (await indexedDB.databases()).length])).toEqual(['{}', '{}', expect.any(Number)]);
});

test('讀取失敗只顯示原因，保留既有草稿、色票與比較勾選', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Results').fill('2');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('checkbox', { name: 'Compare candidate 1' }).check();
  const dialog = await openReview(page, siteCss);
  await dialog.getByLabel('Mode for line 3 --background in :root').selectOption('both');
  // 關閉（含 Escape）保留草稿，焦點回到選檔欄位。
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Audit project CSS')).toBeFocused();
  for (const [file, message] of [
    [css('large.css', `:root{--a:#112233}${' '.repeat(256 * 1024)}`), 'The CSS file exceeds 256 KiB.'],
    [css('latin.css', Buffer.from([0x3a, 0xff])), 'The CSS file is not valid UTF-8 text.'],
    [css('none.css', ':root {\n  --a: rgb(1 2 3);\n}'), 'No supported color variables were found. Line 2 --a: Color function, calculation or var() with a fallback'],
  ] as const) {
    await page.getByLabel('Audit project CSS').setInputFiles(file);
    await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
    await expect(dialog).toBeHidden();
  }
  await closeTool(page);
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 1' })).toBeChecked();
  await expect(page.getByRole('button', { name: /^Preview palette \d+$/ })).toHaveCount(2);
  await openTool(page, 'CSS audit');
  await page.getByRole('button', { name: 'Continue review' }).click();
  await expect(dialog.getByLabel('Mode for line 3 --background in :root')).toHaveValue('both');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Discard review' }).click();
  await expect(page.getByRole('button', { name: 'Continue review' })).toHaveCount(0);
  await expect(page.getByLabel('Audit project CSS')).toBeFocused();
});

test('取消後忽略晚到的回覆；修改審閱會撤下舊結果；Worker 失敗保留審閱', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  const dialog = await openReview(page, siteCss);
  await setUnknown(dialog, 'Light');
  await hold(page, 'audit');
  await run(dialog).click();
  await expectQueued(page, 'audit', 1);
  await expect(dialog.getByRole('status').filter({ hasText: 'Auditing…' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel audit' }).click();
  await expect(run(dialog)).toBeFocused();
  await release(page, 'audit');
  await expect(dialog.getByRole('status').filter({ hasText: 'Audit cancelled. Your review is unchanged.' })).toBeVisible();
  await expect(results(dialog)).toHaveCount(0);

  await run(dialog).click();
  await expect(results(dialog)).toBeVisible();
  await dialog.getByLabel('Mode for line 5 --text in :root').selectOption('ignore');
  await expect(results(dialog)).toHaveCount(0);
  await failNext(page, 'audit', true);
  await run(dialog).click();
  await expect(dialog.getByRole('alert').filter({ hasText: 'The audit could not run.' })).toBeVisible();
  await expect(dialog.getByLabel('Mode for line 5 --text in :root')).toHaveValue('ignore');
  expect((await exchanges(page)).map(({ kind }) => kind)).toEqual(['audit', 'audit', 'audit']);
});

test('半透明色要求底層與畫布，補上後才判定', async ({ page }) => {
  await page.goto('/');
  const dialog = await openReview(page, css('glass.css', '.dark{--background:#101010cc;--surface:#ffffff20;--text:#ffffff;--badge:#ffffff80}'));
  await run(dialog).click();
  await expect(results(dialog).getByText(/^No color pair could be checked\./)).toBeVisible();
  await results(dialog).getByText(/^Unverified pairs \(/).click();
  await expect(results(dialog).getByText('text / surface (default): missing canvas')).toBeVisible();
  await expect(results(dialog).getByText('Similarity not compared (3)')).toBeVisible();
  await dialog.getByLabel('Dark page canvas').fill('#00000');
  await expect(dialog.getByText('Enter each canvas as an opaque #RRGGBB color, or leave it blank.')).toBeVisible();
  await expect(run(dialog)).toBeDisabled();
  await dialog.getByLabel('Dark page canvas').fill('#000000');
  await dialog.getByLabel('Layer beneath line 1 --badge in .dark').selectOption('surface');
  await run(dialog).click();
  await expect(results(dialog).getByText(/^0 of 2 checked pairs fail\./)).toBeVisible();
  await expect(results(dialog).getByRole('row').filter({ hasText: 'text / surface' })).toContainText('surface → background → canvas');
});

test('半透明主色以指定的底層檢查：白底上看不見的填色列為失敗，並與 CLI 相同', async ({ page }) => {
  const path = test.info().outputPath('fill.css');
  await writeFile(path, '.dark{--background:#ffffff;--surface:#000000;--accent:#ffffff80;--accent-hover:#ffffff80;--on-accent:#000000}');
  await page.goto('/');
  const dialog = await openReview(page, path);
  await dialog.getByLabel('Layer beneath line 1 --accent in .dark').selectOption('background');
  await dialog.getByLabel('Layer beneath line 1 --accent-hover in .dark').selectOption('surfaceRaised');
  await run(dialog).click();
  const fill = results(dialog).getByRole('row').filter({ hasText: 'accent / background' });
  await expect(fill).toHaveCount(1);
  await expect(fill).toContainText('1.00');
  await expect(fill).toContainText('Fail');
  await expect(results(dialog).getByRole('row').filter({ hasText: 'onAccent / accent' })).toContainText('21.00');
  await results(dialog).getByText(/^Unverified pairs \(/).click();
  await expect(results(dialog).getByText('accentHover / surfaceRaised (hover): missing surfaceRaised')).toBeVisible();
  const { summary, sides } = await expectCliReport(page, dialog, path, 3);
  expect(summary).toMatchObject({ failed: 1, unverified: sides.dark!.unverified.length });
});

test('健檢清單只採用 Chromium 也採用的宣告，無效規則不產生虛假的 21:1', async ({ page }) => {
  await page.goto('/');
  // 每個測例都接上一條有效規則；--text 是否生效以瀏覽器的計算值為準。
  const cases = ['.dark,', ',.dark', '.dark,,:root', '.dark, :unknown', '.dark, ::unknown', '.dark, .a:nth-child', '.dark, .card', '.dark, [title="a, :unknown,"]', '.dark, .a:hover::before',
    ':host, .dark', '.dark, .sm\\:x', '.dark /* , */, section > a', '};.dark', '.dark, .1x', '.dark, a >', '.dark, *'];
  for (const selector of cases) {
    const source = `:root{--ok:#010203}\n${selector} {--text:#ffffff}\n.dark{--background:#000000;--copy:var(--text)}`;
    const computed = await page.evaluate((source) => {
      const frame = document.createElement('iframe');
      document.body.append(frame);
      const view = frame.contentDocument!;
      view.documentElement.className = 'dark';
      const style = view.createElement('style');
      style.textContent = source;
      view.head.append(style);
      const read = (name: string) => frame.contentWindow!.getComputedStyle(view.documentElement).getPropertyValue(name).trim();
      const values = { text: read('--text'), copy: read('--copy'), background: read('--background') };
      frame.remove();
      return values;
    }, source);
    const { entries } = readProjectCss(new TextEncoder().encode(source));
    const listed = (name: string) => entries.find((entry) => entry.name === name && entry.scope !== ':root')?.hex ?? '';
    expect({ text: listed('--text'), copy: listed('--copy'), background: listed('--background') }, selector).toEqual(computed);
  }

  // 逐一核對偽類與偽元素名稱：採用的規則瀏覽器也必須採用；標為語法錯誤的，瀏覽器也必須捨棄。
  const names = [...`active active-view-transition any-link autofill buffering checked default defined disabled empty enabled first-child focus focus-visible focus-within fullscreen host hover in-range
    indeterminate invalid last-child link modal muted only-child open optional out-of-range paused picture-in-picture placeholder-shown playing popover-open read-only read-write required root scope seeking
    stalled target user-invalid user-valid valid visited volume-locked -webkit-autofill current past future target-current has-slotted -webkit-full-screen unknown first nth-child not is lang left`.split(/\s+/).map((name) => `:${name}`),
  ...`before after first-line first-letter selection placeholder marker backdrop file-selector-button cue target-text details-content view-transition -webkit-scrollbar
    checkmark picker-icon scroll-marker column search-text spelling-error -moz-selection unknown part slotted`.split(/\s+/).map((name) => `::${name}`), ':selection', ':marker', '[x=a i]', '[x=a s]', '&'];
  const accepted = await page.evaluate((names) => names.map((name) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`.dark, ${name} {--a:#112233}`);
    return sheet.cssRules.length === 1;
  }), names);
  for (const [index, name] of names.entries()) {
    const { entries, skipped } = readProjectCss(new TextEncoder().encode(`:root{--ok:#010203}\n.dark, ${name} {--a:#112233}`));
    if (entries.length > 1) expect(accepted[index], `採用 ${name}`).toBe(true);
    if (skipped[0]?.reason === 'syntax') expect(accepted[index], `語法錯誤 ${name}`).toBe(false);
  }

  // 失效的文字不進入審閱；沒有文字可比對時不會顯示通過。
  const dialog = await openReview(page, css('dropped.css', '.dark, {--text:#ffffff}\n.dark{--background:#000000;--copy:var(--text)}'));
  await expect(dialog.getByText('1 color variables · 3 skipped')).toBeVisible();
  await dialog.getByText('Skipped sources (3)').click();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Line 1 --text' })).toContainText('An invalid selector drops its whole rule');
  await run(dialog).click();
  await expect(results(dialog).getByText(/^No color pair could be checked\./)).toBeVisible();
  await expect(results(dialog).getByText('21.00')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close' }).click();
  // 只有無效規則的檔案說明原因，並保留原本的審閱。
  await page.getByLabel('Audit project CSS').setInputFiles(css('invalid.css', '.dark, :unknown {--text:#ffffff}'));
  await expect(page.getByRole('alert').filter({ hasText: 'No supported color variables were found. Line 1: Invalid or unclosed syntax.' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue review' }).click();
  await expect(dialog.getByLabel('Mode for line 2 --background in .dark')).toHaveValue('dark');
  await expect(results(dialog)).toBeVisible();
});

test('底層互相疊放與 Worker 載入失敗都顯示原因並保留審閱', async ({ page }) => {
  await page.goto('/');
  const dialog = await openReview(page, css('loop.css', '.dark{--background:#10101080;--text:#FFFFFF}'));
  // 原值與正規化後的 HEX 不同時一併列出。
  await expect(dialog.getByRole('row').filter({ hasText: '--text' })).toContainText('#FFFFFF');
  await dialog.getByLabel('Layer beneath line 1 --background in .dark').selectOption('background');
  await run(dialog).click();
  await expect(dialog.getByRole('alert')).toHaveText('Dark: background is layered over itself. Change the layer beneath it.');
  await dialog.getByLabel('Layer beneath line 1 --background in .dark').selectOption('');
  await page.route('**/audit.worker*', (route) => route.abort());
  await run(dialog).click();
  await expect(dialog.getByRole('alert').filter({ hasText: 'The audit could not run.' })).toBeVisible();
  await expect(run(dialog)).toBeFocused();
  await expect(dialog.getByLabel('Mode for line 1 --text in .dark')).toHaveValue('dark');
});

test('接近上限的檔案分頁顯示，可直接跳到待處理的變數', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  const variables = Array.from({ length: 12_000 }, (_, index) => `--v${index}:#${((index * 7919) % 0xffffff).toString(16).padStart(6, '0')};`);
  variables[5_050] = '--text:#ffffff;';
  variables[11_950] = '--ink:#eeeeee;';
  const dialog = await openReview(page, css('large.css', `.dark{\n${variables.join('\n')}\n}`));
  await expect(dialog.locator('tbody tr')).toHaveCount(100);
  await expect(dialog.getByText('Rows 1–100 of 12000')).toBeVisible();
  await expect(dialog.getByText('Line 11952 --ink: conflicts with line 5052 --text.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Go to line 11952' }).click();
  await expect(dialog.getByLabel('Mode for line 11952 --ink in .dark')).toBeFocused();
  await dialog.getByLabel('Mode for line 11952 --ink in .dark').selectOption('ignore');
  await run(dialog).click();
  await expect(results(dialog)).toBeVisible({ timeout: 30_000 });
  await expect(results(dialog).getByText(/more in the downloaded report/).first()).toBeAttached();
});

test('繁中介面在 360px 寬以鍵盤完成健檢，頁面與對話框不橫向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/');
  await page.getByLabel('Language').selectOption('zh-TW');
  await page.getByRole('toolbar').getByRole('button', { name: 'CSS 健檢' }).focus();
  await page.keyboard.press('Enter');
  await page.getByLabel('健檢專案 CSS').focus();
  await page.getByLabel('健檢專案 CSS').setInputFiles(siteCss);
  const dialog = page.getByRole('dialog', { name: '審閱專案顏色' });
  await dialog.getByRole('group', { name: '設定未知模式' }).getByRole('button', { name: '淺色', exact: true }).focus();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: '執行健檢' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('heading', { name: '健檢結果' })).toBeFocused();
  await expect(dialog.getByText('已檢查 14 組色對，2 組未通過；另有 28 組未驗證。')).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  // 介面文字都有翻譯：對話框內不殘留英文句子（識別值與變數名稱除外）。
  const prose = await dialog.locator('p, caption, th[scope="col"], button, legend, h1, h2, h3, h4, summary').allInnerTexts();
  expect(prose.filter((line) => /[a-z]{3,} [a-z]{3,}/i.test(line))).toEqual([]);
  await dialog.screenshot({ path: test.info().outputPath('audit-zh-narrow.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('健檢專案 CSS')).toBeFocused();
});
