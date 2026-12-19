import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  buildPalette, canonicalJson, explore, exploreThemes, recommendCounterparts, rejectedFingerprints,
} from '../../packages/color-engine/src/index.ts';
import type { CounterpartOutcome } from '../../packages/color-engine/src/index.ts';
import { tokenFromHex } from '../../packages/color-engine/src/generation.ts';
import type { History, Palette } from '../../packages/palette-schema/src/index.ts';

const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
// 第七組：預設設定（seed 20261205、12 組）的第 7 組深色色票。
const dark7 = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205' }).palettes[6]);
const list = (page: Page) => page.getByRole('list', { name: 'Ranked recommendations' });
const workspace = (page: Page) => page.getByRole('region', { name: /^Recommend a (light|dark) theme$/ });

// 介面排名逐列對照引擎或 CLI 的結果：名次、相似度（一位小數）與新側主色。
async function expectRanking(page: Page, outcome: Pick<CounterpartOutcome, 'pairs' | 'report'>) {
  const target = outcome.report.target;
  await expect(list(page).locator(':scope > li .specimen-caption')).toHaveText(outcome.report.results.map(({ score }, index) =>
    `Recommendation ${index + 1} · Similarity ${score === null ? 'Not scored' : score.toFixed(1)} · Accent ${outcome.pairs[index][target].tokens.accent.hex}`));
}

// 生成預設批次並預覽第七組。
async function openSeventh(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('button', { name: 'Preview palette 7', exact: true }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 7 fixed preview');
}

test('第七組推薦對應淺色：與 CLI 逐欄一致，三種策略、seed 與組數可調，策略不自動切換', async ({ page }) => {
  const path = test.info().outputPath('dark-7.json');
  await writeFile(path, JSON.stringify(dark7));
  const output = test.info().outputPath('cli');
  const run = spawnSync(process.execPath, [cli, 'counterpart', '--from', path, '--out', output, '--json'], { encoding: 'utf8' });
  expect(run.status).toBe(0);
  const fromCli = JSON.parse(run.stdout) as CounterpartOutcome;

  await openSeventh(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByRole('heading', { name: 'Recommend a light theme' })).toBeFocused();
  const kept = page.getByRole('group', { name: 'Kept side' });
  await expect(kept).toContainText('Palette 7 · Dark → Light');
  await expect(kept).toContainText(`Accent ${dark7.tokens.accent.hex} · ID ${dark7.id}`);
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Brand consistent' })).toBeChecked();
  await expect(page.getByRole('textbox', { name: 'Seed' }).last()).toHaveValue('20261205');
  await expectRanking(page, fromCli);

  // 改設定後舊結果不可確認，重新推薦才可用。
  await page.getByRole('radio', { name: 'Similar style extension' }).check();
  await expect(page.getByText('Settings changed. Recommend again before creating a theme pair.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create theme pair from recommendation 1' })).toBeDisabled();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7, strategy: 'similar' }));
  await expect(page.getByRole('button', { name: 'Create theme pair from recommendation 1' })).toBeEnabled();

  // 嚴格策略在第七組零結果：說明原因與失敗色對，仍停在嚴格策略。
  await page.getByRole('radio', { name: 'Keep accent exactly' }).check();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText('0 of 6 light recommendations found.')).toBeVisible();
  await expect(page.getByText('No recommendation passed. Adjust the settings and try again; the strategy is not changed automatically.')).toBeVisible();
  await page.getByText('Technical details').last().click();
  await expect(workspace(page)).toContainText(`Strict keeps accent ${dark7.tokens.accent.hex} unchanged`);
  await expect(page.getByRole('radio', { name: 'Keep accent exactly' })).toBeChecked();
  await expect(list(page)).toHaveCount(0);

  // 換 seed 後新值可見，組數調整後逐欄對照。
  await page.getByRole('radio', { name: 'Brand consistent' }).check();
  await page.getByRole('button', { name: 'Randomize' }).last().click();
  const seed = await page.getByRole('textbox', { name: 'Seed' }).last().inputValue();
  expect(seed).not.toBe('20261205');
  await page.getByRole('spinbutton', { name: 'Results' }).last().fill('3');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText('3 of 3 light recommendations found.')).toBeVisible();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7, seed, count: 3 }));

  // 部分不足：保留合格部分並說明原因，可直接建立。
  await page.getByRole('textbox', { name: 'Seed' }).last().fill('20261205');
  await page.getByRole('spinbutton', { name: 'Results' }).last().fill('32');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  const partial = recommendCounterparts({ schemaVersion: 1, source: dark7, count: 32 });
  expect(partial.pairs.length).toBeLessThan(32);
  await expect(page.getByText(`${partial.pairs.length} of 32 light recommendations found.`)).toBeVisible();
  await expect(page.getByText('Fewer recommendations than requested. The passing ones are kept.')).toBeVisible();
  await expectRanking(page, partial);

  // 前一個請求還在計算時改設定重送：只套用最後一次的結果。
  await page.getByRole('spinbutton', { name: 'Results' }).last().fill('6');
  await page.getByRole('radio', { name: 'Similar style extension' }).check();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await page.getByRole('radio', { name: 'Brand consistent' }).check();
  // 計算可能已經結束；仍在計算時取消它，已終止的 Worker 不得覆蓋之後的結果。
  const cancel = page.getByRole('button', { name: 'Cancel' });
  if (await cancel.isVisible()) await cancel.click();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  await expectRanking(page, fromCli);
  await expect(page.getByText('Settings changed. Recommend again before creating a theme pair.')).toHaveCount(0);

  // 未確認建立前，歷史沒有任何新紀錄。
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await page.getByText('History tools', { exact: true }).click();
  await expect(page.getByText('No matching history entries.')).toBeVisible();
});

test('專案設定與歷史排除只作用於新側；來源不合格、取消與返回不動原批次', async ({ page }) => {
  const profile = test.info().outputPath('light-only.json');
  const integration = { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0.12 } } } };
  await writeFile(profile, JSON.stringify(integration));
  await openSeventh(page);
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(profile);
  await page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Compare candidate 5', exact: true }).check();
  await page.getByRole('button', { name: 'Preview palette 7', exact: true }).click();
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(workspace(page)).toContainText('Project settings applied: light. Uncovered modes are not applicable.');
  await expect(page.getByRole('button', { name: 'Generate' })).toBeDisabled();
  const withProfile = recommendCounterparts({ schemaVersion: 1, source: dark7, integration });
  await expectRanking(page, withProfile);
  await list(page).locator(':scope > li').first().getByText('Why this rank').click();
  await expect(list(page).locator(':scope > li').first().locator('.counterpart-checks > li')).toHaveText([
    'Dark: Required contrast passed · Project checks not applicable · revalidated, not regenerated',
    'Light: Required contrast passed · Project checks passed',
  ]);

  // 建立第一名配對後拒絕它，再推薦並排除已拒絕歷史：只淘汰新側候選。
  await page.getByRole('button', { name: 'Create theme pair from recommendation 1' }).click();
  await expect(page.getByText('Theme pair created from the recommendation. The original batch is unchanged.')).toBeVisible();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 13 fixed preview');
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 5', exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Reject candidate' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Reject candidate' }).click();
  await page.getByRole('button', { name: 'Preview palette 7', exact: true }).click();
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await page.getByRole('checkbox', { name: /^Exclude rejected history/ }).last().check();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  const history: History = { schemaVersion: 1, entries: [{
    id: '00000000-0000-4000-8000-000000000000', createdAt: '2026-12-19T00:00:00.000Z', status: 'rejected', theme: json(withProfile.pairs[0]),
  }] };
  const excluded = recommendCounterparts({ schemaVersion: 1, source: dark7, integration, exclude: rejectedFingerprints(history) });
  expect(excluded.pairs[0].light.id).not.toBe(withProfile.pairs[0].light.id);
  await expectRanking(page, excluded);

  // 取消保留上一輪結果；返回時復原原選取、比較勾選與入口焦點。
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Cancelled. Previous recommendations are still available.')).toBeVisible();
  await expectRanking(page, excluded);
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(page.getByRole('button', { name: 'Recommend matching light theme' })).toBeFocused();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 7 fixed preview');
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Generate' })).toBeEnabled();

  // 編輯成不合格的色值後推薦：以畫面色值重驗並停止，不產生候選。
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.locator('.inspector').first();
  await inspector.getByLabel('Semantic role').selectOption('text');
  await inspector.getByLabel('Token HEX').fill(dark7.tokens.background.hex);
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByRole('alert')).toContainText('The kept palette fails required checks with its current colors.');
  await expect(page.getByRole('alert')).toContainText('text / background');
  await expect(list(page)).toHaveCount(0);
});

test('從歷史、匯入檔、編輯值與配對兩方向啟動，建立的新配對可另行儲存及匯出', async ({ page }) => {
  await openSeventh(page);
  // 已接受與已儲存的歷史各自開啟後推薦：固定側為該筆紀錄。
  await page.getByRole('button', { name: 'Accept candidate' }).click();
  await page.getByRole('button', { name: 'Preview palette 3', exact: true }).click();
  await page.getByRole('button', { name: 'Save candidate' }).click();
  await page.getByText('History tools', { exact: true }).click();
  const dark3 = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205' }).palettes[2]);
  for (const [status, source, number] of [['accepted', dark7, 13], ['saved', dark3, 14]] as const) {
    await page.getByRole('listitem').filter({ hasText: new RegExp(`dark · 20261205 · ${status}`) }).getByRole('button', { name: 'Open' }).click();
    await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
    await expect(page.getByRole('group', { name: 'Kept side' })).toContainText(`Palette ${number} · Dark → Light`);
    await expect(page.getByRole('group', { name: 'Kept side' })).toContainText(source.id);
    await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source }));
    await page.getByRole('button', { name: 'Back to batch' }).click();
  }

  // 匯入 JSON 後再編輯主色：推薦使用畫面當下的色值，不沿用檔案中的舊 ID。
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'seventh.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(dark7)) });
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 15 fixed preview');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.locator('.inspector').first();
  await inspector.getByLabel('Semantic role').selectOption('chart1');
  await inspector.getByLabel('Token HEX').fill('#ff8800');
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
  const edited = buildPalette({ ...dark7, strategy: 'manual' }, { ...dark7.tokens, chart1: tokenFromHex('#ff8800') });
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByRole('group', { name: 'Kept side' })).toContainText(edited.id);
  const editedOutcome = recommendCounterparts({ schemaVersion: 1, source: json(edited) });
  await expectRanking(page, editedOutcome);

  // 比較兩個目標：固定側在前並列，同一模板。
  await page.getByRole('checkbox', { name: 'Compare recommendation 1' }).check();
  await page.getByRole('checkbox', { name: 'Compare recommendation 3' }).check();
  const frame = page.frameLocator('iframe[title="Recommendation preview"]');
  await expect(frame.locator('article h2')).toHaveText(['Kept · Dark', 'Recommendation 1', 'Recommendation 3']);
  await expect(frame.locator('article[data-preview-mode="light"]')).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('counterparts-desktop.png'), fullPage: true });

  // 建立雙主題：新配對可儲存與匯出，決策不複製。
  await page.getByRole('button', { name: 'Create theme pair from recommendation 3' }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 16 fixed preview');
  for (const status of ['Accept candidate', 'Reject candidate', 'Save candidate']) {
    await expect(page.getByRole('button', { name: status })).toHaveAttribute('aria-pressed', 'false');
  }
  await page.getByRole('button', { name: 'Save candidate' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: /Theme pair · 20261205 \/ 20261205 · saved/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText('Recommendation 3 · Similarity')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  expect(exported.pairId).toBe(editedOutcome.pairs[2].pairId);
  // 編輯任一側後撤下推薦分數。
  await page.getByLabel('Inspect theme').selectOption('light');
  await inspector.getByLabel('Semantic role').selectOption('chart2');
  await inspector.getByLabel('Token HEX').fill('#123456');
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
  await expect(page.getByText('A side was edited, so the recommendation score no longer applies.')).toBeVisible();
  await expect(page.getByText('Recommendation 3 · Similarity')).toHaveCount(0);

  // 配對兩方向：保留淺色只推薦深色，保留深色只推薦淺色。
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('both');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('12 of 12 theme pairs found.')).toBeVisible();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 1 fixed preview');
  const paired = exploreThemes({ schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205' });
  if (!('pairs' in paired)) throw new Error('Expected pairs.');
  const [pair] = json(paired.pairs);
  for (const keep of ['light', 'dark'] as const) {
    await page.getByRole('button', { name: keep === 'light' ? 'Keep light, recommend dark' : 'Keep dark, recommend light' }).click();
    await expect(page.getByRole('group', { name: 'Kept side' })).toContainText(`Theme pair 1 · ${keep === 'light' ? 'Light → Dark' : 'Dark → Light'}`);
    await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: pair, keep }));
    await page.getByRole('button', { name: 'Back to batch' }).click();
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 1 fixed preview');
  }
});

test('近中性主色標示改比彩度；窄畫面以鍵盤切換、語言切換不改分數，預覽維持沙箱', async ({ page }) => {
  const neutral = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', locks: { accent: '#fcfdff' } }).palettes[0]) as Palette;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'neutral.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(neutral)) });
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  const outcome = recommendCounterparts({ schemaVersion: 1, source: neutral });
  await expectRanking(page, outcome);
  const first = list(page).locator(':scope > li').first();
  await first.getByText('Why this rank').click();
  await expect(first.getByRole('row', { name: /Accent hue \(near-neutral: chroma compared\)/ })).toBeVisible();
  await expect(first.getByRole('row', { name: /Accent relation/ })).toContainText('Not compared: near-neutral color has no hue');

  // 鍵盤勾選兩組後用分段按鈕切換固定側與目標，焦點可見、文字標示模式。
  await page.getByRole('checkbox', { name: 'Compare recommendation 1' }).focus();
  await page.keyboard.press('Space');
  await page.getByRole('checkbox', { name: 'Compare recommendation 2' }).focus();
  await page.keyboard.press('Space');
  const segments = page.getByRole('group', { name: 'Recommendation preview' });
  await expect(segments.getByRole('button')).toHaveText(['Kept · Dark', 'Recommendation 1', 'Recommendation 2']);
  await segments.getByRole('button', { name: 'Recommendation 2' }).focus();
  await page.keyboard.press('Enter');
  await expect(segments.getByRole('button', { name: 'Recommendation 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(segments.getByRole('button', { name: 'Recommendation 2' })).toBeFocused();
  const frame = page.locator('iframe[title="Recommendation preview"]');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  // 與一般預覽相同：沙箱不含 allow-same-origin，文件不引用外部資源，離線可用。
  expect(await frame.getAttribute('srcdoc')).not.toMatch(/(?:src|href)=["']?https?:|url\(["']?https?:/);
  await expect(page.frameLocator('iframe[title="Recommendation preview"]').locator('.sample')).toHaveAttribute('data-theme', 'light');

  await page.screenshot({ path: test.info().outputPath('counterparts-mobile.png'), fullPage: true });
  // 切換繁中：標示翻譯，名次、分數、勾選與分段選擇都保留。
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.getByRole('heading', { name: '推薦淺色主題' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '比較推薦 2' })).toBeChecked();
  await expect(page.getByRole('group', { name: '推薦預覽' }).getByRole('button', { name: '推薦 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(list(page).or(page.getByRole('list', { name: '推薦排名' })).locator(':scope > li .specimen-caption').first())
    .toHaveText(`推薦 1 · 相似度 ${outcome.report.results[0].score!.toFixed(1)} · 主色 ${outcome.pairs[0].light.tokens.accent.hex}`);
  await page.getByRole('button', { name: '返回原批次' }).click();
  await expect(page.getByRole('button', { name: '推薦對應淺色主題' })).toBeFocused();
});
