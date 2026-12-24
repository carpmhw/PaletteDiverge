import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { expectQueued, hold, instrumentWorkers, release } from './worker-probe.ts';

const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
const projectProfile = fileURLToPath(new URL('../fixtures/project-integration.json', import.meta.url));

// 生成固定組數，等到結果出現才回傳。
async function generate(page: Page, count = 2) {
  await page.getByLabel('Results', { exact: true }).fill(String(count));
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByText(new RegExp(`^${count} of ${count} (palettes|theme pairs) found`))).toBeVisible();
}
const openTool = (page: Page, name: string) => page.locator('summary', { hasText: name }).click();
const saveDialog = (page: Page) => page.getByRole('dialog', { name: 'Save to project' });
const versions = (page: Page) => page.getByRole('list', { name: 'Project versions' }).getByRole('listitem');
const versionItem = (page: Page, name: string) => versions(page).filter({ hasText: name });
const projectStatus = (page: Page) => page.locator('.project-notice');
type Details = { project?: string; newProject?: string; name: string; tags?: string; note?: string; favorite?: boolean };

// 填寫保存對話框並送出；成功後對話框會關閉。
async function fillVersion(page: Page, { project, newProject, name, tags, note, favorite }: Details) {
  const dialog = saveDialog(page);
  await expect(dialog).toBeVisible();
  if (project) await dialog.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: project });
  if (newProject) {
    const choice = dialog.getByRole('combobox', { name: 'Project', exact: true });
    if (await choice.count()) await choice.selectOption({ label: 'New project' });
    await dialog.getByLabel('New project name').fill(newProject);
  }
  await dialog.getByLabel('Version name').fill(name);
  if (tags !== undefined) await dialog.getByLabel('Tags, separated by commas').fill(tags);
  if (note !== undefined) await dialog.getByRole('textbox', { name: 'Note', exact: true }).fill(note);
  if (favorite) await dialog.getByLabel('Favorite', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Save version' }).click();
}
async function addVersion(page: Page, details: Details) {
  await page.getByRole('button', { name: 'Add to project', exact: true }).first().click();
  await fillVersion(page, details);
  await expect(saveDialog(page)).toBeHidden();
}
// 直接讀出整個工作區資料庫，用來核對實際寫入的內容。
const dump = (page: Page) => page.evaluate(async () => {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('palettediverge-workspace');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const names = [...database.objectStoreNames];
  const read = (name: string) => new Promise<unknown[]>((resolve) => {
    const request = database.transaction(name).objectStore(name).getAll();
    request.onsuccess = () => resolve(request.result);
  });
  const result = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await read(name)] as const)));
  database.close();
  return result as Record<string, Record<string, unknown>[]>;
});
// 改寫已保存的快照，模擬較新版本或損壞的資料。
const patchSnapshot = (page: Page, patch: Record<string, unknown>) => page.evaluate(async (patch) => {
  const database = await new Promise<IDBDatabase>((resolve) => {
    const open = indexedDB.open('palettediverge-workspace');
    open.onsuccess = () => resolve(open.result);
  });
  await new Promise<void>((resolve) => {
    const transaction = database.transaction('snapshots', 'readwrite');
    const store = transaction.objectStore('snapshots');
    const read = store.openCursor();
    read.onsuccess = () => {
      if (!read.result) return;
      read.result.update({ ...read.result.value, data: { ...read.result.value.data, ...patch } });
      read.result.continue();
    };
    transaction.oncomplete = () => resolve();
  });
  database.close();
}, patch);
// 之後的寫入一律失敗；讀取不受影響。
const failWrites = (page: Page, name: string) => page.evaluate((name) => {
  IDBObjectStore.prototype.put = () => { throw new DOMException('blocked', name); };
  IDBObjectStore.prototype.delete = () => { throw new DOMException('blocked', name); };
}, name);

test('同一色票存進兩個專案：整理資料互不影響，歷史與 CLI 往返不含專案資料', async ({ page }) => {
  await page.goto('/');
  await generate(page, 1);
  await page.getByRole('button', { name: 'Save candidate' }).click();
  await addVersion(page, { newProject: 'Shop', name: 'Checkout', tags: 'web， checkout, Web', note: 'Shop reason', favorite: true });
  await addVersion(page, { newProject: 'Admin', name: 'Console', tags: 'internal', note: 'Admin reason', favorite: true });

  await openTool(page, 'Projects');
  const current = page.getByLabel('Current project');
  await expect(current.locator('option:checked')).toHaveText('Admin');
  await expect(versions(page)).toHaveCount(1);
  await expect(versionItem(page, 'Console')).toContainText('Admin reason');
  await versionItem(page, 'Console').getByRole('button', { name: 'Favorite Console' }).click();
  await expect(versionItem(page, 'Console').getByRole('button', { name: 'Favorite Console' })).toHaveAttribute('aria-pressed', 'false');
  await current.selectOption({ label: 'Shop' });
  await expect(versionItem(page, 'Checkout').getByRole('button', { name: 'Favorite Checkout' })).toHaveAttribute('aria-pressed', 'true');
  await expect(versionItem(page, 'Checkout')).toContainText('web, checkout');
  await expect(versionItem(page, 'Checkout')).toContainText('Shop reason');

  await versionItem(page, 'Checkout').getByRole('button', { name: 'Edit Checkout' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit version' });
  await edit.getByRole('textbox', { name: 'Note', exact: true }).fill('Changed in shop');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(versionItem(page, 'Checkout')).toContainText('Changed in shop');
  await versionItem(page, 'Checkout').getByRole('button', { name: 'Delete Checkout' }).click();
  await page.getByRole('dialog', { name: 'Delete this version?' }).getByRole('button', { name: 'Delete version' }).click();
  await expect(versions(page)).toHaveCount(0);

  await page.reload();
  await openTool(page, 'Projects');
  await page.getByLabel('Current project').selectOption({ label: 'Admin' });
  await expect(versionItem(page, 'Console')).toContainText('Admin reason');
  await openTool(page, 'History tools');
  await expect(page.getByRole('listitem').filter({ hasText: /dark · 20261205 · saved/ })).toHaveCount(1);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download history JSON' }).click();
  const path = await (await pending).path();
  const history = JSON.parse(await readFile(path, 'utf8'));
  expect(Object.keys(history).sort()).toEqual(['entries', 'schemaVersion']);
  expect(Object.keys(history.entries[0]).sort()).toEqual(['createdAt', 'id', 'status', 'theme']);
  for (const text of ['Console', 'internal', 'Admin reason']) expect(JSON.stringify(history).includes(text), text).toBe(false);
  const exchange = test.info().outputPath('history.json');
  const run = spawnSync(process.execPath, [cli, 'history', 'add', path, '--file', exchange], { encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(await readFile(exchange, 'utf8'))).toEqual(history);
});

test('從歷史或既有版本另存都建立新版本，不改動來源', async ({ page }) => {
  await page.goto('/');
  await generate(page, 1);
  await page.getByRole('button', { name: 'Accept candidate' }).click();
  await openTool(page, 'History tools');
  const entry = page.getByRole('listitem').filter({ hasText: /dark · 20261205 · accepted/ });
  await entry.getByRole('button', { name: 'Add to project' }).click();
  await fillVersion(page, { newProject: 'Brand', name: 'From history', tags: 'v1' });
  await expect(saveDialog(page)).toBeHidden();
  await expect(entry).toHaveCount(1);

  await openTool(page, 'Projects');
  await versionItem(page, 'From history').getByRole('button', { name: 'Save From history as a new version' }).click();
  await expect(saveDialog(page).getByLabel('Tags, separated by commas')).toHaveValue('v1');
  await fillVersion(page, { name: 'Second take', note: 'Copied' });
  await expect(versions(page)).toHaveCount(2);
  await expect(versionItem(page, 'From history')).not.toContainText('Copied');
  const { versions: records } = await dump(page);
  const [source, copy] = ['From history', 'Second take'].map((name) => records.find((record) => record.name === name)!);
  expect(copy.sourceId).toBe(source.id);

  // 開啟版本後編輯只影響工作區的副本。
  await versionItem(page, 'From history').getByRole('button', { name: 'Open From history' }).click();
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toBeFocused();
  const before = await dump(page);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await page.getByLabel('Token HEX').fill('#123456');
  await page.getByRole('button', { name: 'Apply HEX' }).click();
  expect((await dump(page)).themes).toEqual(before.themes);
});

test('清除專案只移除該專案的版本與快照；寫入失敗時原紀錄不變', async ({ page }) => {
  await page.goto('/');
  await generate(page, 1);
  await page.getByRole('button', { name: 'Reject candidate' }).click();
  await addVersion(page, { newProject: 'Keep', name: 'Kept version' });
  await addVersion(page, { newProject: 'Drop', name: 'Dropped version' });
  await openTool(page, 'Projects');
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(projectStatus(page)).toHaveText('Snapshot saved in this browser.');

  const clear = page.getByRole('button', { name: 'Clear project', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Clear project Drop?' });
  await clear.click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(dialog).toContainText('1 version');
  await expect(dialog).toContainText('History is kept. Clear it separately under History tools.');
  await page.keyboard.press('Escape');
  await expect(versions(page)).toHaveCount(1);
  const before = await dump(page);

  await page.evaluate(() => {
    const native = IDBObjectStore.prototype.delete;
    // 第一筆刪除成功、之後失敗，用來確認整筆交易會復原。
    let calls = 0;
    IDBObjectStore.prototype.delete = function (key) {
      calls += 1;
      if (calls > 1) { IDBObjectStore.prototype.delete = native; throw new DOMException('blocked', 'UnknownError'); }
      return native.call(this, key);
    };
  });
  await clear.click();
  await dialog.getByRole('button', { name: 'Clear project data' }).click();
  await expect(projectStatus(page)).toHaveText('Local project data could not be saved. Nothing was changed.');
  expect(await dump(page)).toEqual(before);

  await clear.click();
  await dialog.getByRole('button', { name: 'Clear project data' }).click();
  await expect(projectStatus(page)).toHaveText('Project cleared. History was not changed.');
  await expect(page.getByLabel('Current project')).toBeFocused();
  await expect(page.getByLabel('Current project').locator('option')).toHaveText(['Keep']);
  await expect(versionItem(page, 'Kept version')).toBeVisible();
  const after = await dump(page);
  expect(after.projects.map(({ name }) => name)).toEqual(['Keep']);
  expect([after.versions.length, after.themes.length, after.snapshots.length]).toEqual([1, 1, 0]);
  await openTool(page, 'History tools');
  await expect(page.getByRole('listitem').filter({ hasText: /dark · 20261205 · rejected/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Reject candidate' })).toHaveAttribute('aria-pressed', 'true');
});

test('空間不足時保留輸入並說明清理方式，不留下半份資料', async ({ page }) => {
  await page.goto('/');
  await generate(page, 1);
  await addVersion(page, { newProject: 'Brand', name: 'First' });
  const before = await dump(page);
  await failWrites(page, 'QuotaExceededError');
  await page.getByRole('button', { name: 'Add to project', exact: true }).first().click();
  await fillVersion(page, { newProject: 'Overflow', name: 'Too large', note: 'Keep this text' });
  const dialog = saveDialog(page);
  await expect(dialog.getByRole('alert')).toHaveText('Browser storage is full, so nothing was changed. Delete versions or clear a project, then try again.');
  await expect(dialog.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('Keep this text');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Add to project', exact: true })).toBeFocused();
  expect(await dump(page)).toEqual(before);
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 1 fixed preview');
});

test('瀏覽器拒絕本機儲存時說明原因，探索仍可使用', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('Storage unavailable', 'SecurityError'); };
  });
  await page.goto('/');
  await generate(page, 1);
  await openTool(page, 'Projects');
  await expect(projectStatus(page)).toHaveText('Local project data could not be opened in this browser.');
  await page.getByRole('button', { name: 'Add to project', exact: true }).first().click();
  await fillVersion(page, { newProject: 'Brand', name: 'First' });
  await expect(saveDialog(page).getByRole('alert')).toHaveText('Local project data could not be saved. Nothing was changed.');
  await page.keyboard.press('Escape');
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 1 fixed preview');
});

// 建立含鎖色、風格、比較勾選與專案設定的工作狀態並保存快照。
async function saveRichSnapshot(page: Page) {
  await page.getByLabel('Seed', { exact: true }).fill('snapshot-seed');
  await page.getByText('Advanced generation', { exact: true }).click();
  await page.getByLabel('Accent HEX').fill('#a7b8fa');
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(projectProfile);
  await expect(page.getByText('Project settings loaded: dark.')).toBeVisible();
  await generate(page, 3);
  for (const index of [1, 3]) await page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true }).check();
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  await openTool(page, 'Projects');
  await page.getByLabel('New project name').fill('Brand');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByLabel('Current project').locator('option:checked')).toHaveText('Brand');
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(projectStatus(page)).toHaveText('Snapshot saved in this browser.');
}
const prompt = (page: Page) => page.getByRole('region', { name: 'Saved snapshot' });
const restoreDialog = (page: Page) => page.getByRole('dialog', { name: 'Restore snapshot' });
const limits = (page: Page) => page.getByRole('region', { name: 'Active limits' });

test('重開後只提示恢復；確認才還原，缺少的專案設定須重新提供且不自行生成', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  await saveRichSnapshot(page);
  const swatches = await page.locator('.specimen .ribbon').evaluateAll((items) => items.map((item) => item.innerHTML));
  const profile = JSON.parse(await readFile(projectProfile, 'utf8'));
  const stored = await dump(page);
  // 專案規則與檔名都不寫入，只留雜湊與涵蓋模式。
  const text = JSON.stringify(stored);
  for (const secret of ['project-integration', ...Object.keys(profile.modes.dark)]) expect(text.includes(secret), secret).toBe(false);
  expect((stored.snapshots[0].data as { external: unknown }).external).toEqual({ project: { hash: expect.stringMatching(/^[\da-f]{64}$/), modes: ['dark'] } });

  await page.reload();
  await expect(prompt(page)).toContainText('Brand');
  await expect(page.locator('.specimen')).toHaveCount(0);
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261205');
  await prompt(page).getByRole('button', { name: 'Review snapshot' }).click();
  const dialog = restoreDialog(page);
  await expect(dialog).toContainText('snapshot-seed');
  await expect(dialog).toContainText('Project settings for Dark are not stored. Load the same file again after restoring.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('20261205');
  await expect(prompt(page).getByRole('button', { name: 'Review snapshot' })).toBeFocused();

  await prompt(page).getByRole('button', { name: 'Review snapshot' }).click();
  await dialog.getByRole('button', { name: 'Restore this snapshot' }).click();
  await expect(prompt(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toBeFocused();
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('snapshot-seed');
  await expect(page.getByLabel('Results', { exact: true })).toHaveValue('3');
  await expect(page.getByLabel('Accent HEX')).toHaveValue('#a7b8fa');
  await expect(page.locator('iframe')).toHaveAttribute('title', 'Palette 2 fixed preview');
  for (const [index, checked] of [[1, true], [2, false], [3, true]] as const) {
    await expect(page.getByRole('checkbox', { name: `Compare candidate ${index}`, exact: true })).toBeChecked({ checked });
  }
  expect(await page.locator('.specimen .ribbon').evaluateAll((items) => items.map((item) => item.innerHTML))).toEqual(swatches);
  expect(await page.evaluate(() => window.workerProbe.log.length)).toBe(0);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText('Generation parameters', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();

  // 缺少外部限制時不能以原條件重跑，鍵盤送出也一樣。
  const generateButton = page.getByRole('button', { name: 'Generate', exact: true });
  await expect(limits(page)).toContainText('Load the project settings used by this snapshot (Dark)');
  await expect(generateButton).toBeDisabled();
  await page.getByLabel('Seed', { exact: true }).press('Enter');
  expect(await page.evaluate(() => window.workerProbe.log.length)).toBe(0);
  await expect(page.getByRole('button', { name: 'Refine colors' })).toBeDisabled();

  await page.getByText('Project settings', { exact: true }).click();
  const input = page.getByLabel('Project settings JSON');
  await input.setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, modes: { dark: { maxChroma: { accent: 0.3 } } } })) });
  await expect(limits(page)).toContainText('The loaded file is different from the one used by this snapshot.');
  await expect(generateButton).toBeDisabled();
  await input.setInputFiles(projectProfile);
  await expect(generateButton).toBeEnabled();
  await expect(limits(page)).not.toContainText('used by this snapshot');
  await generateButton.click();
  await expect(page.getByText('3 of 3 palettes found.')).toBeVisible();
  expect(await page.locator('.specimen .ribbon').evaluateAll((items) => items.map((item) => item.innerHTML))).toEqual(swatches);
});

test('補回專案設定後又讀入無效檔案，摘要仍指出與原批次不同', async ({ page }) => {
  await page.goto('/');
  await saveRichSnapshot(page);
  await page.reload();
  await prompt(page).getByRole('button', { name: 'Review snapshot' }).click();
  await restoreDialog(page).getByRole('button', { name: 'Restore this snapshot' }).click();
  await page.getByText('Project settings', { exact: true }).click();
  const input = page.getByLabel('Project settings JSON');
  await input.setInputFiles(projectProfile);
  await expect(limits(page)).not.toContainText('Not applied to these palettes yet');
  await input.setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(limits(page)).toContainText('Not applied to these palettes yet: Project settings');
});

test('清除專案後不再提示它的快照；快照在其他分頁移除時說明已不存在', async ({ page, context }) => {
  await page.goto('/');
  await saveRichSnapshot(page);
  await page.reload();
  await expect(prompt(page)).toBeVisible();
  const other = await context.newPage();
  await other.goto('/');
  await openTool(other, 'Projects');
  await other.getByRole('button', { name: 'Clear project', exact: true }).click();
  await other.getByRole('button', { name: 'Clear project data' }).click();
  await expect(projectStatus(other)).toHaveText('Project cleared. History was not changed.');
  await expect(prompt(other)).toHaveCount(0);
  await prompt(page).getByRole('button', { name: 'Review snapshot' }).click();
  await expect(restoreDialog(page).getByRole('alert')).toHaveText('This snapshot no longer exists. It may have been cleared in another tab. Your current work was not changed.');
});

test('篩選中的項目因收藏或編輯而離開清單時，焦點移到結果列', async ({ page }) => {
  await page.goto('/');
  await generate(page, 1);
  await addVersion(page, { newProject: 'Brand', name: 'First', tags: 'web', favorite: true });
  await openTool(page, 'Projects');
  await page.getByLabel('Favorites only').check();
  await versionItem(page, 'First').getByRole('button', { name: 'Favorite First' }).press('Enter');
  await expect(versions(page)).toHaveCount(0);
  await expect(page.locator('#project-results')).toBeFocused();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Tag contains').fill('web');
  await versionItem(page, 'First').getByRole('button', { name: 'Edit First' }).press('Enter');
  const edit = page.getByRole('dialog', { name: 'Edit version' });
  await edit.getByLabel('Tags, separated by commas').fill('print');
  await edit.getByRole('button', { name: 'Save changes' }).press('Enter');
  await expect(versions(page)).toHaveCount(0);
  await expect(page.locator('#project-results')).toBeFocused();
});

test('可明確放棄缺少的限制；再次保存前未補回的限制不會消失', async ({ page }) => {
  await page.goto('/');
  await saveRichSnapshot(page);
  await page.reload();
  await prompt(page).getByRole('button', { name: 'Review snapshot' }).click();
  await restoreDialog(page).getByRole('button', { name: 'Restore this snapshot' }).click();
  await openTool(page, 'Projects');
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(projectStatus(page)).toHaveText('Snapshot saved in this browser.');
  expect((await dump(page)).snapshots[0].data).toMatchObject({ external: { project: { modes: ['dark'] } }, batch: { omitted: ['integration'] } });
  await limits(page).getByRole('button', { name: 'Continue without project settings' }).click();
  const generateButton = page.getByRole('button', { name: 'Generate', exact: true });
  await expect(generateButton).toBeEnabled();
  await expect(generateButton).toBeFocused();
  // 原批次用過、現在沒有的限制要列為差異，即使快照沒有保存內容。
  await expect(limits(page)).toContainText('Not applied to these palettes yet: Project settings');
  await generateButton.click();
  await expect(page.getByText('3 of 3 palettes found.')).toBeVisible();
});

test('未知版本或損壞的快照：說明原因，保留目前工作與原始快照', async ({ page }) => {
  await page.goto('/');
  await saveRichSnapshot(page);
  for (const [patch, reason] of [
    [{ schemaVersion: 9 }, 'This snapshot was saved by a newer version of Palette Explorer. Your current work and the snapshot were not changed.'],
    [{ schemaVersion: 1, inspected: 99 }, 'This snapshot is damaged and cannot be restored. Your current work and the snapshot were not changed.'],
  ] as const) {
    await patchSnapshot(page, patch);
    const original = (await dump(page)).snapshots;
    await page.getByRole('button', { name: 'Review snapshot' }).click();
    await expect(restoreDialog(page).getByRole('alert')).toHaveText(reason);
    await expect(restoreDialog(page).getByRole('button', { name: 'Restore this snapshot' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.specimen')).toHaveCount(3);
    await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('snapshot-seed');
    expect((await dump(page)).snapshots).toEqual(original);
    // 無法讀取的快照須另行確認才可覆寫。
    await page.getByRole('button', { name: 'Save snapshot' }).click();
    const replace = page.getByRole('dialog', { name: 'Replace the existing snapshot?' });
    await replace.getByRole('button', { name: 'Cancel' }).click();
    expect((await dump(page)).snapshots).toEqual(original);
  }
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await page.getByRole('dialog', { name: 'Replace the existing snapshot?' }).getByRole('button', { name: 'Replace snapshot' }).click();
  await expect(projectStatus(page)).toHaveText('Snapshot saved in this browser.');
  expect((await dump(page)).snapshots[0].data).toMatchObject({ schemaVersion: 1, inspected: 1 });
});

test('快照保留來源風格與文件風格要求，不保存圖片、文件內容或檔名', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Browse style references' }).click();
  const picker = page.getByRole('dialog', { name: 'Style references' });
  await picker.getByLabel('Purpose or name').fill('dark-glass');
  await picker.getByRole('radio', { name: 'Similar style' }).check();
  await picker.getByRole('button', { name: 'Apply style' }).click();
  await generate(page, 2);
  await openTool(page, 'Projects');
  await page.getByLabel('New project name').fill('Brand');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(projectStatus(page)).toHaveText('Snapshot saved in this browser.');
  expect((await dump(page)).snapshots[0].data).toMatchObject({ style: { id: 'dark-glass', approach: 'similar' }, external: {} });
  await page.reload();
  await prompt(page).getByRole('button', { name: 'Review snapshot' }).click();
  await restoreDialog(page).getByRole('button', { name: 'Restore this snapshot' }).click();
  await expect(page.getByText(/^Style: .+ · Similar style$/)).toBeVisible();
  await expect(page.locator('.specimen').first()).toContainText('Style deviation');
  await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeEnabled();

  // 文件的相似風格目標不保存，還原後須重新提供同一份文件或明確放棄。
  const design = { name: 'private-brand.md', mimeType: 'text/markdown', buffer: Buffer.from('---\ncolors:\n  background: "#101418"\n  surface: "#1b2229"\n  text: "#f4f7fa"\n  accent: "#5fb9ff"\n---\n\nConfidential paragraph.\n') };
  const importDesign = async () => {
    await page.locator('#design-import-input').setInputFiles(design);
    const review = page.locator('dialog[open]');
    await review.getByRole('group', { name: 'Set unknown modes' }).getByRole('button', { name: 'Dark' }).click();
    await review.getByRole('radio', { name: 'Similar style' }).check();
    await review.getByRole('button', { name: 'Apply design settings' }).click();
    await expect(review).toHaveCount(0);
  };
  await importDesign();
  await generate(page, 2);
  await openTool(page, 'Projects');
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(projectStatus(page)).toHaveText('Snapshot saved in this browser.');
  const text = JSON.stringify(await dump(page));
  for (const secret of ['private-brand', 'Confidential', '#1b2229']) expect(text.includes(secret), secret).toBe(false);
  await page.reload();
  await prompt(page).getByRole('button', { name: 'Review snapshot' }).click();
  await restoreDialog(page).getByRole('button', { name: 'Restore this snapshot' }).click();
  await expect(limits(page)).toContainText('Import the DESIGN.md used by this snapshot again');
  await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeDisabled();
  await importDesign();
  await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeEnabled();
});

test('專案內組合搜尋：HEX 不分大小寫、可清除條件，兩版本帶入比較且原版本不變', async ({ page }) => {
  await page.goto('/');
  await generate(page, 2);
  await addVersion(page, { newProject: 'Shop', name: 'Checkout A', tags: 'web', favorite: true });
  await page.getByRole('button', { name: 'Preview palette 2', exact: true }).click();
  await addVersion(page, { name: 'Checkout B', tags: 'web, dark' });
  await addVersion(page, { newProject: 'Other', name: 'Checkout elsewhere', tags: 'web' });
  await openTool(page, 'Projects');
  await page.getByLabel('Current project').selectOption({ label: 'Shop' });
  await expect(versions(page)).toHaveCount(2);
  const accent = (await dump(page)).versions.find(({ name }) => name === 'Checkout B')!.accents as string[];
  const primary = page.getByLabel('Primary color');
  for (const value of [accent[0].toUpperCase(), accent[0], accent[0].slice(1)]) {
    await primary.fill(value);
    await expect(versions(page)).toHaveCount(1);
    await expect(versionItem(page, 'Checkout B')).toBeVisible();
  }
  await page.getByLabel('Favorites only').check();
  await expect(versions(page)).toHaveCount(0);
  await expect(page.getByText('No versions match. Clear the filters to see every version in this project.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(versions(page)).toHaveCount(2);
  await expect(page.getByLabel('Name contains')).toBeFocused();
  await page.getByLabel('Tag contains').fill('DARK');
  await expect(versions(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Name contains').fill('checkout a');
  await expect(versions(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear filters' }).click();

  const before = await dump(page);
  const compare = page.getByRole('button', { name: /^Compare chosen versions/ });
  await page.getByRole('checkbox', { name: 'Choose Checkout A to compare' }).check();
  await expect(compare).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Choose Checkout B to compare' }).check();
  await compare.click();
  await expect(page.getByRole('heading', { name: 'Comparison', exact: true })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Differences from baseline' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Baseline', exact: true }).locator('option')).toHaveText([/Checkout A/, /Checkout B/]);
  // 已在清單中的相同色票直接沿用，不重複加入。
  await expect(page.locator('.specimen')).toHaveCount(2);
  expect(await dump(page)).toEqual(before);
  await expect(page.getByLabel('Search seed')).toHaveCount(1);
});

test('切換工具、語言與收合設定不影響精修、健檢與限制摘要；窄畫面焦點不留在隱藏內容', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const summary = limits(page);
  await expect(summary).toContainText('No limits are active.');
  await page.getByText('Advanced generation', { exact: true }).click();
  await page.getByLabel('Accent HEX').fill('#a7b8fa');
  await page.getByLabel('Exclude rejected history').check();
  await page.getByText('Project settings', { exact: true }).click();
  await page.getByLabel('Project settings JSON').setInputFiles(projectProfile);
  await expect(page.getByText('Project settings loaded: dark.')).toBeVisible();
  await generate(page, 2);
  await expect(summary).toContainText('accent #a7b8fa');
  await expect(summary).toContainText('Dark');
  await expect(summary).not.toContainText('Not applied to these palettes yet');
  await page.getByLabel('Seed', { exact: true }).fill('other');
  await page.getByLabel('Accent HEX').fill('#ffb83c');
  await expect(summary).toContainText('Not applied to these palettes yet: Seed, Locked colors');

  await page.getByText('Advanced generation · Active', { exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Accent HEX')).toBeHidden();
  await expect(page.locator('summary', { hasText: 'Advanced generation' })).toBeFocused();
  await expect(summary).toContainText('accent #ffb83c');

  await page.getByLabel('Seed', { exact: true }).fill('20261205');
  await page.getByRole('button', { name: 'Refine colors' }).click();
  const seed = page.getByLabel(/seed/i).last();
  const refinement = page.locator('.counterpart-workspace');
  await expect(refinement).toBeVisible();
  await refinement.getByRole('checkbox').first().check();
  const states = () => refinement.getByRole('checkbox').evaluateAll((items) => items.map((item) => (item as HTMLInputElement).checked));
  const picked = await states();
  for (const tool of ['Projects', 'History tools', 'Image tools', 'Dataset tools', 'CSS audit']) {
    const entry = page.locator('summary', { hasText: tool });
    await entry.focus();
    await page.keyboard.press('Enter');
    await expect(entry).toBeFocused();
  }
  await page.locator('#audit-css-input').setInputFiles({ name: 'site.css', mimeType: 'text/css', buffer: Buffer.from(':root{--bg:#101418;--text:#f4f7fa}') });
  const audit = page.locator('dialog[open]');
  await expect(audit).toContainText('--bg');
  await page.keyboard.press('Escape');
  await page.getByLabel('Language').selectOption('zh-TW');
  await expect(page.getByRole('region', { name: '生效中的限制' })).toContainText('accent #ffb83c');
  for (const tool of ['專案', '歷史紀錄工具']) {
    const entry = page.locator('.tool-groups summary', { hasText: new RegExp(`^${tool}`) }).first();
    await entry.focus();
    await page.keyboard.press('Enter');
    await expect(entry).toBeFocused();
  }
  await page.getByLabel('介面語言').selectOption('en');
  expect(await states()).toEqual(picked);
  expect(await seed.count()).toBe(1);
  await expect(page.getByLabel('Seed', { exact: true }).first()).toHaveValue('20261205');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('生成進行中不可恢復或開啟版本，完成後仍以原批次為準', async ({ page }) => {
  await instrumentWorkers(page);
  await page.goto('/');
  await generate(page, 1);
  await addVersion(page, { newProject: 'Brand', name: 'First' });
  await openTool(page, 'Projects');
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(projectStatus(page)).toHaveText('Snapshot saved in this browser.');
  await hold(page, 'explore');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expectQueued(page, 'explore', 1);
  const blocked: Locator[] = [page.getByRole('button', { name: 'Open First' }), page.getByRole('button', { name: 'Review snapshot' }), page.getByRole('button', { name: 'Save snapshot' })];
  for (const button of blocked) await expect(button).toBeDisabled();
  await release(page, 'explore');
  for (const button of blocked) await expect(button).toBeEnabled();
  await expect(page.locator('.specimen')).toHaveCount(1);
});
