import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { loadReferenceCatalog, qualityReport, referencesRoot } from './reference-catalog.ts';

// 完整品質矩陣：每個配方跑建議 seed 與 seed 1–20。日常契約測試只跑建議 seed，這裡在交付前執行。
// 預設比對已提交的報告，結果不同就失敗；加 --write 時覆寫報告（例如引擎升版或調整配方後）。
const reportUrl = new URL('quality-report.json', referencesRoot);
const { recipes } = await loadReferenceCatalog();
const report = qualityReport(recipes);
for (const { id, version, mode, published } of report.recipes) {
  const key = `${id}/${version}/${mode}`;
  assert.equal(published.returned, published.requested, `${key}: published seed returned ${published.returned}/${published.requested}`);
  assert.ok(published.locksPreserved, `${key}: locked colors changed`);
  assert.ok(published.contrastPass, `${key}: contrast pair failed`);
}
const content = `${JSON.stringify(report, null, 2)}\n`;
if (process.argv.includes('--write')) {
  await writeFile(reportUrl, content);
  console.log(`Wrote ${report.recipes.length} recipes to examples/references/quality-report.json`);
} else {
  assert.equal(content, await readFile(reportUrl, 'utf8'), 'quality-report.json is stale; rerun with --write and review the diff.');
  console.log(`quality-report.json matches ${report.recipes.length} recipes`);
}
