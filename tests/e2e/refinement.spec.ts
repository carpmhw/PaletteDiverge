import { closeTool, openMore, openTool } from './explorer-tools.ts';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  buildPalette, canonicalJson, compareThemes, explore, exploreThemes, formatRatio, refinePalette,
} from '../../packages/color-engine/src/index.ts';
import type { ComparedSide, RefinementOutcome } from '../../packages/color-engine/src/index.ts';
import { tokenFromHex } from '../../packages/color-engine/src/generation.ts';
import { tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { Palette, ThemePair } from '../../packages/palette-schema/src/index.ts';
import { parseRefinementRequest, refinementGroups, refinementTextRoles } from '../../packages/palette-schema/src/refinement.ts';
import { exchanges, expectQueued, failNext, hold, instrumentWorkers, release } from './worker-probe.ts';

const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
const palettes = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205' }).palettes);
const workspace = (page: Page) => page.getByRole('region', { name: 'Refine colors' });
const drafts = (page: Page) => page.getByRole('list', { name: 'Drafts' }).locator(':scope > li');
const preview = (page: Page) => workspace(page).getByRole('button', { name: 'Preview changes' });
const add = (page: Page, rank = 1) => page.getByRole('button', { name: `Add draft ${rank} as a new candidate` });
const replies = async (page: Page) => (await exchanges(page)).filter(({ kind, response }) => kind === 'refinement' && response);

// 生成預設批次、勾選兩組比較，再由指定色票進入精修。
async function openRefinement(page: Page, number = 3) {
  await instrumentWorkers(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  for (const index of [2, 5]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: `Preview palette ${number}`, exact: true }).click();
  await openMore(page);
  await page.getByRole('button', { name: 'Refine colors' }).click();
  await expect(page.getByRole('heading', { name: 'Refine colors' })).toBeFocused();
}

test('局部重生：草稿與引擎一致，確認後新增候選，撤銷只移除該次新增並還原選取', async ({ page }) => {
  await openRefinement(page);
  // 先接受來源，之後確認新候選不繼承它的決策。
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await page.getByRole('button', { name: 'Accept candidate' }).click();
  await expect(page.getByText('Palette 3 recorded as accepted.')).toBeVisible();
  await openMore(page);
  await page.getByRole('button', { name: 'Refine colors' }).click();
  // 進入時不自動計算，也不改動清單；一般生成與匯入停用。
  expect((await exchanges(page)).filter(({ kind }) => kind === 'refinement')).toEqual([]);
  await expect(page.getByRole('button', { name: 'Generate' })).toBeDisabled();
  await expect(page.getByLabel('Import palette JSON')).toBeDisabled();
  await expect(page.getByRole('group', { name: 'Source' })).toContainText('Palette 3 · Dark');
  await preview(page).click();
  const expected = refinePalette(parseRefinementRequest({ schemaVersion: 1, source: palettes[2], roles: refinementGroups.surfaces, action: { kind: 'regenerate' } }));
  await expect(drafts(page)).toHaveCount(expected.drafts.length);
  const [{ response }] = await replies(page);
  expect(json((response as { outcome: RefinementOutcome }).outcome)).toEqual(json(expected));
  await expect(drafts(page).first()).toContainText('background');
  // 預覽固定原色票與選取草稿並列。
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: 'Current', exact: true })).toBeAttached();
  await page.getByRole('radio', { name: 'Preview draft 2' }).check();
  await expect(frame.getByRole('heading', { name: 'Draft 2', exact: true })).toBeAttached();

  await add(page, 2).click();
  await expect(page.getByText('Refined palette added. The original is unchanged.')).toBeVisible();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 13 fixed preview');
  await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toBeFocused();
  // 新候選不繼承決策；記錄它之後才撤銷，歷史仍保留。
  await expect(page.getByRole('button', { name: 'Accept candidate' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Accept candidate' }).click();
  await expect(page.getByRole('button', { name: 'Accept candidate' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('checkbox', { name: 'Compare candidate 13', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Undo refinement (Palette 13)' }).click();
  await expect(page.getByText('Refinement undone. Saved history is unchanged.')).toBeVisible();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 3 fixed preview');
  await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Preview palette 13', exact: true })).toHaveCount(0);
  for (const index of [2, 5]) await expect(page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: /^Undo refinement/ })).toHaveCount(0);
  await openTool(page, 'History');
  await expect(page.getByText('No matching history entries.')).toHaveCount(0);

  // 再次精修會得到同樣的編號 13；不得沿用已撤銷候選的決策訊息。
  await openMore(page);
  await page.getByRole('button', { name: 'Refine colors' }).click();
  await preview(page).click();
  await add(page, 1).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 13 fixed preview');
  await expect(page.getByRole('button', { name: 'Accept candidate' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Palette 13 recorded as accepted.')).toHaveCount(0);
});

test('撤銷只移除該次新增：之後加入的配對與推薦依據仍對應；新批次清除復原點', async ({ page }) => {
  await openRefinement(page);
  await preview(page).click();
  await add(page).click();
  await page.getByRole('button', { name: 'Preview palette 1', exact: true }).click();
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByRole('button', { name: /^Undo refinement/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Create theme pair from recommendation 1' }).click();
  await page.getByRole('button', { name: 'Undo refinement (Palette 13)' }).click();
  await page.getByRole('button', { name: 'Preview theme pair 13', exact: true }).click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText(/^Recommendation 1 · Similarity/)).toBeVisible();

  await page.getByRole('button', { name: 'Preview palette 3', exact: true }).click();
  await openMore(page);
  await page.getByRole('button', { name: 'Refine colors' }).click();
  await preview(page).click();
  await add(page).click();
  await expect(page.getByRole('button', { name: 'Undo refinement (Palette 14)' })).toBeVisible();
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByRole('button', { name: 'Preview palette 14', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Undo refinement/ })).toHaveCount(0);
});

test('互斥、取消、失敗與晚到回覆：過期草稿不可確認，返回後原批次與歷史不變', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Preview palette 3', exact: true }).click();
  await hold(page, 'explore');
  await page.getByRole('button', { name: 'Generate' }).click();
  await openMore(page);
  await expect(page.getByRole('button', { name: 'Refine colors' })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await release(page, 'explore');
  await openMore(page);
  await page.getByRole('button', { name: 'Refine colors' }).click();

  // 取消後回覆才到：沒有草稿。
  await hold(page, 'refinement');
  await preview(page).click();
  await expectQueued(page, 'refinement', 1);
  // 計算中預覽按鈕仍保有焦點；取消按鈕消失後焦點回到預覽按鈕。
  await expect(preview(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(workspace(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(preview(page)).toBeFocused();
  await release(page, 'refinement');
  await expect.poll(async () => (await replies(page)).length).toBe(1);
  await expect(drafts(page)).toHaveCount(0);

  // 有草稿後改設定：保留畫面但不可確認；改回相同設定才恢復。
  await preview(page).click();
  await expect(add(page)).toBeEnabled();
  await expect(preview(page)).toBeFocused();
  await page.getByText('Backgrounds and surfaces: choose roles').click();
  await page.getByRole('checkbox', { name: 'surfaceHover', exact: true }).uncheck();
  await expect(add(page)).toBeDisabled();
  await expect(page.getByText('Selection or settings changed. Preview the changes again before adding a draft.')).toBeVisible();
  await page.getByRole('checkbox', { name: 'surfaceHover', exact: true }).check();
  await expect(add(page)).toBeEnabled();

  // 新請求失敗：不再顯示舊草稿。
  await failNext(page, 'refinement', true);
  await preview(page).click();
  await expect(page.getByRole('alert')).toContainText('Changes could not be previewed.');
  await expect(add(page)).toHaveCount(0);
  await failNext(page, 'refinement', false);

  // 計算中換專案規則：撤下並忽略晚到回覆。
  await hold(page, 'refinement');
  await preview(page).click();
  await expectQueued(page, 'refinement', 1);
  await openTool(page, 'Projects');
  await page.getByLabel('Project settings JSON').setInputFiles({ name: 'rules.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, modes: { dark: { fixedColors: [{ id: 'logo', hex: '#101010', on: ['background'], minContrast: 3 }] } } })) });
  await expect(page.getByText('Project settings changed. Preview the changes again to check them.')).toBeVisible();
  await release(page, 'refinement');
  await expect.poll(async () => (await replies(page)).length).toBe(4);
  await expect(drafts(page)).toHaveCount(0);

  // 新規則下沒有合格草稿：列出受阻規則，不自動擴大範圍。
  await preview(page).click();
  await expect(page.getByText('No draft passed.', { exact: false })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Failed checks' })).toContainText('fixedColors.logo');

  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(page.getByRole('button', { name: 'Refine colors' })).toBeFocused();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 3 fixed preview');
  await expect(page.getByRole('button', { name: 'Preview palette 13', exact: true })).toHaveCount(0);
  await openTool(page, 'History');
  await expect(page.getByText('No matching history entries.')).toBeVisible();
});

test('微調與鎖定：沒有可動角色或增量時說明原因；結果依增量計算，鎖定角色不變', async ({ page }) => {
  await openRefinement(page);
  await page.getByRole('checkbox', { name: 'Backgrounds and surfaces' }).uncheck();
  await expect(preview(page)).toBeDisabled();
  await expect(page.getByText('Select at least one role.')).toBeVisible();
  await page.getByText('Chart colors: choose roles').click();
  await page.getByRole('checkbox', { name: 'chart1', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Lock role chart1', exact: true }).check();
  await expect(page.getByText('Every selected role is locked. Unlock one or select more.')).toBeVisible();
  await expect(preview(page)).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Chart colors' }).check();
  await page.getByRole('radio', { name: 'Adjust lightness, chroma or warmth' }).check();
  await expect(page.getByText('Move at least one slider.')).toBeVisible();
  await workspace(page).getByRole('slider', { name: 'Lightness' }).fill('0.03');
  await workspace(page).getByRole('slider', { name: 'Cooler to warmer' }).fill('10');
  await preview(page).click();
  const expected = refinePalette(parseRefinementRequest({ schemaVersion: 1, source: palettes[2], roles: refinementGroups.charts, locks: ['chart1'],
    action: { kind: 'adjust', lightness: 0.03, temperature: 10 } }));
  await expect(drafts(page)).toHaveCount(1);
  const [{ response }] = await replies(page);
  expect(json((response as { outcome: RefinementOutcome }).outcome)).toEqual(json(expected));
  await expect(drafts(page).first()).toContainText('Changed roles: 3');
});

test('雙主題只修正指定側的文字，另一側原樣保留；未涉及的失敗列為未解決', async ({ page }) => {
  await page.goto('/');
  const [source] = (json(exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 })) as { pairs: ThemePair[] }).pairs;
  const paint = (palette: Palette, role: 'text' | 'link', hex: string) => json(buildPalette(palette, { ...palette.tokens, [role]: tokenFromHex(hex) }));
  const pair = { ...source, dark: paint(source.dark, 'link', '#dddddd'), light: paint(source.light, 'text', '#999999') };
  // 深側連結改成淺灰仍合格；淺側文字改灰後不足。另把深側文字改成不足，確認另一側的失敗也會列出。
  pair.dark = paint(pair.dark, 'text', '#555555');
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'pair.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pair)) });
  await openMore(page);
  await page.getByRole('button', { name: 'Refine colors' }).click();
  // 自訂的種子在切換主題時保留。
  await workspace(page).getByRole('textbox', { name: 'Seed' }).fill('typed');
  await page.getByRole('combobox', { name: 'Theme to change' }).selectOption('light');
  await expect(workspace(page).getByRole('textbox', { name: 'Seed' })).toHaveValue('typed');
  await page.getByRole('radio', { name: 'Fix text contrast' }).check();
  await expect(page.getByRole('checkbox', { name: 'surface', exact: true })).toHaveCount(0);
  await preview(page).click();
  const { drafts: [fixed], report } = refinePalette(parseRefinementRequest({ schemaVersion: 1, source: pair, target: 'light', roles: refinementTextRoles, action: { kind: 'repair-text' } }));
  expect(report.drafts[0].changed).toEqual(['text']);
  await expect(drafts(page)).toHaveCount(1);
  await expect(page.getByRole('group', { name: 'Still failing outside this change' })).toContainText('Dark');
  await expect(page.getByRole('group', { name: 'Still failing outside this change' })).toContainText('text / background');
  await add(page).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 2 fixed preview');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const chunks = await (await (await download).createReadStream()).toArray();
  const exported = JSON.parse(Buffer.concat(chunks).toString()) as ThemePair;
  expect(exported).toEqual(json(fixed));
  expect(exported.dark.tokens).toEqual(pair.dark.tokens);
});

test('比較基準：切換基準更新摘要，數值與引擎一致；晚勾選的較前候選不會悄悄換掉基準', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  const check = (index: number) => page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true });
  await check(3).check();
  await page.getByRole('button', { name: 'Compare selected (1)', exact: true }).click();
  const differences = page.getByRole('region', { name: 'Differences from baseline' });
  await expect(differences).toHaveCount(0);
  await check(1).check();
  await check(6).check();
  const baseline = differences.getByRole('combobox', { name: 'Baseline' });
  await expect(baseline.locator('option:checked')).toHaveText('Palette 3');

  // 逐項核對摘要取自實測值。
  const expectSummary = async (from: number, to: number) => {
    const [side] = compareThemes(palettes[from - 1], palettes[to - 1]) as ComparedSide[];
    const entry = differences.getByRole('article', { name: `Palette ${to} compared with palette ${from}` });
    await expect(entry).toContainText(`Changed roles: ${side.summary.changed.length} of ${tokenRoles.length}`);
    const { before, after } = side.summary.lowestText!;
    await expect(entry).toContainText(`Lowest text contrast: ${formatRatio(before.ratio)}:1 (${before.foreground} / ${before.background}`);
    await expect(entry).toContainText(`→ ${formatRatio(after.ratio)}:1 (${after.foreground} / ${after.background}`);
    await entry.getByText('Measured differences').click();
    const row = entry.getByRole('region', { name: 'Color changes by role' }).getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'accent', exact: true }) });
    const accent = side.roles.find(({ role }) => role === 'accent')!;
    await expect(row).toContainText(accent.before!);
    await expect(row).toContainText(accent.after!);
    await expect(row).toContainText(accent.difference!.color.toFixed(3));
    await expect(entry.getByRole('region', { name: 'Worst contrast by state' }).getByRole('row')).toHaveCount(side.worst.length + 1);
  };
  await expectSummary(3, 1);
  await expectSummary(3, 6);
  await baseline.selectOption({ label: 'Palette 6' });
  await expectSummary(6, 3);
  await expect(differences.getByRole('article')).toHaveCount(2);
});

test('窄畫面以鍵盤移除基準：剩兩組以上改用第一組並告知，不足兩組停止；切換語言與分段保留勾選', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Palettes', exact: true }).click();
  const box = (index: number) => page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true });
  for (const index of [2, 4, 7]) {
    await box(index).focus();
    await page.keyboard.press('Space');
  }
  await box(2).focus();
  await page.keyboard.press('Space');
  await expect(box(2)).toBeFocused();
  await expect(page.getByText('Palette 2 was removed. Palette 4 is now the baseline.')).toBeVisible();
  await page.getByRole('button', { name: 'Compare selected (2)', exact: true }).click();
  const differences = page.getByRole('region', { name: 'Differences from baseline' });
  await expect(differences.getByRole('combobox', { name: 'Baseline' }).locator('option:checked')).toHaveText('Palette 4');
  await page.getByRole('group', { name: 'Compared palettes' }).getByRole('button', { name: 'Palette 7', exact: true }).click();
  await differences.getByRole('combobox', { name: 'Baseline' }).selectOption({ label: 'Palette 7' });
  // 自行切換基準後，先前的移除提示不再成立。
  await expect(page.getByText(/^Palette 2 was removed/)).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  const translated = page.getByRole('region', { name: '與基準的差異' });
  await expect(translated.getByRole('combobox', { name: '比較基準' }).locator('option:checked')).toHaveText('色票 7');
  await expect(translated.getByRole('article', { name: '色票 4 與色票 7 比較' })).toContainText('最低文字對比');
  await expect(page.getByRole('group', { name: '比較中的色票' }).getByRole('button', { name: '色票 7' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.getByRole('combobox', { name: '介面語言' }).selectOption('en');
  await page.getByRole('button', { name: 'Palettes', exact: true }).click();
  await expect(box(4)).toBeChecked();
  await box(7).focus();
  await page.keyboard.press('Space');
  await expect(page.getByText('Palette 7 was removed. Check at least two palettes to compare differences.')).toBeVisible();
  await page.getByRole('button', { name: 'Compare selected (1)', exact: true }).click();
  await expect(differences).toHaveCount(0);
});

test('單一主題與雙主題比較：缺少的一側標為不可比較，不當成沒有差異', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  // 生成完成會取代整份清單；先等到結果再匯入，否則匯入的配對會被新批次蓋掉。
  await page.getByRole('checkbox', { name: 'Compare candidate 12', exact: true }).waitFor();
  const [pair] = (json(exploreThemes({ schemaVersion: 1, mode: 'both', seed: 'other', count: 1 })) as { pairs: ThemePair[] }).pairs;
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'pair.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pair)) });
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 13 fixed preview');
  await closeTool(page);
  for (const index of [1, 13]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected (2)', exact: true }).click();
  const entry = page.getByRole('article', { name: 'Theme pair 13 compared with palette 1' });
  await expect(entry).toContainText('Light: not comparable, Palette 1 has no light side.');
  await expect(entry).toContainText('Changed roles:');
});

test('390px 全程以鍵盤完成精修，不產生橫向捲動', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await openMore(page);
  await page.getByRole('button', { name: 'Refine colors' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Refine colors' })).toBeFocused();
  await preview(page).focus();
  await page.keyboard.press('Enter');
  await expect(drafts(page).first()).toBeVisible();
  // 窄畫面一次一組：先看草稿，再切回目前色票。
  const sample = page.frameLocator('iframe').locator('.sample');
  await expect(sample).toHaveCount(1);
  await expect(sample).not.toHaveAttribute('style', new RegExp(palettes[0].tokens.background.hex));
  const current = page.getByRole('group', { name: 'Draft preview' }).getByRole('button', { name: 'Current' });
  await current.focus();
  await page.keyboard.press('Enter');
  await expect(current).toHaveAttribute('aria-pressed', 'true');
  await expect(sample).toHaveAttribute('style', new RegExp(palettes[0].tokens.background.hex));
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.getByRole('heading', { name: '局部調整' })).toBeVisible();
  await expect(page.getByRole('button', { name: '將草稿 1 加入為新候選' })).toBeEnabled();
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.getByRole('button', { name: '將草稿 1 加入為新候選' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('iframe')).toHaveAttribute('title', '色票 13 預覽');
  await page.getByRole('button', { name: '復原局部調整（色票 13）' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('iframe')).toHaveAttribute('title', '色票 1 預覽');
});
