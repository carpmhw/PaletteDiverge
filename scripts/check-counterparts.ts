import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { canonicalJson, counterpartWeights, distance, recommendCounterparts } from '../packages/color-engine/src/index.ts';
import { counterpartStrategies } from '../packages/palette-schema/src/counterpart.ts';
import { loadReferenceCatalog, referencesRoot, runRecipe } from './reference-catalog.ts';

// 推薦另一模式的量測表：現行索引每組風格以建議配方的第一組為固定來源，三種策略各推薦一次
// （預設 512 候選、6 組、距離 0.06、來源 seed）。深色來源求淺色、淺色來源求深色，兩個方向分開統計。
// 同一請求跑兩次須完全相同；固定側不得改變、strict 須保留原主色、新側距離不得低於門檻、分數須遞減。
// 預設比對已提交的報告，不同就失敗；--write 覆寫 JSON 與 Markdown（例如調整權重或引擎取樣後，需人工審閱差異）。
// 報告不含引擎版本與色票 ID，只有 token hash，版本升級本身不會讓報告過期。
const { recipes } = await loadReferenceCatalog();
const round = (value: number) => Number(value.toFixed(4));
const mean = (values: number[]) => values.length ? round(values.reduce((total, value) => total + value, 0) / values.length) : null;
const styles = recipes.map((recipe) => {
  const [source] = runRecipe(recipe).palettes;
  const strategies = Object.fromEntries(counterpartStrategies.map((strategy) => {
    const request = { schemaVersion: 1, source, strategy };
    const result = recommendCounterparts(request);
    assert.equal(canonicalJson(recommendCounterparts(request)), canonicalJson(result), `${recipe.style.id}/${strategy}: unstable result`);
    const target = result.report.target;
    const sides = result.pairs.map((pair) => pair[target]);
    for (const pair of result.pairs) {
      assert.equal(pair[source.mode].tokenHash, source.tokenHash, `${recipe.style.id}/${strategy}: kept side changed`);
      if (strategy === 'strict') assert.equal(pair[target].tokens.accent.hex, source.tokens.accent.hex, `${recipe.style.id}: strict accent changed`);
    }
    const scores = result.report.results.map(({ score }) => score!);
    scores.forEach((score, index) => assert.ok(index === 0 || score <= scores[index - 1], `${recipe.style.id}/${strategy}: scores not ordered`));
    const distances = sides.flatMap((left, index) => sides.slice(index + 1).map((right) => distance(left.fingerprint, right.fingerprint)));
    distances.forEach((value) => assert.ok(value >= 0.06, `${recipe.style.id}/${strategy}: distance ${value}`));
    return [strategy, {
      returned: result.pairs.length, requested: 6,
      meanScore: mean(scores), bestScore: scores.length ? round(scores[0]) : null, worstScore: scores.length ? round(scores.at(-1)!) : null,
      accentHueDeviation: mean(result.report.results.map(({ features }) => features.accentHue!.deviation)),
      minDistance: distances.length ? round(Math.min(...distances)) : null,
      targets: sides.map(({ tokenHash }) => tokenHash),
      ...(result.pairs.length < 6 && { warnings: result.report.diagnostics.warnings }),
    }];
  }));
  return { id: recipe.style.id, keep: source.mode, target: source.mode === 'dark' ? 'light' : 'dark', sourceTokenHash: source.tokenHash, strategies };
});

type Row = (typeof styles)[number]['strategies'][string];
// 每個方向、每種策略的彙總：足額組數、零結果組數、平均分數、主色色相偏差與最小新側距離。
const summary = (['dark', 'light'] as const).flatMap((keep) => counterpartStrategies.map((strategy) => {
  const rows = styles.filter((style) => style.keep === keep).map((style) => style.strategies[strategy] as Row);
  const returned = rows.filter(({ returned }) => returned > 0);
  return {
    keep, strategy, sources: rows.length, full: rows.filter(({ returned, requested }) => returned === requested).length,
    zero: rows.length - returned.length,
    meanScore: mean(returned.map(({ meanScore }) => meanScore!)),
    accentHueDeviation: mean(returned.map(({ accentHueDeviation }) => accentHueDeviation!)),
    minDistance: returned.some(({ minDistance }) => minDistance !== null) ? Math.min(...returned.flatMap(({ minDistance }) => minDistance ?? [])) : null,
  };
}));
const report = { schemaVersion: 1, budget: { candidates: 512, count: 6, minDistance: 0.06 }, weights: counterpartWeights, summary, styles };

const cell = (value: number | null, digits = 1) => value === null ? '—' : value.toFixed(digits);
const strategyNames = { brand: '品牌一致', strict: '嚴格保留主色', similar: '相似風格延伸' } as const;
const markdown = `# 推薦另一模式量測

由 \`corepack pnpm check:counterparts --write\` 產生，請勿手改；資料在 [\`counterpart-quality.json\`](counterpart-quality.json)。

現行 ${styles.length} 組風格各以建議配方的第一組為固定來源，推薦相反模式（${report.budget.candidates} 個候選、${report.budget.count} 組、新側最小距離 ${report.budget.minDistance}、沿用來源 seed）。分數為相對固定側的相似度（0–100），不代表通過率；所有結果都已通過必要對比。主色偏差為主色色相（近中性時改比彩度）的平均正規化偏差。

## 彙總

| 方向 | 策略 | 足額 | 零結果 | 平均分數 | 主色偏差 | 最小新側距離 |
| --- | --- | --- | --- | --- | --- | --- |
${summary.map(({ keep, strategy, sources, full, zero, meanScore, accentHueDeviation, minDistance }) =>
  `| ${keep === 'dark' ? '深 → 淺' : '淺 → 深'} | ${strategyNames[strategy]} | ${full}/${sources} | ${zero} | ${cell(meanScore, 2)} | ${cell(accentHueDeviation, 4)} | ${cell(minDistance, 3)} |`).join('\n')}

- 品牌一致與嚴格保留主色把主色色相放在首位；相似風格延伸讓主色自由變化，改以背景冷暖、表面層次與主次關係為重，主色偏差因此較大。
- 嚴格保留主色常為零結果：同一個主色 HEX 很少能同時在兩種模式對卡片達 3:1、配文字達 4.5:1。不足時不改用其他策略，診斷列出失敗色對。

## 各組

格式：結果數／要求數 · 平均分數 · 主色偏差。

| 風格 | 方向 | ${counterpartStrategies.map((strategy) => strategyNames[strategy]).join(' | ')} |
| --- | --- | --- | --- | --- |
${styles.map(({ id, keep, strategies }) => `| \`${id}\` | ${keep === 'dark' ? '深 → 淺' : '淺 → 深'} | ${counterpartStrategies.map((strategy) => {
  const { returned, requested, meanScore, accentHueDeviation } = strategies[strategy] as Row;
  return `${returned}/${requested} · ${cell(meanScore)} · ${cell(accentHueDeviation, 3)}`;
}).join(' | ')} |`).join('\n')}
`;
const files = [['counterpart-quality.json', `${JSON.stringify(report, null, 2)}\n`], ['COUNTERPARTS.md', markdown]] as const;
if (process.argv.includes('--write')) {
  for (const [name, content] of files) await writeFile(new URL(name, referencesRoot), content);
  console.log(`Wrote ${styles.length} styles to examples/references/counterpart-quality.json and COUNTERPARTS.md`);
} else {
  for (const [name, content] of files) {
    assert.equal(content, await readFile(new URL(name, referencesRoot), 'utf8'), `${name} is stale; rerun with --write and review the diff.`);
  }
  console.log(`counterpart-quality.json matches ${styles.length} styles`);
}
