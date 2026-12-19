import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { loadReferenceCatalog, qualityReport, referencesRoot } from './reference-catalog.ts';

// 完整品質矩陣：每個配方跑建議 seed 與 seed 1–20。日常契約測試只跑建議 seed，這裡在交付前執行。
// 現行索引與 legacy 指向的相容索引各寫一份報告，兩者不混算；相容版只用來確認舊配方仍可重現。
// 預設比對已提交的報告，結果不同就失敗；加 --write 時覆寫報告（例如引擎升版或調整配方後）。
const current = await loadReferenceCatalog();
const catalogs = [{ file: 'catalog.json', report: 'quality-report.json', ...current }];
if (current.catalog.legacy) {
  catalogs.push({ file: current.catalog.legacy.catalog, report: 'legacy-quality-report.json',
    ...await loadReferenceCatalog(referencesRoot, current.catalog.legacy.catalog) });
}
for (const { file, report: name, recipes } of catalogs) {
  const report = qualityReport(recipes);
  for (const { id, version, mode, published } of report.recipes) {
    const key = `${file} ${id}/${version}/${mode}`;
    assert.equal(published.returned, published.requested, `${key}: published seed returned ${published.returned}/${published.requested}`);
    assert.ok(published.locksPreserved, `${key}: locked colors changed`);
    assert.ok(published.contrastPass, `${key}: contrast pair failed`);
  }
  const url = new URL(name, referencesRoot);
  const content = `${JSON.stringify(report, null, 2)}\n`;
  if (process.argv.includes('--write')) {
    await writeFile(url, content);
    console.log(`Wrote ${report.recipes.length} recipes to examples/references/${name}`);
  } else {
    assert.equal(content, await readFile(url, 'utf8'), `${name} is stale; rerun with --write and review the diff.`);
    console.log(`${name} matches ${report.recipes.length} recipes`);
  }
}
