import { openTool } from './explorer-tools.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compile } from 'tailwindcss';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { importThemePair } from '../../packages/color-engine/src/index.ts';
import { compareFrameworkCss, exportFrameworkCss } from '../../packages/palette-export/src/index.ts';
import { frameworkMappingDraft } from '../../packages/palette-schema/src/framework-mapping.ts';
import type { Mode, Palette } from '../../packages/palette-schema/src/index.ts';
import { frameworkGaps } from '../fixtures/framework-gaps.ts';
import { expectQueued, hold, instrumentWorkers, release } from './worker-probe.ts';

const require = createRequire(import.meta.url);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const example = (name: string) => `${repo}examples/explorer/${name}`;
const pair = importThemePair(JSON.parse(readFileSync(new URL('../../examples/explorer/theme-pair.json', import.meta.url), 'utf8')));
const both = ['dark', 'light'] as const;

// 以實際的 Tailwind 4 建置最小範例；只在測試中使用框架，產品與離線 bundle 都不引用。
async function build(css: string, classes: string[]) {
  const compiler = await compile(`@import "tailwindcss";\n${css}`, { base: import.meta.dirname, loadStylesheet: async (_, base) => {
    const path = require.resolve('tailwindcss/index.css');
    return { path, base, content: readFileSync(path, 'utf8') };
  } });
  return compiler.build(classes);
}

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;
// 讀取瀏覽器算出的顏色，而不是比對 CSS 字串。
const styles = (page: Page, id: string) => page.locator(`#${id}`).evaluate((element) => {
  const { backgroundColor, color, borderTopColor } = getComputedStyle(element);
  return { backgroundColor, color, borderTopColor };
});
const tokens = (palette: Palette, background: 'surface' | 'accent', text: 'text' | 'onAccent') => ({
  backgroundColor: rgb(palette.tokens[background].hex), color: rgb(palette.tokens[text].hex), borderTopColor: rgb(palette.tokens.borderSubtle.hex),
});

test('Tailwind v4 範例可建置，預設側、切換與巢狀主題都顯示選定的顏色', async ({ page }) => {
  const classes = ['bg-surface', 'text-text', 'border', 'border-border-subtle', 'bg-accent', 'text-on-accent'];
  for (const defaultMode of both) {
    const { css } = exportFrameworkCss(pair, { ...frameworkMappingDraft('tailwind-v4', both), defaultMode });
    const other: Mode = defaultMode === 'dark' ? 'light' : 'dark';
    await page.setContent(`<!doctype html><html><head><style>${await build(css, classes)}</style></head><body>
      <div id="card" class="border border-border-subtle bg-surface text-text">Card</div>
      <button id="button" class="border border-border-subtle bg-accent text-on-accent">Save</button>
      <section data-theme="${other}"><div id="nested" class="border border-border-subtle bg-surface text-text">Nested</div></section></body></html>`);
    expect(await styles(page, 'card')).toEqual(tokens(pair[defaultMode], 'surface', 'text'));
    expect(await styles(page, 'button')).toEqual(tokens(pair[defaultMode], 'accent', 'onAccent'));
    expect(await styles(page, 'nested')).toEqual(tokens(pair[other], 'surface', 'text'));
    for (const mode of [other, defaultMode]) {
      await page.locator('html').evaluate((html, value) => { html.dataset.theme = value; }, mode);
      expect(await styles(page, 'card')).toEqual(tokens(pair[mode], 'surface', 'text'));
    }
  }
});

test('shadcn/ui 範例以 .dark 切換；只輸出深色時淺色保留原值', async ({ page }) => {
  // 取自 shadcn/ui 的 Tailwind v4 主題寫法：語意變數由 @theme inline 轉成工具類。
  const original = { background: '#fefefe', card: '#fafafa', 'card-foreground': '#101010', primary: '#202020', 'primary-foreground': '#f0f0f0', border: '#dddddd' };
  const template = `@custom-variant dark (&:is(.dark *));
    :root { ${Object.entries(original).map(([name, hex]) => `--${name}: ${hex};`).join(' ')} }
    .dark { ${Object.keys(original).map((name) => `--${name}: #333333;`).join(' ')} }
    @theme inline { ${Object.keys(original).map((name) => `--color-${name}: var(--${name});`).join(' ')} }`;
  const classes = ['bg-card', 'text-card-foreground', 'border', 'border-border', 'bg-primary', 'text-primary-foreground'];
  const html = async (css: string) => page.setContent(`<!doctype html><html><head><style>${await build(`${template}\n${css}`, classes)}</style></head><body>
    <div id="card" class="border border-border bg-card text-card-foreground">Card</div>
    <button id="button" class="border border-border bg-primary text-primary-foreground">Save</button></body></html>`);
  const dark = (value: boolean) => page.locator('html').evaluate((element, on) => element.classList.toggle('dark', on), value);

  await html(exportFrameworkCss(pair, frameworkMappingDraft('shadcn', both)).css);
  for (const mode of ['light', 'dark', 'light'] as const) {
    await dark(mode === 'dark');
    expect(await styles(page, 'card')).toEqual(tokens(pair[mode], 'surface', 'text'));
    expect(await styles(page, 'button')).toEqual(tokens(pair[mode], 'accent', 'onAccent'));
  }
  await html(exportFrameworkCss(pair.dark, frameworkMappingDraft('shadcn', both)).css);
  expect(await styles(page, 'card')).toEqual({ backgroundColor: rgb(original.card), color: rgb(original['card-foreground']), borderTopColor: rgb(original.border) });
  await dark(true);
  expect(await styles(page, 'card')).toEqual(tokens(pair.dark, 'surface', 'text'));
});

// 每個樣本都先由瀏覽器證明實際顏色，再核對比對結果；兩者不一致時，複驗就會放行錯色。
test('專用別名：非 inline 時巢狀深色停在淺色主色，inline 才會切換，比對結果與畫面一致', async ({ page }) => {
  const expected = exportFrameworkCss(pair, frameworkMappingDraft('tailwind-v4', both));
  for (const [theme, shown, matched] of [
    ['@theme { --background-color-accent: var(--pd-accent); }', '#4b2bad', false],
    ['@theme inline { --background-color-accent: var(--pd-accent); }', '#9585ff', true],
  ] as const) {
    const css = `${expected.css}${theme}`;
    await page.setContent(`<!doctype html><html><head><style>${await build(css, ['bg-accent', 'text-on-accent'])}</style></head><body>
      <section data-theme="dark"><button id="button" class="bg-accent text-on-accent">Save</button></section></body></html>`);
    expect((await styles(page, 'button')).backgroundColor).toBe(rgb(shown));
    expect(compareFrameworkCss(expected, new TextEncoder().encode(css)).summary.matched).toBe(matched);
  }
  expect([pair.light.tokens.accent.hex, pair.dark.tokens.accent.hex]).toEqual(['#4b2bad', '#9585ff']);
});

test('巢狀主題中的後代覆寫會影響兩種模式，只改主題元素本身則不會，比對結果與畫面一致', async ({ page }) => {
  const expected = exportFrameworkCss(pair, frameworkMappingDraft('tailwind-v4', both));
  for (const [extra, leaks] of [['[data-theme="dark"] .card { --pd-accent: #121212; }', true], ['@layer x { [data-theme="dark"] { --pd-accent: #121212 !important; } }', false]] as const) {
    const css = `${expected.css}${extra}`;
    await page.setContent(`<!doctype html><html data-theme="dark"><head><style>${await build(css, ['bg-accent'])}</style></head><body>
      <section data-theme="light"><div class="card"><button id="button" class="bg-accent">Save</button></div></section></body></html>`);
    expect((await styles(page, 'button')).backgroundColor).toBe(rgb(leaks ? '#121212' : pair.light.tokens.accent.hex));
    const { light } = compareFrameworkCss(expected, new TextEncoder().encode(css)).sides;
    expect(light!.checks.some(({ background }) => background === 'accent')).toBe(!leaks);
  }
});

test('跳脫的變數名稱在瀏覽器中與一般覆寫同效；字串、註解與大小寫不同者無效，比對結果與畫面一致', async ({ page }) => {
  const expected = exportFrameworkCss(pair, frameworkMappingDraft('shadcn', both));
  const own = pair.dark.tokens.accent.hex;
  for (const [extra, shown] of [
    ['--primary: #121212;', '#121212'], ['\\2d -primary: #121212;', '#121212'], ['--pr\\69mary: #121212;', '#121212'], ['--\\70\trimary: #121212;', '#121212'], ['--primar\\79 : #121212;', '#121212'],
    ['\\2d -base: #121212; --primary: var(--b\\61 se);', '#121212'],
    ['/* \\2d -primary: #121212; */', own], ['--note: "\\2d -primary: #121212;";', own], ['\\2d -Primary: #121212;', own], ['--primary\\20 x: #121212;', own],
  ] as const) {
    const css = `${expected.css}.dark { ${extra} }`;
    await page.setContent(`<!doctype html><html class="dark"><head><style>${css} #button { background: var(--primary); }</style></head><body><button id="button">Save</button></body></html>`);
    expect((await styles(page, 'button')).backgroundColor, extra).toBe(rgb(shown));
    const { sides } = compareFrameworkCss(expected, new TextEncoder().encode(css));
    expect(sides.dark!.unresolved.map(({ name }) => name), extra).toEqual(shown === own ? [] : ['--primary']);
  }
});

// 載入範例配對並開啟框架主題審閱。
async function openReview(page: Page) {
  await page.goto('/');
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles(example('theme-pair.json'));
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByRole('button', { name: 'Prepare framework theme' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review framework theme' });
  await expect(dialog).toBeVisible();
  return dialog;
}

// 取得下載檔的檔名與內容。
async function download(page: Page, trigger: () => Promise<void>) {
  const pending = page.waitForEvent('download');
  await trigger();
  const file = await pending;
  return { name: file.suggestedFilename(), content: readFileSync(await file.path(), 'utf8') };
}

test('確認後才能下載；CSS、映射與差異和 CLI 同輸入同輸出，全程不連外', async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const external: string[] = [];
  page.on('request', (request) => { if (!/^(?:blob|data):/.test(request.url()) && !request.url().startsWith(`${origin}/`)) external.push(request.url()); });
  const dialog = await openReview(page);
  for (const [framework, label] of [['tailwind-v4', 'Tailwind CSS v4'], ['shadcn', 'shadcn/ui']] as const) {
    await dialog.getByRole('combobox', { name: /^Framework/ }).selectOption({ label });
    const save = dialog.getByRole('button', { name: 'Download framework CSS' });
    await expect(save).toBeDisabled();
    await dialog.getByLabel('CSS file to compare (optional)').setInputFiles(example('site.css'));
    await expect(dialog.getByRole('region', { name: 'Differences from this file' })).toContainText('This file does not fully match the proposal.');
    await dialog.getByLabel('I reviewed the variables, scopes and gaps above').check();
    const css = await download(page, () => save.click());
    expect(css.name).toBe(`${framework}-theme.css`);
    const mapping = await download(page, () => dialog.getByRole('button', { name: 'Download mapping JSON' }).click());
    const differences = await download(page, () => dialog.getByRole('button', { name: 'Download differences' }).click());
    const map = test.info().outputPath(mapping.name);
    writeFileSync(map, mapping.content);
    const out = test.info().outputPath(`${framework} cli.css`);
    const cli = spawnSync(process.execPath, [`${repo}apps/cli/src/index.ts`, 'export', example('theme-pair.json'), '--format', framework, '--map', map,
      '--baseline', example('site.css'), '--out', out, '--json'], { encoding: 'utf8' });
    expect(cli.status, cli.stderr).toBe(0);
    expect(css.content).toBe(readFileSync(out, 'utf8'));
    expect(JSON.parse(differences.content)).toEqual(JSON.parse(cli.stdout).comparison);
  }
  expect(external).toEqual([]);
});

test('變更設定須重新確認；無效映射與檔案說明原因且沒有下載；套用後的檔案可核對', async ({ page }) => {
  const dialog = await openReview(page);
  const confirm = dialog.getByLabel('I reviewed the variables, scopes and gaps above');
  await confirm.check();
  await dialog.getByLabel('Shown when the site sets no theme').selectOption('dark');
  await expect(confirm).not.toBeChecked();
  await expect(dialog.getByRole('heading', { name: 'Dark :root, [data-theme="dark"]' })).toBeVisible();
  const map = dialog.getByLabel('Framework mapping JSON (optional)');
  const json = (value: unknown) => ({ name: 'map.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
  await map.setInputFiles(json(frameworkMappingDraft('shadcn', ['dark'])));
  await expect(dialog.getByRole('alert').filter({ hasText: 'does not cover light' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Download framework CSS' })).toHaveCount(0);
  await map.setInputFiles(example('mapping.json'));
  await expect(dialog.getByRole('alert').filter({ hasText: 'framework' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Use suggested mapping' }).click();
  // 舊檔案的錯誤一併清除；按鈕消失後焦點仍留在對話框內。
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: /^Framework/ })).toBeFocused();
  await dialog.getByRole('combobox', { name: /^Framework/ }).selectOption('shadcn');

  const compare = dialog.getByLabel('CSS file to compare (optional)');
  const file = (css: string | Buffer) => ({ name: 'globals.css', mimeType: 'text/css', buffer: Buffer.from(css) });
  await compare.setInputFiles(file(Buffer.from([0xff, 0xfe])));
  await expect(dialog.getByText('The CSS file is not valid UTF-8 text.')).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Differences from this file' })).toHaveCount(0);
  const { css } = exportFrameworkCss(pair, frameworkMappingDraft('shadcn', both));
  await compare.setInputFiles(file(css));
  const differences = dialog.getByRole('region', { name: 'Differences from this file' });
  await expect(differences).toContainText('Every proposed variable matches this file.');
  await compare.setInputFiles(file(css.replace(`--primary: ${pair.dark.tokens.accent.hex}`, '--extra: #abcdef;\n  --primary: #123456')));
  await expect(differences).toContainText('1 changed, 0 not in this file, 0 unresolved, 1 only in this file.');
  await differences.getByText('Dark · Changed values (1)').click();
  await expect(differences).toContainText(`#123456 → ${pair.dark.tokens.accent.hex}`);
  await expect(differences.getByText('Dark · Only in this file, kept (1)')).toBeVisible();
});

test('三個覆寫樣本：差異區分側列出檔案中未驗證的色對，JSON 與 CLI 相同', async ({ page }) => {
  const dialog = await openReview(page);
  const differences = dialog.getByRole('region', { name: 'Differences from this file' });
  for (const { framework, css, variable, pair: colors, modes } of frameworkGaps) {
    await dialog.getByRole('combobox', { name: /^Framework/ }).selectOption(framework);
    const path = test.info().outputPath('globals.css');
    writeFileSync(path, `${exportFrameworkCss(pair, frameworkMappingDraft(framework, both)).css}${css}\n`);
    await dialog.getByLabel('CSS file to compare (optional)').setInputFiles(path);
    await expect(differences).toContainText('This file does not fully match the proposal.');
    await expect(differences).toContainText(variable);
    for (const mode of both) {
      const list = differences.locator('details', { hasText: `${mode === 'dark' ? 'Dark' : 'Light'} · Pairs not verified in this file` });
      await expect(list).toHaveCount((modes as readonly string[]).includes(mode) ? 1 : 0);
      if (await list.count()) await expect(list).toContainText(colors);
    }
    await expect(differences.getByText('needs @theme inline with the same variable')).toHaveCount(framework === 'tailwind-v4' ? 1 : 0);
    const { content } = await download(page, () => dialog.getByRole('button', { name: 'Download differences' }).click());
    const cli = spawnSync(process.execPath, [`${repo}apps/cli/src/index.ts`, 'compare-css', path, '--theme', example('theme-pair.json'),
      '--map', example(framework === 'shadcn' ? 'shadcn-mapping.json' : 'tailwind-mapping.json'), '--json'], { encoding: 'utf8' });
    expect(cli.status).toBe(3);
    expect(JSON.parse(content)).toEqual(JSON.parse(cli.stdout));
  }
});

test('審閱期間背景生成換掉色票時，原本的確認自動失效', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles(example('theme-pair.json'));
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await hold(page, 'explore');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expectQueued(page, 'explore', 1);
  await page.getByRole('button', { name: 'Prepare framework theme' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review framework theme' });
  const confirm = dialog.getByLabel('I reviewed the variables, scopes and gaps above');
  await confirm.check();
  await expect(dialog.getByRole('button', { name: 'Download framework CSS' })).toBeEnabled();
  await release(page, 'explore');
  await expect(confirm).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Download framework CSS' })).toBeDisabled();
});

test('繁中介面在 360px 寬以鍵盤完成；Esc 取消後焦點回到按鈕，色票不變也不保留確認', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.addInitScript(() => localStorage.setItem('palettediverge-locale', 'zh-TW'));
  await page.goto('/');
  await page.getByLabel('匯入色票 JSON').setInputFiles(example('theme-pair.json'));
  await page.getByRole('button', { name: '檢查', exact: true }).click();
  const opener = page.getByRole('button', { name: '準備框架主題' });
  const preview = await page.locator('iframe').first().getAttribute('srcdoc');
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '審閱框架主題' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox', { name: /^框架/ }).focus();
  await page.keyboard.press('s');
  await expect(dialog.getByRole('heading', { name: '深色 .dark' })).toBeVisible();
  await dialog.getByLabel('要比對的 CSS 檔（選填）').setInputFiles(example('site.css'));
  await expect(dialog.getByRole('region', { name: '與此檔案的差異' })).toBeVisible();
  // 未驗證清單以鍵盤展開，焦點留在原處。
  const unverified = dialog.locator('summary', { hasText: '深色・檔案中未驗證的色對' });
  await unverified.focus();
  await page.keyboard.press('Enter');
  await expect(unverified).toBeFocused();
  await expect(dialog.locator('details[open]', { hasText: '深色・檔案中未驗證的色對' }).getByRole('listitem').first()).toBeVisible();
  await dialog.getByLabel('我已審閱上方的變數、作用域與缺漏').focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: '下載框架 CSS' })).toBeFocused();
  const overflow = await page.evaluate(() => [document.documentElement, document.querySelector('dialog[open]')!].map((element) => element.scrollWidth - element.clientWidth));
  expect(overflow).toEqual([0, 0]);
  const prose = (await dialog.innerText()).split('\n').filter((line) => line !== 'Tailwind CSS v4' && /[a-z]{3,} [a-z]{3,}/i.test(line));
  expect(prose).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('framework-360.png') });
  const downloads: unknown[] = [];
  page.on('download', (item) => downloads.push(item));
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await page.locator('iframe').first().getAttribute('srcdoc')).toBe(preview);
  expect(downloads).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(dialog.getByLabel('我已審閱上方的變數、作用域與缺漏')).not.toBeChecked();
});
