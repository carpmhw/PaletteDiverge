import { closeTool, openMore, openTool } from './explorer-tools.ts';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  buildPalette, canonicalJson, explore, exploreThemes, recommendCounterparts, rejectedFingerprints, suggestAccents,
} from '../../packages/color-engine/src/index.ts';
import type { CounterpartOutcome } from '../../packages/color-engine/src/index.ts';
import { tokenFromHex } from '../../packages/color-engine/src/generation.ts';
import type { History, Palette } from '../../packages/palette-schema/src/index.ts';
import { parseCounterpartRequest } from '../../packages/palette-schema/src/counterpart.ts';
import type { CounterpartRequest } from '../../packages/palette-schema/src/counterpart.ts';
import type { CounterpartDiagnostics } from '../../packages/palette-schema/src/counterpart-diagnostics.ts';
import { exchanges, expectQueued, failNext, hold, instrumentWorkers, release } from './worker-probe.ts';

const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
const json = <T,>(value: T): T => JSON.parse(canonicalJson(value));
// 第七組：預設設定（seed 20261205、12 組）的第 7 組深色色票。
const dark7 = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205' }).palettes[6]);
const list = (page: Page) => page.getByRole('list', { name: 'Ranked recommendations' });
const workspace = (page: Page) => page.getByRole('region', { name: /^Recommend a (light|dark) theme$/ });

let cliRuns = 0;
// 取最近一次成功的瀏覽器 Worker 回覆，以它解析後的完整請求（含專案設定與排除資料）執行 CLI，
// 再依 JSON 語意逐欄比較請求、有序配對、完整報告與專案檢查；數值不取整，任何角色色值或尾位差異都會指出欄位。
async function expectCliMatch(page: Page) {
  const latest = (await exchanges(page)).filter(({ kind, response }) => kind === 'counterpart' && response && !('error' in (response as object))).at(-1);
  expect(latest, 'Explorer 沒有成功的推薦回覆').toBeDefined();
  const { request, outcome, diagnostics } = latest!.response as { request: CounterpartRequest; outcome: CounterpartOutcome; diagnostics: CounterpartDiagnostics };
  const directory = test.info().outputPath(`cli-${++cliRuns}`);
  await mkdir(directory, { recursive: true });
  const input = async (name: string, value: unknown) => {
    const path = join(directory, name);
    await writeFile(path, JSON.stringify(value));
    return path;
  };
  const args = [cli, 'counterpart', '--from', await input('source.json', request.source), '--keep', request.keep!, '--strategy', request.strategy!,
    '--seed', request.seed!, '--count', String(request.count), '--candidates', String(request.candidates), '--min-distance', String(request.minDistance),
    ...(request.integration ? ['--integration', await input('integration.json', request.integration)] : []),
    ...(request.exclude ? ['--exclude', await input('exclude.json', request.exclude)] : []),
    '--diagnose', '--out', join(directory, 'out'), '--json'];
  const run = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(outcome.pairs.length < request.count ? 4 : 0);
  const fromCli = JSON.parse(run.stdout) as CounterpartOutcome & { request: CounterpartRequest; counterpartDiagnostics: CounterpartDiagnostics };
  const fields = (value: Pick<typeof fromCli, 'request' | 'pairs' | 'report' | 'diagnostics' | 'integration'>) =>
    json({ request: value.request, pairs: value.pairs, report: value.report, diagnostics: value.diagnostics, integration: value.integration ?? null });
  expect(differences(fields({ request, ...outcome }), fields(fromCli))).toEqual([]);
  expect(differences(json(diagnostics), json(fromCli.counterpartDiagnostics))).toEqual([]);
  return outcome;
}

// 只有推薦報告的相似度分數與特徵量測值（source、target、deviation），以及診斷與替代建議的色差、明度差，是由瀏覽器自行計算的浮點值。
const tolerated = /^\.(?:report\.results\.\d+\.(?:score|features\.\w+\.(?:source|target|deviation))|results\.\d+\.colorDifference|suggestions\.\d+\.(?:colorDifference|lightnessChange))$/;

// 逐欄列出差異路徑：上述報告欄位容許誤差 1e-12（數值小於 1 時為絕對誤差），其餘欄位（含配對內的浮點值）一律須完全相同。
// 容差只因鎖定的 Chromium 與 Node 的 Math.atan2、cbrt、三角、指數與對數函式最後位元不同，接近值相減後的小偏差會放大相對誤差。
function differences(browser: unknown, node: unknown, path = ''): string[] {
  if (typeof browser === 'number' && typeof node === 'number' && tolerated.test(path)) {
    return Math.abs(browser - node) <= 1e-12 * Math.max(Math.abs(browser), Math.abs(node), 1) ? [] : [`${path}: ${browser} ≠ ${node}`];
  }
  if (browser && node && typeof browser === 'object' && typeof node === 'object' && Array.isArray(browser) === Array.isArray(node)) {
    const keys = new Set([...Object.keys(browser), ...Object.keys(node)]);
    return [...keys].flatMap((key) => differences((browser as Record<string, unknown>)[key], (node as Record<string, unknown>)[key], `${path}.${key}`));
  }
  return browser === node ? [] : [`${path}: ${JSON.stringify(browser)} ≠ ${JSON.stringify(node)}`];
}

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
  await instrumentWorkers(page);
  const path = test.info().outputPath('dark-7.json');
  await writeFile(path, JSON.stringify(dark7));
  const output = test.info().outputPath('cli');
  const run = spawnSync(process.execPath, [cli, 'counterpart', '--from', path, '--out', output, '--json'], { encoding: 'utf8' });
  expect(run.status).toBe(0);
  const fromCli = JSON.parse(run.stdout) as CounterpartOutcome;

  await openSeventh(page);
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByRole('heading', { name: 'Recommend a light theme' })).toBeFocused();
  const kept = page.getByRole('group', { name: 'Kept side' });
  await expect(kept).toContainText('Palette 7 · Dark → Light');
  await expect(kept).toContainText(`Accent ${dark7.tokens.accent.hex} · ID ${dark7.id}`);
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Brand consistent' })).toBeChecked();
  await expect(page.getByRole('textbox', { name: 'Seed' }).last()).toHaveValue('20261205');
  await expectRanking(page, fromCli);
  await expectCliMatch(page);

  // 改設定後舊結果不可確認，重新推薦才可用。
  await page.getByRole('radio', { name: 'Similar style extension' }).check();
  await expect(page.getByText('Settings changed. Recommend again before creating a theme pair.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create theme pair from recommendation 1' })).toBeDisabled();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7, strategy: 'similar' }));
  await expectCliMatch(page);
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
  expect((await expectCliMatch(page)).report.strategy).toBe('strict');

  // 換 seed 後新值可見，組數調整後逐欄對照。
  await page.getByRole('radio', { name: 'Brand consistent' }).check();
  await page.getByRole('button', { name: 'Randomize' }).last().click();
  const seed = await page.getByRole('textbox', { name: 'Seed' }).last().inputValue();
  expect(seed).not.toBe('20261205');
  await page.getByRole('spinbutton', { name: 'Results' }).last().fill('3');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText('3 of 3 light recommendations found.')).toBeVisible();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7, seed, count: 3 }));
  await expectCliMatch(page);

  // 部分不足：保留合格部分並說明原因，可直接建立。
  await page.getByRole('textbox', { name: 'Seed' }).last().fill('20261205');
  await page.getByRole('spinbutton', { name: 'Results' }).last().fill('32');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  const partial = recommendCounterparts({ schemaVersion: 1, source: dark7, count: 32 });
  expect(partial.pairs.length).toBeLessThan(32);
  await expect(page.getByText(`${partial.pairs.length} of 32 light recommendations found.`)).toBeVisible();
  await expect(page.getByText('Fewer recommendations than requested. The passing ones are kept.')).toBeVisible();
  await expectRanking(page, partial);
  expect((await expectCliMatch(page)).report.diagnostics.warnings.length).toBeGreaterThan(0);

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
  await openTool(page, 'History');
  await expect(page.getByText('No matching history entries.')).toBeVisible();
});

test('專案設定與歷史排除只作用於新側；來源不合格、取消與返回不動原批次', async ({ page }) => {
  const profile = test.info().outputPath('light-only.json');
  const integration = { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0.12 } } } };
  await writeFile(profile, JSON.stringify(integration));
  await instrumentWorkers(page);
  await openSeventh(page);
  await openTool(page, 'Projects');
  await page.getByLabel('Project settings JSON').setInputFiles(profile);
  await closeTool(page);
  await page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Compare candidate 5', exact: true }).check();
  await page.getByRole('button', { name: 'Preview palette 7', exact: true }).click();
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(workspace(page)).toContainText('Project settings applied: light. Uncovered modes are not applicable.');
  await expect(page.getByRole('button', { name: 'Generate' })).toBeDisabled();
  const withProfile = recommendCounterparts({ schemaVersion: 1, source: dark7, integration });
  await expectRanking(page, withProfile);
  expect((await expectCliMatch(page)).integration).toBeDefined();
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
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await page.getByRole('checkbox', { name: /^Exclude rejected history/ }).last().check();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  const history: History = { schemaVersion: 1, entries: [{
    id: '00000000-0000-4000-8000-000000000000', createdAt: '2026-12-19T00:00:00.000Z', status: 'rejected', theme: json(withProfile.pairs[0]),
  }] };
  const excluded = recommendCounterparts({ schemaVersion: 1, source: dark7, integration, exclude: rejectedFingerprints(history) });
  expect(excluded.pairs[0].light.id).not.toBe(withProfile.pairs[0].light.id);
  await expectRanking(page, excluded);
  await expectCliMatch(page);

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
  const inspector = page.getByRole('region', { name: 'Inspect', exact: true });
  await inspector.getByLabel('Semantic role').selectOption('text');
  await inspector.getByLabel('Token HEX').fill(dark7.tokens.background.hex);
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByRole('alert')).toContainText('The kept palette fails required checks with its current colors.');
  await expect(page.getByRole('alert')).toContainText('text / background');
  await expect(list(page)).toHaveCount(0);
});

const lenient = { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0.12 } } } };
const strict = { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0.001 } } } };
const createFirst = (page: Page) => page.getByRole('button', { name: 'Create theme pair from recommendation 1' });
const settingsNotice = 'Project settings changed. Recommend again to check candidates against them.';

// 以檔案載入專案設定；檔名與內容由呼叫端決定，用來分辨「換檔」與「換內容」。
async function loadSettings(page: Page, name: string, content: string) {
  await page.getByLabel('Project settings JSON').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
}

test('推薦後改變生效的專案設定：撤下舊結果與檢查結論，重新推薦才可建立；內容相同或讀檔失敗不影響', async ({ page }) => {
  await instrumentWorkers(page);
  await openSeventh(page);
  await openTool(page, 'Projects');
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Compare recommendation 1' }).check();

  // 未載入時讀檔失敗：設定仍是「未載入」，原推薦照常可用。
  await loadSettings(page, 'broken.json', '{');
  await expect(page.locator('#project-settings-error')).toBeVisible();
  await expect(page.getByText('No project settings loaded.').first()).toBeVisible();
  await expect(createFirst(page)).toBeEnabled();
  await expect(page.getByRole('checkbox', { name: 'Compare recommendation 1' })).toBeChecked();
  await expect(page.getByText(settingsNotice)).toHaveCount(0);

  // 載入設定：撤下候選、比較與預覽，保留來源與草稿；重新推薦後依新設定檢查。
  await page.getByRole('radio', { name: 'Similar style extension' }).check();
  await page.getByRole('radio', { name: 'Brand consistent' }).check();
  await loadSettings(page, 'lenient.json', JSON.stringify(lenient));
  await expect(page.getByText(settingsNotice)).toBeVisible();
  await expect(list(page)).toHaveCount(0);
  await expect(page.locator('iframe[title="Recommendation preview"]')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Kept side' })).toContainText('Palette 7 · Dark → Light');
  await expect(page.getByRole('radio', { name: 'Brand consistent' })).toBeChecked();
  await expect(page.getByRole('textbox', { name: 'Seed' }).last()).toHaveValue('20261205');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7, integration: lenient }));
  await expectCliMatch(page);
  await expect(page.getByText(settingsNotice)).toHaveCount(0);
  await expect(createFirst(page)).toBeEnabled();

  // 相同內容換檔名、調換鍵序：不算變更。
  await loadSettings(page, 'renamed.json', JSON.stringify({ modes: { light: { maxChroma: { accent: 0.12 } } }, schemaVersion: 1 }));
  await expect(page.getByText('Project settings loaded: light.')).toBeVisible();
  await expect(createFirst(page)).toBeEnabled();
  await expect(page.getByText(settingsNotice)).toHaveCount(0);

  // 換成更嚴格的設定：舊的通過結論與建立操作都撤下，重新推薦為零組仍可重試。
  await list(page).locator(':scope > li').first().getByText('Why this rank').click();
  await expect(list(page).locator(':scope > li').first().locator('.counterpart-checks > li').last()).toHaveText('Light: Required contrast passed · Project checks passed');
  await loadSettings(page, 'strict.json', JSON.stringify(strict));
  await expect(page.getByText(settingsNotice)).toBeVisible();
  await expect(createFirst(page)).toHaveCount(0);
  await expect(page.getByText('Project checks passed')).toHaveCount(0);
  // 窄畫面與繁中同樣提示重新推薦，切回英文後草稿不變。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.getByText('專案設定已變更，請重新推薦，以新設定檢查候選。')).toBeVisible();
  await expect(page.getByRole('button', { name: '推薦', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: '語言' }).selectOption('en');
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole('radio', { name: 'Brand consistent' })).toBeChecked();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText('0 of 6 light recommendations found.')).toBeVisible();
  await expect(list(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recommend', exact: true })).toBeEnabled();
  expect((await expectCliMatch(page)).integration?.diagnostics.light).toMatchObject({ status: 'checked' });

  // 移除設定：零組結果也要撤下，重新推薦回到未套用設定的結果才可建立。
  await page.getByRole('button', { name: 'Remove project settings' }).click();
  await expect(page.getByText(settingsNotice)).toBeVisible();
  await expect(page.getByText('0 of 6 light recommendations found.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7 }));
  await createFirst(page).click();
  await expect(page.getByText('Theme pair created from the recommendation. The original batch is unchanged.')).toBeVisible();
});

test('推薦途中改設定：舊回覆晚到、新請求取消或失敗都不恢復舊結論，原批次與歷史不變', async ({ page }) => {
  await instrumentWorkers(page);
  await openSeventh(page);
  await page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true }).check();
  await page.getByRole('button', { name: 'Preview palette 7', exact: true }).click();
  await openTool(page, 'Projects');
  await loadSettings(page, 'lenient.json', JSON.stringify(lenient));
  await hold(page, 'counterpart');
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expectQueued(page, 'counterpart', 1);
  await openTool(page, 'Dataset');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await openTool(page, 'Projects');

  // 舊設定的回覆在換設定後才到：忽略，不顯示通過結論。
  await loadSettings(page, 'strict.json', JSON.stringify(strict));
  await expect(page.getByText(settingsNotice)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await release(page, 'counterpart');
  await expect.poll(async () => (await exchanges(page)).filter(({ kind, response }) => kind === 'counterpart' && response).length).toBe(1);
  await expect(list(page)).toHaveCount(0);
  await expect(createFirst(page)).toHaveCount(0);
  await expect(page.getByText(settingsNotice)).toBeVisible();

  // 新請求取消後回覆才到：仍沒有結果。
  await hold(page, 'counterpart');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expectQueued(page, 'counterpart', 1);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await release(page, 'counterpart');
  await expect.poll(async () => (await exchanges(page)).filter(({ kind, response }) => kind === 'counterpart' && response).length).toBe(2);
  await expect(list(page)).toHaveCount(0);
  await expect(createFirst(page)).toHaveCount(0);

  // 新請求失敗：顯示失敗，不回到舊設定的結果。
  await failNext(page, 'counterpart', true);
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Recommendation failed.' })).toBeVisible();
  await expect(list(page)).toHaveCount(0);
  await expect(page.getByText('Project checks passed')).toHaveCount(0);
  await failNext(page, 'counterpart', false);

  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 7 fixed preview');
  await closeTool(page);
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 2', exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Preview palette 13', exact: true })).toHaveCount(0);
  await openTool(page, 'History');
  await expect(page.getByText('No matching history entries.')).toBeVisible();
});

test('一般生成與推薦互斥：生成中停用所有推薦入口，完成後用新批次，取消或失敗後原批次可進出', async ({ page }) => {
  await instrumentWorkers(page);
  await openSeventh(page);
  const entry = page.getByRole('button', { name: 'Recommend matching light theme' });
  await openMore(page);
  const explores = async () => (await exchanges(page)).filter(({ kind }) => kind === 'explore').length;
  await page.getByRole('spinbutton', { name: 'Results' }).first().fill('2');

  // 12 組第七組改生成 2 組：回覆暫扣期間，預覽與檢查的入口都停用。
  await hold(page, 'explore');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expectQueued(page, 'explore', 1);
  await openTool(page, 'Import');
  await expect(entry).toBeDisabled();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await openTool(page, 'Dataset');
  await expect(entry).toBeDisabled();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await release(page, 'explore');
  await expect(page.getByRole('button', { name: /^Preview palette \d+$/ })).toHaveCount(2);
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 1 fixed preview');
  await entry.click();
  await expect(page.getByRole('group', { name: 'Kept side' })).toContainText('Palette 1 · Dark → Light');
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(entry).toBeFocused();

  // 取消後原批次仍可進入；推薦中以鍵盤送出生成表單也不會啟動生成，返回後選取與勾選不變。
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Compare candidate 1', exact: true }).check();
  await hold(page, 'explore');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expectQueued(page, 'explore', 1);
  await expect(entry).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await release(page, 'explore');
  await expect(entry).toBeEnabled();
  await entry.click();
  await expect(page.getByRole('group', { name: 'Kept side' })).toContainText('Palette 2 · Dark → Light');
  const before = await explores();
  await page.locator('#seed').press('Enter');
  await expect(page.getByRole('button', { name: 'Generate' })).toBeDisabled();
  expect(await explores()).toBe(before);
  await expect(page.getByText('Generating palettes…')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(entry).toBeFocused();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 1', exact: true })).toBeChecked();

  // 失敗後原批次仍可從檢查檢視進出，返回時回到檢查檢視。
  await failNext(page, 'explore', true);
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Generation failed.' })).toBeVisible();
  await failNext(page, 'explore', false);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await entry.click();
  await expect(page.getByRole('group', { name: 'Kept side' })).toContainText('Palette 2 · Dark → Light');
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(entry).toBeFocused();
  await expect(page.getByRole('button', { name: 'Inspect', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('checkbox', { name: 'Compare candidate 1', exact: true })).toBeChecked();

  // 配對兩側入口同樣在生成中停用。
  await page.getByRole('combobox', { name: 'Theme mode' }).selectOption('both');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 1 fixed preview');
  const sides = [page.getByRole('button', { name: 'Keep dark, recommend light' }), page.getByRole('button', { name: 'Keep light, recommend dark' })];
  await hold(page, 'explore');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expectQueued(page, 'explore', 1);
  for (const side of sides) await expect(side).toBeDisabled();
  await release(page, 'explore');
  for (const side of sides) await expect(side).toBeEnabled();
});

test('從歷史、匯入檔、編輯值與配對兩方向啟動，建立的新配對可另行儲存及匯出', async ({ page }) => {
  await instrumentWorkers(page);
  await openSeventh(page);
  // 已接受與已儲存的歷史各自開啟後推薦：固定側為該筆紀錄。
  await page.getByRole('button', { name: 'Accept candidate' }).click();
  await page.getByRole('button', { name: 'Preview palette 3', exact: true }).click();
  await page.getByRole('button', { name: 'Save candidate' }).click();
  await openTool(page, 'History');
  const dark3 = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205' }).palettes[2]);
  for (const [status, source, number] of [['accepted', dark7, 13], ['saved', dark3, 14]] as const) {
    await page.getByRole('listitem').filter({ hasText: new RegExp(`dark · 20261205 · ${status}`) }).getByRole('button', { name: 'Open' }).click();
    await openMore(page);
    await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
    await expect(page.getByRole('group', { name: 'Kept side' })).toContainText(`Palette ${number} · Dark → Light`);
    await expect(page.getByRole('group', { name: 'Kept side' })).toContainText(source.id);
    await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source }));
    await expectCliMatch(page);
    await page.getByRole('button', { name: 'Back to batch' }).click();
  }

  // 匯入 JSON 後再編輯主色：推薦使用畫面當下的色值，不沿用檔案中的舊 ID。
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'seventh.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(dark7)) });
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 15 fixed preview');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Inspect', exact: true });
  await inspector.getByLabel('Semantic role').selectOption('chart1');
  await inspector.getByLabel('Token HEX').fill('#ff8800');
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
  const edited = buildPalette({ ...dark7, strategy: 'manual' }, { ...dark7.tokens, chart1: tokenFromHex('#ff8800') });
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByRole('group', { name: 'Kept side' })).toContainText(edited.id);
  const editedOutcome = recommendCounterparts({ schemaVersion: 1, source: json(edited) });
  await expectRanking(page, editedOutcome);
  await expectCliMatch(page);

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
  await openTool(page, 'History');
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
    expect((await expectCliMatch(page)).report.keep).toBe(keep);
    await page.getByRole('button', { name: 'Back to batch' }).click();
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Theme pair 1 fixed preview');
  }
});

test('近中性主色標示改比彩度；窄畫面以鍵盤切換、語言切換不改分數，預覽維持沙箱', async ({ page }) => {
  const neutral = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', locks: { accent: '#fcfdff' } }).palettes[0]) as Palette;
  await instrumentWorkers(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'neutral.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(neutral)) });
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  const outcome = recommendCounterparts({ schemaVersion: 1, source: neutral });
  await expectRanking(page, outcome);
  await expectCliMatch(page);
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

const strictRadio = (page: Page) => page.getByRole('radio', { name: 'Keep accent exactly' });
const preflight = (page: Page) => page.getByRole('group', { name: 'Check before sampling' });
const shortfall = (page: Page) => page.getByRole('group', { name: 'Why there are fewer results' });
const adjusted = (page: Page) => page.getByRole('list', { name: 'Adjusted accents' });
const searchAccent = (page: Page) => page.getByRole('button', { name: 'Search nearby accent lightness' });

// 進入第七組的淺色推薦並以嚴格策略取得零結果。
async function openStrictShortfall(page: Page) {
  await openSeventh(page);
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  await strictRadio(page).check();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText('0 of 6 light recommendations found.')).toBeVisible();
}

test('嚴格保色：推薦前先提示固定衝突，零結果列出失敗色對；明確要求才搜尋替代色，建立後標明非嚴格', async ({ page }) => {
  await instrumentWorkers(page);
  await openSeventh(page);
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  await expect(preflight(page)).toHaveCount(0);

  // 選定策略當下就提示，尚未送出新請求；表面標為待取樣。
  const sent = async () => (await exchanges(page)).length;
  const before = await sent();
  await strictRadio(page).check();
  await expect(preflight(page)).toContainText('No solution: fixed conditions conflict. Changing the seed will not help.');
  await expect(preflight(page).getByRole('row', { name: /onAccent #ffffff \/ accent #008cb5/ })).toContainText('3.87:1');
  await expect(preflight(page).getByRole('row', { name: /onAccent #ffffff \/ accent #008cb5/ })).toContainText('Conflict');
  await expect(preflight(page).getByRole('row', { name: /^accent #008cb5 \/ surface/ })).toContainText('To be sampled');
  expect(await sent()).toBe(before);

  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText('0 of 6 light recommendations found.')).toBeVisible();
  await expect(shortfall(page)).toContainText('512 candidates sampled · 0 eligible · 0 returned');
  const row = shortfall(page).getByRole('row', { name: /onAccent \/ accent/ });
  await expect(row).toContainText('512');
  await expect(row).toContainText('#ffffff / #008cb5 · 3.87:1');
  await expect(row).toContainText('4.5:1');
  await expectCliMatch(page);

  // 沒有主動要求前不搜尋；要求後與引擎及 CLI 結果一致，嚴格結果仍為零組。
  expect((await exchanges(page)).filter(({ kind }) => kind === 'accent')).toEqual([]);
  await searchAccent(page).click();
  const expected = suggestAccents(parseCounterpartRequest({ schemaVersion: 1, source: dark7, strategy: 'strict' }));
  await expect(adjusted(page).locator(':scope > li')).toHaveCount(6);
  await expect(adjusted(page).locator(':scope > li').first()).toContainText(`#008cb5 → ${expected.report.suggestions[0].accent}`);
  await expect(adjusted(page).locator(':scope > li').first()).toContainText('OKLab difference 0.037');
  await expect(page.getByText('Not strict results. Nearest accents within the search range.')).toBeVisible();
  await expect(page.getByText('0 of 6 light recommendations found.')).toBeVisible();
  await expect(list(page)).toHaveCount(0);
  const { response } = (await exchanges(page)).filter(({ kind }) => kind === 'accent').at(-1)!;
  const { suggestions } = response as { suggestions: ReturnType<typeof suggestAccents> };
  expect(differences(json(suggestions.report), json(expected.report))).toEqual([]);
  expect(json(suggestions.pairs).map(({ pairId }) => pairId)).toEqual(expected.pairs.map(({ pairId }) => pairId));
  await adjusted(page).locator(':scope > li').first().locator('summary').click();
  await expect(adjusted(page).locator(':scope > li').first().getByRole('row', { name: /onAccent \/ accent default/ })).toContainText('4.51:1');
  await page.screenshot({ path: test.info().outputPath('accent-suggestions-desktop.png'), fullPage: true });

  await page.getByRole('button', { name: 'Create theme pair with adjusted accent 1' }).click();
  await expect(page.getByText('Theme pair created with an adjusted accent. The original batch is unchanged.')).toBeVisible();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText(`Adjusted accent, not strict: #008cb5 → ${expected.report.suggestions[0].accent}`)).toBeVisible();
  // 編輯後不再引用調色依據。
  const inspector = page.getByRole('region', { name: 'Inspect', exact: true });
  await inspector.getByLabel('Semantic role').selectOption('chart2');
  await inspector.getByLabel('Token HEX').fill('#8899aa');
  await inspector.getByRole('button', { name: 'Apply HEX' }).click();
  await expect(page.getByText('Adjusted accent, not strict')).toHaveCount(0);
});

test('可行主色只提示待取樣，不預告結果；品牌一致重試走既有策略並列出色差', async ({ page }) => {
  await instrumentWorkers(page);
  await openStrictShortfall(page);
  await page.getByRole('button', { name: 'Try brand consistent' }).click();
  await expect(page.getByRole('heading', { name: 'Recommend a light theme' })).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Brand consistent' })).toBeChecked();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7 }));
  await expectCliMatch(page);
  await expect(list(page).locator(':scope > li').first()).toContainText(/Accent change from #008cb5: OKLab difference 0\.\d{3}/);
  await expect(preflight(page)).toHaveCount(0);

  const feasible = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', locks: { accent: '#3f6fe6' } }).palettes[0]);
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'feasible.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(feasible)) });
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await strictRadio(page).check();
  await expect(preflight(page)).toContainText('No fixed conflict found. Surfaces are checked by sampling, so results are not guaranteed.');
  await expect(preflight(page).getByText('Conflict', { exact: true })).toHaveCount(0);
});

test('搜尋可取消且不變更策略與結果；設定、seed 或專案限制變更後，舊建議不可建立', async ({ page }) => {
  await instrumentWorkers(page);
  await openStrictShortfall(page);

  // 搜尋中取消：晚到的回覆忽略，策略與零結果不變。
  await hold(page, 'accent');
  await searchAccent(page).click();
  await expectQueued(page, 'accent', 1);
  await page.getByRole('button', { name: 'Cancel search' }).click();
  await expect(searchAccent(page)).toBeFocused();
  await release(page, 'accent');
  await expect(page.getByText('Search cancelled. The strategy and results are unchanged.')).toBeVisible();
  await expect(adjusted(page)).toHaveCount(0);
  await expect(strictRadio(page)).toBeChecked();
  await expect(page.getByText('0 of 6 light recommendations found.')).toBeVisible();

  // 焦點停在取消按鈕時搜尋自然完成，焦點交回搜尋按鈕。
  await hold(page, 'accent');
  await searchAccent(page).click();
  await expectQueued(page, 'accent', 1);
  await page.getByRole('button', { name: 'Cancel search' }).focus();
  await release(page, 'accent');
  await expect(adjusted(page)).toBeVisible();
  await expect(searchAccent(page)).toBeFocused();

  // 搜尋失敗可重試。
  await failNext(page, 'accent', true);
  await searchAccent(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Accent search failed. Try again.' })).toBeVisible();
  await failNext(page, 'accent', false);
  await searchAccent(page).click();
  const create = page.getByRole('button', { name: 'Create theme pair with adjusted accent 1' });
  await expect(create).toBeEnabled();

  // 改 seed 後停用，改回原值才恢復；切換策略同樣停用。
  const seed = page.getByRole('textbox', { name: 'Seed' }).last();
  await seed.fill('other');
  await expect(create).toBeDisabled();
  await expect(searchAccent(page)).toBeDisabled();
  await seed.fill('20261205');
  await expect(create).toBeEnabled();
  await page.getByRole('radio', { name: 'Similar style extension' }).check();
  await expect(create).toBeDisabled();
  await strictRadio(page).check();

  // 專案限制變更：預檢立即反映新規則，舊建議撤下；進行中的搜尋也不得在變更後才出現。
  await openTool(page, 'Projects');
  await loadSettings(page, 'lenient.json', JSON.stringify(lenient));
  await expect(page.getByText(settingsNotice)).toBeVisible();
  await expect(adjusted(page)).toHaveCount(0);
  await expect(preflight(page).getByRole('row', { name: /maxChroma\.accent/ })).toBeVisible();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(shortfall(page)).toBeVisible();
  await hold(page, 'accent');
  await searchAccent(page).click();
  await expectQueued(page, 'accent', 1);
  await page.getByRole('button', { name: 'Remove project settings' }).click();
  await release(page, 'accent');
  await expect(page.getByText(settingsNotice)).toBeVisible();
  await expect(adjusted(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 7 fixed preview');
  await expect(page.getByRole('button', { name: 'Preview palette 13', exact: true })).toHaveCount(0);
});

test('搜尋不到替代色時，只有每個明度都與固定條件衝突才說無解', async ({ page }) => {
  await openStrictShortfall(page);
  await openTool(page, 'Projects');
  const logo = { id: 'logo', on: ['surface'], minContrast: 3 };
  for (const [name, color, message] of [
    ['sampled.json', { ...logo, hex: '#ffffff' }, 'No accent found in this search; a solution may still exist.'],
    ['blocked.json', { ...logo, hex: '#888888', textOn: { color: '#999999', minContrast: 4.5 } },
      'Every lightness of this hue conflicts with a fixed condition. Try brand consistent or review the project settings.'],
  ] as const) {
    await loadSettings(page, name, JSON.stringify({ schemaVersion: 1, modes: { light: { fixedColors: [color] } } }));
    await expect(page.getByText(settingsNotice)).toBeVisible();
    await page.getByRole('button', { name: 'Recommend', exact: true }).click();
    await expect(shortfall(page)).toBeVisible();
    await searchAccent(page).click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(adjusted(page)).toHaveCount(0);
  }
});

test('窄畫面以鍵盤完成嚴格推薦、搜尋與建立；繁中呈現診斷且版面不橫向溢出', async ({ page }) => {
  await instrumentWorkers(page);
  await openSeventh(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  // 方向鍵切到嚴格策略，再以 Enter 送出表單。
  await page.getByRole('radio', { name: 'Brand consistent' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(strictRadio(page)).toBeChecked();
  await expect(preflight(page)).toBeVisible();
  await page.getByRole('button', { name: 'Recommend', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('0 of 6 light recommendations found.')).toBeVisible();
  await searchAccent(page).focus();
  await page.keyboard.press('Enter');
  await expect(adjusted(page).locator(':scope > li')).toHaveCount(6);
  await expect(searchAccent(page)).toBeFocused();

  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await expect(page.getByRole('group', { name: '取樣前檢查' })).toContainText('無解：固定條件互相衝突，更換種子也沒有幫助。');
  await expect(page.getByRole('group', { name: '取樣前檢查' }).getByRole('row', { name: /onAccent #ffffff \/ accent #008cb5/ })).toContainText('衝突');
  await expect(page.getByRole('group', { name: '結果不足的原因' })).toContainText('已取樣 512 個候選 · 合格 0 · 回傳 0');
  await expect(page.getByText('非嚴格結果；以下是搜尋範圍內最接近的主色。')).toBeVisible();
  // 結論欄不必橫向捲動就看得到。
  expect(await page.getByRole('group', { name: '取樣前檢查' }).getByRole('cell', { name: '衝突' }).evaluate((cell) => {
    const region = cell.closest('.table-scroll')!;
    return region.scrollLeft === 0 && cell.getBoundingClientRect().right <= region.getBoundingClientRect().right;
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('accent-suggestions-mobile.png'), fullPage: true });
  const create = page.getByRole('button', { name: '以調整後的主色 1 建立雙主題' });
  await create.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('已用調整後的主色建立雙主題，原批次維持不變。')).toBeVisible();
});

const brandRadio = (page: Page) => page.getByRole('radio', { name: 'Brand consistent' });
const tryBrand = (page: Page) => page.getByRole('button', { name: 'Try brand consistent' });
const adjustedCreate = (page: Page) => page.getByRole('button', { name: 'Create theme pair with adjusted accent 1' });
const staleNotice = 'Settings changed. Recommend again before creating a theme pair.';
const replied = async (page: Page) => (await exchanges(page)).filter(({ kind, response }) => kind === 'counterpart' && response).length;

test('品牌重試取消或失敗：嚴格策略、診斷與替代建議仍可用，晚到的回覆不生效', async ({ page }) => {
  await instrumentWorkers(page);
  await openStrictShortfall(page);
  await searchAccent(page).click();
  await expect(adjustedCreate(page)).toBeEnabled();
  const evidence = await shortfall(page).innerText();

  await hold(page, 'counterpart');
  await tryBrand(page).click();
  await expectQueued(page, 'counterpart', 1);
  // 重試中仍顯示嚴格結果，但不能用它建立配對、重複送出或另外搜尋。
  await expect(strictRadio(page)).toBeChecked();
  await expect(page.getByText('Trying brand consistent…')).toBeVisible();
  await expect(adjustedCreate(page)).toBeDisabled();
  await expect(searchAccent(page)).toBeDisabled();
  await expect(tryBrand(page)).toBeFocused();
  const sent = (await exchanges(page)).length;
  await page.keyboard.press('Enter');
  expect((await exchanges(page)).length).toBe(sent);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(tryBrand(page)).toBeFocused();
  const before = await replied(page);
  await release(page, 'counterpart');
  await expect.poll(() => replied(page)).toBe(before + 1);
  await expect(page.getByText('Brand consistent retry cancelled. The strict result is unchanged.')).toBeVisible();
  await expect(strictRadio(page)).toBeChecked();
  await expect(page.getByText(staleNotice)).toHaveCount(0);
  await expect(list(page)).toHaveCount(0);
  expect(await shortfall(page).innerText()).toBe(evidence);
  await expect(adjustedCreate(page)).toBeEnabled();

  // 失敗同樣保留；可再次搜尋與重試。
  await failNext(page, 'counterpart', true);
  await tryBrand(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Recommendation failed.' })).toBeVisible();
  await expect(strictRadio(page)).toBeChecked();
  await expect(page.getByText(staleNotice)).toHaveCount(0);
  expect(await shortfall(page).innerText()).toBe(evidence);
  await expect(adjustedCreate(page)).toBeEnabled();
  await failNext(page, 'counterpart', false);
  await searchAccent(page).click();
  await expect(page.getByText('Search finished.')).toBeVisible();

  // 正常完成：切到品牌一致、列出新結果與色差、撤下替代建議，未確認前不建立配對。
  await tryBrand(page).click();
  await expectRanking(page, recommendCounterparts({ schemaVersion: 1, source: dark7 }));
  await expect(brandRadio(page)).toBeChecked();
  await expect(page.getByRole('heading', { name: 'Recommend a light theme' })).toBeFocused();
  await expect(list(page).locator(':scope > li').first()).toContainText(/Accent change from #008cb5: OKLab difference 0\.\d{3}/);
  await expect(adjusted(page)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText(staleNotice)).toHaveCount(0);
  await expectCliMatch(page);
  await page.getByRole('button', { name: 'Back to batch' }).click();
  await expect(page.getByRole('button', { name: 'Preview palette 13', exact: true })).toHaveCount(0);
});

test('品牌重試中修改 seed 或專案設定：以使用者的修改為準，不還原也不套用不符的結果', async ({ page }) => {
  await instrumentWorkers(page);
  await openStrictShortfall(page);
  await searchAccent(page).click();
  await expect(adjustedCreate(page)).toBeEnabled();
  const seed = page.getByRole('textbox', { name: 'Seed' }).last();

  // seed 已改：完成的回覆不符目前輸入，不取代嚴格結果，也不能建立；改回原值後原結果仍可用。
  await hold(page, 'counterpart');
  await tryBrand(page).click();
  await expectQueued(page, 'counterpart', 1);
  await seed.fill('other');
  await release(page, 'counterpart');
  await expect(page.getByText('Settings changed during the retry, so its results were not used.')).toBeVisible();
  await expect(seed).toHaveValue('other');
  await expect(seed).toBeFocused();
  await expect(strictRadio(page)).toBeChecked();
  await expect(list(page)).toHaveCount(0);
  await expect(page.getByText(staleNotice)).toBeVisible();
  await expect(adjustedCreate(page)).toBeDisabled();
  await expect(tryBrand(page)).toBeDisabled();
  await seed.fill('20261205');
  await expect(adjustedCreate(page)).toBeEnabled();

  // 等待時自行改選其他策略：以使用者的選擇為準。
  await hold(page, 'counterpart');
  await tryBrand(page).click();
  await expectQueued(page, 'counterpart', 1);
  await page.getByRole('radio', { name: 'Similar style extension' }).check();
  await release(page, 'counterpart');
  await expect(page.getByText('Settings changed during the retry, so its results were not used.')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Similar style extension' })).toBeChecked();
  await expect(list(page)).toHaveCount(0);
  await strictRadio(page).check();
  await expect(adjustedCreate(page)).toBeEnabled();

  // 改 seed 後取消：保留編輯與過期提示。
  await hold(page, 'counterpart');
  await tryBrand(page).click();
  await expectQueued(page, 'counterpart', 1);
  await seed.fill('third');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Recommend a light theme' })).toBeFocused();
  await release(page, 'counterpart');
  await expect(seed).toHaveValue('third');
  await expect(page.getByText(staleNotice)).toBeVisible();
  await expect(adjustedCreate(page)).toBeDisabled();
  await seed.fill('20261205');

  // 專案設定改變：舊結果與建議一律撤下，晚到的回覆與移除設定都不讓它們復活。
  await openTool(page, 'Projects');
  await hold(page, 'counterpart');
  await tryBrand(page).click();
  await expectQueued(page, 'counterpart', 1);
  await loadSettings(page, 'lenient.json', JSON.stringify(lenient));
  await expect(page.getByText(settingsNotice)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  const before = await replied(page);
  await release(page, 'counterpart');
  await expect.poll(() => replied(page)).toBe(before + 1);
  await page.getByRole('button', { name: 'Remove project settings' }).click();
  await expect(strictRadio(page)).toBeChecked();
  for (const gone of [shortfall(page), adjusted(page), list(page)]) await expect(gone).toHaveCount(0);
});

test('品牌重試前讀不到歷史：說明原因並保留嚴格結果', async ({ page }) => {
  await instrumentWorkers(page);
  await openStrictShortfall(page);
  await page.getByRole('checkbox', { name: /^Exclude rejected history/ }).last().check();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.getByText(staleNotice)).toHaveCount(0);
  await expect(shortfall(page)).toBeVisible();
  await page.evaluate(() => { indexedDB.open = () => { throw new Error('blocked'); }; });
  await tryBrand(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Local history could not be read.' })).toBeVisible();
  await expect(strictRadio(page)).toBeChecked();
  await expect(shortfall(page)).toBeVisible();
  await expect(page.getByText(staleNotice)).toHaveCount(0);
  await expect(tryBrand(page)).toBeEnabled();
});

test('嚴格結果只有部分候選時，取消品牌重試保留候選與比較勾選；一般推薦的取消不變', async ({ page }) => {
  const feasible = json(explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', locks: { accent: '#3f6fe6' } }).palettes[0]);
  const partial = recommendCounterparts({ schemaVersion: 1, source: feasible, strategy: 'strict', count: 32 });
  expect(partial.pairs.length).toBeGreaterThan(1);
  expect(partial.pairs.length).toBeLessThan(32);
  await instrumentWorkers(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await openTool(page, 'Import');
  await page.getByLabel('Import palette JSON').setInputFiles({ name: 'feasible.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(feasible)) });
  await openMore(page);
  await page.getByRole('button', { name: 'Recommend matching light theme' }).click();
  await expect(page.getByText('6 of 6 light recommendations found.')).toBeVisible();
  await strictRadio(page).check();
  await page.getByRole('spinbutton', { name: 'Results' }).last().fill('32');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expectRanking(page, partial);
  await page.getByRole('checkbox', { name: 'Compare recommendation 2' }).check();

  // 窄畫面、繁中與鍵盤：重試與取消後焦點留在重試按鈕，提示不提過期。
  await page.getByRole('combobox', { name: 'Language' }).selectOption('zh-TW');
  await hold(page, 'counterpart');
  const retry = page.getByRole('button', { name: '改試品牌一致' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expectQueued(page, 'counterpart', 1);
  await expect(page.getByText('正在改試品牌一致…')).toBeVisible();
  await expect(page.getByRole('button', { name: '以推薦 1 建立雙主題' })).toBeDisabled();
  await page.getByRole('button', { name: '取消', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(retry).toBeFocused();
  await release(page, 'counterpart');
  await expect(page.getByText('已取消改試品牌一致，嚴格結果不變。')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.getByRole('combobox', { name: '語言' }).selectOption('en');
  await expectRanking(page, partial);
  await expect(page.getByRole('checkbox', { name: 'Compare recommendation 2' })).toBeChecked();
  await expect(createFirst(page).first()).toBeEnabled();

  // 一般推薦取消沿用原本的提示。
  await hold(page, 'counterpart');
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expectQueued(page, 'counterpart', 1);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await release(page, 'counterpart');
  await expect(page.getByText('Cancelled. Previous recommendations are still available.')).toBeVisible();
  await expectRanking(page, partial);
});
