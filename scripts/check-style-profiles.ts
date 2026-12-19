import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { loadReferenceCatalog, referencesRoot } from './reference-catalog.ts';
import { styleProfileReport } from './style-profile-report.ts';

// 風格偏好量測：現行索引中可散布的風格在同預算下比較啟用前後；組數取自索引。預設比對已提交的報告，不同就失敗；
// --write 覆寫 JSON 與 Markdown 量測表（例如引擎升版或調整特徵規則後，需人工審閱差異）。
// 交付前另斷言足額率不因啟用而下降、平均偏差不高於未啟用，避免偏好換來更少或更差的結果。
const { catalog } = await loadReferenceCatalog();
const report = styleProfileReport(catalog);
for (const { id, scenarios } of report.styles) {
  for (const [name, { off, on }] of Object.entries(scenarios)) {
    assert.ok(on.returned >= off.returned, `${id}/${name}: returned ${on.returned} with the profile, ${off.returned} without`);
    if (off.meanDeviation !== null && on.meanDeviation !== null) {
      assert.ok(on.meanDeviation <= off.meanDeviation, `${id}/${name}: mean deviation ${on.meanDeviation} > ${off.meanDeviation}`);
    }
    if (on.minDistance !== null) assert.ok(on.minDistance >= report.budget.minDistance, `${id}/${name}: min distance ${on.minDistance}`);
  }
}

const cell = (value: number | null) => value === null ? '—' : value.toFixed(3);
const rows = report.styles.flatMap(({ id, mode, scenarios }) => Object.entries(scenarios).map(([name, { off, on }]) =>
  `| \`${id}\` | ${mode} | ${name === 'free' ? '自由生成' : '替換主色'} | ${off.returned}/${off.requested} → ${on.returned}/${on.requested} `
  + `| ${cell(off.minDistance)} → ${cell(on.minDistance)} | ${cell(off.meanDeviation)} → ${cell(on.meanDeviation)} | ${cell(off.bestDeviation)} → ${cell(on.bestDeviation)} |`));
const runs = report.styles.flatMap(({ scenarios }) => Object.values(scenarios));
const improved = runs.filter(({ off, on }) => off.meanDeviation !== null && on.meanDeviation !== null && on.meanDeviation < off.meanDeviation).length;
const markdown = `# 風格偏好量測

由 \`corepack pnpm check:style-profiles --write\` 產生，請勿手改；資料在 [\`style-profile-report.json\`](style-profile-report.json)。

${report.styles.length} 組可散布風格以來源原色計算的特徵為目標（與 Explorer「相似風格」相同），用建議 seed、結果數與 CLI 預設預算（${report.budget.candidates} 個候選、最小距離 ${report.budget.minDistance}），比較同一請求未啟用（左）與啟用 \`styleProfile\`（右）。「替換主色」另把 accent 鎖成同模式另一個 seed 生成的主色，模擬換品牌色但保留風格。

- 平均偏差在 ${improved}/${runs.length} 個情境下降，足額率沒有減少。
- 組內最小距離變小：啟用後改挑最接近目標者，而非彼此最遠者；所有結果仍不低於最小距離。
- 偏差為各可評估特徵正規化後的平均（0 為完全符合、1 為封頂），只反映設定的目標，不代表整體美感或可及性。

| 風格 | 模式 | 情境 | 足額 | 組內最小距離 | 平均偏差 | 最佳偏差 |
| --- | --- | --- | --- | --- | --- | --- |
${rows.join('\n')}
`;
const json = `${JSON.stringify(report, null, 2)}\n`;
const files = [['style-profile-report.json', json], ['STYLE-PROFILES.md', markdown]] as const;
if (process.argv.includes('--write')) {
  for (const [name, content] of files) await writeFile(new URL(name, referencesRoot), content);
  console.log(`Wrote ${report.styles.length} styles to examples/references/style-profile-report.json and STYLE-PROFILES.md`);
} else {
  for (const [name, content] of files) {
    assert.equal(content, await readFile(new URL(name, referencesRoot), 'utf8'), `${name} is stale; rerun with --write and review the diff.`);
  }
  console.log(`style-profile-report.json matches ${report.styles.length} styles`);
}
