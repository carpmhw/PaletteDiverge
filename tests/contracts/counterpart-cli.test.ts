import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { findCounterpartEvidence, importThemePair } from '../../packages/color-engine/src/index.ts';
import { parseAccentSuggestions, parseCounterpartDiagnostics } from '../../packages/palette-schema/src/counterpart-diagnostics.ts';
import { parseCounterpartReport, parseCounterpartRequest } from '../../packages/palette-schema/src/counterpart.ts';

const entry = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
// 每個測試循序啟動多個 CLI 子程序；只放寬這類整合測試的逾時。
const cliTimeout = 60_000;
let directory: string;
// 實際啟動 Node 入口，以退出碼、標準輸出與檔案作為證據。
const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8' });
const read = (path: string) => JSON.parse(readFileSync(join(directory, path), 'utf8'));

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'palette 推薦 '));
  expect(run('generate', '--seed', '20261205', '--out', '深色 成果').status).toBe(0);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('counterpart 命令', () => {
  test('單色票推薦另一模式：純 JSON 輸出、可重播設定、完整配對與分側診斷，不寫 DESIGN.md', () => {
    const source = join('深色 成果', 'palettes', '007.json');
    const before = readFileSync(join(directory, source), 'utf8');
    const result = run('counterpart', '--from', source, '--out', '淺色 推薦', '--json');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.pairs).toHaveLength(6);
    expect(output.request).toMatchObject({ keep: 'dark', strategy: 'brand', count: 6, seed: '20261205' });
    expect(readFileSync(join(directory, source), 'utf8')).toBe(before);
    const files = readdirSync(join(directory, '淺色 推薦')).sort();
    expect(files).toEqual(['contrast-report.json', 'counterpart-report.json', 'manifest.json', 'pairs', 'palettes', 'preview.html', 'tokens']);
    const manifest = read('淺色 推薦/manifest.json');
    expect(manifest).toMatchObject({ format: 'palettediverge-generation', command: 'counterpart', schemaVersion: 1 });
    // manifest 的請求可直接重播：再跑一次得到相同的配對與報告。
    expect(parseCounterpartRequest(manifest.request)).toEqual(manifest.request);
    const report = parseCounterpartReport(read('淺色 推薦/counterpart-report.json'));
    for (const [index, result] of report.results.entries()) {
      const pair = importThemePair(read(`淺色 推薦/pairs/00${index + 1}.json`));
      expect(findCounterpartEvidence(pair, report)).toEqual(result);
      expect(pair.diagnostics.dark.warnings[0]).toMatch(/revalidated, not regenerated/);
      expect(pair.diagnostics.light.generated).toBe(512);
    }
    const replay = run('counterpart', '--from', source, '--out', '重播', '--json');
    expect(JSON.parse(replay.stdout).pairs).toEqual(output.pairs);
    const text = run('counterpart', '--from', source, '--out', '淺色 推薦', '--force');
    expect(text.status).toBe(0);
    expect(text.stdout).toMatch(/^6\/6 counterparts · keep dark → light · brand · seed 20261205\n001 score \d+\.\d/);
  }, cliTimeout);

  test('配對須指明保留側；矛盾、格式錯誤與未知策略回 2 且不寫候選', () => {
    expect(run('counterpart', '--from', '深色 成果/palettes/007.json', '--out', 'pair').status).toBe(0);
    const cases = [
      ['counterpart', '--from', 'pair/pairs/001.json', '--out', 'x1'],
      ['counterpart', '--from', '深色 成果/palettes/007.json', '--keep', 'light', '--out', 'x2'],
      ['counterpart', '--from', '深色 成果/palettes/007.json', '--strategy', 'closest', '--out', 'x3'],
      ['counterpart', '--from', '深色 成果/palettes/007.json', '--count', '0', '--out', 'x4'],
      ['counterpart', '--from', '深色 成果/manifest.json', '--out', 'x5'],
    ];
    for (const args of cases) {
      const result = run(...args);
      expect(result.status, args.join(' ')).toBe(2);
      expect(result.stdout).toBe('');
      expect(existsSync(join(directory, args.at(-1)!))).toBe(false);
    }
    expect(run('counterpart', '--from', 'pair/pairs/001.json', '--keep', 'light', '--count', '2', '--out', 'keep-light').status).toBe(0);
    const pair = read('keep-light/pairs/001.json');
    expect(pair.light.id).toBe(read('pair/pairs/001.json').light.id);
  }, cliTimeout);

  test('來源驗證失敗回 3 且不寫；嚴格不足回 4 並保留診斷與合格部分', () => {
    const palette = read('深色 成果/palettes/007.json');
    palette.tokens.text = palette.tokens.background;
    writeFileSync(join(directory, 'broken.json'), JSON.stringify(palette));
    const broken = run('counterpart', '--from', 'broken.json', '--out', 'broken-out', '--json');
    expect(broken.status).toBe(3);
    expect(broken.stderr).toMatch(/VALIDATION_FAILED: The kept dark palette fails text \/ background/);
    expect(existsSync(join(directory, 'broken-out'))).toBe(false);
    const strict = run('counterpart', '--from', '深色 成果/palettes/007.json', '--strategy', 'strict', '--out', 'strict', '--json');
    expect(strict.status).toBe(4);
    const output = JSON.parse(strict.stdout);
    expect(output.pairs).toEqual([]);
    expect(output.report.diagnostics.warnings.join(' ')).toMatch(/Strict keeps accent #[\da-f]{6} unchanged/);
    expect(read('strict/counterpart-report.json').results).toEqual([]);
    const partial = run('counterpart', '--from', '深色 成果/palettes/007.json', '--candidates', '3', '--out', 'partial', '--json');
    expect(partial.status).toBe(4);
    expect(JSON.parse(partial.stdout).pairs.length).toBe(readdirSync(join(directory, 'partial', 'pairs')).length);
  }, cliTimeout);

  test('推薦產物可交給 preview、validate、export 與歷史；選定前沒有 DESIGN.md', () => {
    const integration = join(directory, 'light-only.json');
    writeFileSync(integration, JSON.stringify({ schemaVersion: 1, modes: { light: { textUsage: { accent: ['surface'] } } } }));
    const created = run('counterpart', '--from', '深色 成果/palettes/007.json', '--count', '3', '--integration', 'light-only.json', '--out', 'chosen');
    expect(created.status).toBe(0);
    expect(readdirSync(join(directory, 'chosen'))).not.toContain('DESIGN.md');
    expect(readdirSync(join(directory, 'chosen'))).toContain('integration-report.json');
    // 分側結果：保留的深色側未被專案設定涵蓋，標為不適用；淺色側實際檢查。
    const project = read('chosen/integration-report.json');
    expect(project.diagnostics).toMatchObject({ dark: { status: 'not-applicable' }, light: { status: 'checked' } });
    expect(new Set(project.palettes.map(({ mode, status }: { mode: string; status: string }) => `${mode}:${status}`))).toEqual(new Set(['dark:not-applicable', 'light:checked']));

    expect(run('preview', 'chosen', '--out', 'chosen.html').status).toBe(0);
    const html = readFileSync(join(directory, 'chosen.html'), 'utf8');
    expect(html).toContain('Theme Pair Preview');
    expect(run('preview', 'chosen', '--layout', 'review', '--out', 'review.html').status).toBe(0);
    const validated = run('validate', 'chosen/pairs/002.json', '--integration', 'light-only.json', '--json');
    expect(validated.status).toBe(0);
    const validation = JSON.parse(validated.stdout);
    expect(validation).toMatchObject({ pass: true, basePass: true });
    expect(validation.integration.palettes.map(({ mode, status }: { mode: string; status: string }) => [mode, status])).toEqual([['dark', 'not-applicable'], ['light', 'checked']]);
    expect(run('export', 'chosen/pairs/002.json', '--format', 'css', '--out', 'chosen.css').status).toBe(0);
    expect(readFileSync(join(directory, 'chosen.css'), 'utf8')).toMatch(/\[data-theme="dark"\][\s\S]+\[data-theme="light"\]/);
    expect(run('export', 'chosen/pairs/002.json', '--format', 'design', '--out', 'DESIGN.md').status).toBe(0);
    expect(readFileSync(join(directory, 'DESIGN.md'), 'utf8')).toMatch(/## Dark[\s\S]+## Light/);

    expect(run('history', 'add', 'chosen/pairs/002.json', '--file', 'history.json', '--status', 'accepted').status).toBe(0);
    const listed = JSON.parse(run('history', 'list', '--file', 'history.json', '--mode', 'both').stdout);
    const stored = importThemePair(listed.entries[0].theme);
    expect(stored).toEqual(importThemePair(read('chosen/pairs/002.json')));
    expect(findCounterpartEvidence(stored, parseCounterpartReport(read('chosen/counterpart-report.json')))).toMatchObject({ rank: 2 });
  }, cliTimeout);

  test('原子寫入與覆寫保護：輸出存在需 --force，輸出目錄不得包含來源檔', () => {
    const args = ['counterpart', '--from', '深色 成果/palettes/007.json', '--count', '2', '--out', 'guarded'];
    expect(run(...args).status).toBe(0);
    const original = readFileSync(join(directory, 'guarded', 'pairs', '001.json'), 'utf8');
    expect(run(...args).status).toBe(1);
    expect(readFileSync(join(directory, 'guarded', 'pairs', '001.json'), 'utf8')).toBe(original);
    const inside = run('counterpart', '--from', 'guarded/pairs/001.json', '--keep', 'dark', '--out', 'guarded', '--force');
    expect(inside.status).toBe(2);
    expect(inside.stderr).toContain('does not contain the --from file');
    expect(readFileSync(join(directory, 'guarded', 'pairs', '001.json'), 'utf8')).toBe(original);
    const sameDirectory = run('counterpart', '--from', '深色 成果/palettes/007.json', '--out', '深色 成果', '--force');
    expect(sameDirectory.status).toBe(2);
    expect(readdirSync(directory).some((name) => name.startsWith('.palette-stage-'))).toBe(false);
  }, cliTimeout);

  test('--diagnose 另存診斷：純 JSON、退出碼 4 與原有輸出檔不變，文字輸出說明衝突', () => {
    const args = ['counterpart', '--from', '深色 成果/palettes/007.json', '--strategy', 'strict'];
    const plain = run(...args, '--out', 'plain-strict', '--json');
    const result = run(...args, '--diagnose', '--out', 'diagnosed', '--json');
    expect(result.status).toBe(4);
    const { counterpartDiagnostics, ...rest } = JSON.parse(result.stdout);
    expect(rest).toEqual(JSON.parse(plain.stdout));
    expect(readdirSync(join(directory, 'diagnosed')).sort()).toEqual([...readdirSync(join(directory, 'plain-strict')), 'counterpart-diagnostics.json'].sort());
    for (const name of ['manifest.json', 'counterpart-report.json', 'contrast-report.json', 'preview.html']) {
      expect(readFileSync(join(directory, 'diagnosed', name), 'utf8')).toBe(readFileSync(join(directory, 'plain-strict', name), 'utf8'));
    }
    const saved = parseCounterpartDiagnostics(read('diagnosed/counterpart-diagnostics.json'));
    expect(saved).toEqual(counterpartDiagnostics);
    expect(saved.preflight!.outcome).toBe('infeasible');
    expect(saved.sampling).toMatchObject({ budget: 512, eligible: 0, returned: 0, contrast: { rejected: 512 } });

    const text = run(...args, '--diagnose', '--out', 'diagnosed', '--force');
    expect(text.status).toBe(4);
    expect(text.stdout).toMatch(/Strict preflight: no solution for accent #008cb5 in light/);
    expect(text.stdout).toMatch(/onAccent #ffffff \/ accent #008cb5 \(default\) 3\.87 < 4\.5/);
    expect(text.stdout).toMatch(/onAccent \/ accent \(default\) failed in 512 of 512 candidates/);
  }, cliTimeout);

  test('--diagnose 部分足額與足額：保留合格部分，品牌一致列出與原主色的色差', () => {
    const partial = run('counterpart', '--from', '深色 成果/palettes/007.json', '--count', '32', '--diagnose', '--out', 'diagnosed-partial', '--json');
    expect(partial.status).toBe(4);
    const output = JSON.parse(partial.stdout);
    expect(output.counterpartDiagnostics.sampling.returned).toBe(output.pairs.length);
    expect(readdirSync(join(directory, 'diagnosed-partial', 'pairs'))).toHaveLength(output.pairs.length);
    expect(output.counterpartDiagnostics.preflight).toBeUndefined();
    const full = run('counterpart', '--from', '深色 成果/palettes/007.json', '--diagnose', '--out', 'diagnosed-full');
    expect(full.status).toBe(0);
    expect(full.stdout).toMatch(/001 accent #[\da-f]{6} · OKLab difference 0\.\d{4}/);
  }, cliTimeout);

  test('--suggest-accent 另存替代配對：不混入嚴格結果，仍回 4，可直接交給 validate 與 export', () => {
    const args = ['counterpart', '--from', '深色 成果/palettes/007.json', '--strategy', 'strict', '--suggest-accent', '--count', '2'];
    const result = run(...args, '--out', 'suggested', '--json');
    expect(result.status).toBe(4);
    const output = JSON.parse(result.stdout);
    expect(output.pairs).toEqual([]);
    expect(output.report.results).toEqual([]);
    expect(readdirSync(join(directory, 'suggested', 'pairs'))).toEqual([]);
    expect(readdirSync(join(directory, 'suggested', 'suggestions'))).toEqual(['001.json', '002.json']);
    const report = parseAccentSuggestions(read('suggested/accent-suggestions.json'));
    expect(output.accentSuggestions.report).toEqual(report);
    expect(report).toMatchObject({ strategy: 'accent-lightness', original: '#008cb5' });
    const pair = importThemePair(read('suggested/suggestions/001.json'));
    expect(pair.pairId).toBe(report.suggestions[0].pairId);
    expect(pair.dark.id).toBe(read('深色 成果/palettes/007.json').id);
    expect(run('validate', 'suggested/suggestions/001.json').status).toBe(0);
    expect(run('export', 'suggested/suggestions/001.json', '--format', 'css', '--out', 'suggested.css').status).toBe(0);
    // 含替代配對的目錄仍是可辨識的輸出，可用 --force 重跑；未用 --force 則保留舊檔。
    const original = readFileSync(join(directory, 'suggested', 'accent-suggestions.json'), 'utf8');
    expect(run(...args, '--out', 'suggested').status).toBe(1);
    expect(readFileSync(join(directory, 'suggested', 'accent-suggestions.json'), 'utf8')).toBe(original);
    const text = run(...args, '--out', 'suggested', '--force');
    expect(text.status).toBe(4);
    expect(text.stdout).toMatch(/Adjusted accents \(not strict results\) · nearest in the search range/);
    expect(text.stdout).toMatch(/001 #008cb5 → #[\da-f]{6} · OKLab difference 0\.\d{4} · suggestions\/001\.json/);
  }, cliTimeout);

  test('--suggest-accent 沒有結果時，只有每個明度都與固定條件衝突才說無解', () => {
    const args = ['counterpart', '--from', '深色 成果/palettes/007.json', '--strategy', 'strict', '--suggest-accent'];
    // 白色固定色壓在淺色表面上：能否達標取決於取樣到的表面，搜尋沒找到不算證明。
    writeFileSync(join(directory, 'sampled.json'), JSON.stringify({ schemaVersion: 1, modes: { light: { fixedColors: [
      { id: 'logo', hex: '#ffffff', on: ['surface'], minContrast: 3 },
    ] } } }));
    const few = run(...args, '--integration', 'sampled.json', '--candidates', '4', '--out', 'few');
    expect(few.status).toBe(4);
    expect(few.stdout).toMatch(/none found in \d+ trials; a solution may still exist/);
    writeFileSync(join(directory, 'blocked.json'), JSON.stringify({ schemaVersion: 1, modes: { light: { fixedColors: [
      { id: 'logo', hex: '#888888', on: ['surface'], minContrast: 3, textOn: { color: '#999999', minContrast: 4.5 } },
    ] } } }));
    const blocked = run(...args, '--integration', 'blocked.json', '--out', 'blocked');
    expect(blocked.status).toBe(4);
    expect(blocked.stdout).toContain('every lightness of this hue conflicts with a fixed condition');
  }, cliTimeout);

  test('--suggest-accent 只接受嚴格策略；來源不合格回 3；兩者都不寫檔', () => {
    const brand = run('counterpart', '--from', '深色 成果/palettes/007.json', '--suggest-accent', '--out', 'no-suggest');
    expect(brand.status).toBe(2);
    expect(brand.stderr).toMatch(/strict/);
    expect(brand.stdout).toBe('');
    const palette = read('深色 成果/palettes/007.json');
    palette.tokens.text = palette.tokens.background;
    writeFileSync(join(directory, 'broken-suggest.json'), JSON.stringify(palette));
    const broken = run('counterpart', '--from', 'broken-suggest.json', '--strategy', 'strict', '--diagnose', '--suggest-accent', '--out', 'no-suggest', '--json');
    expect(broken.status).toBe(3);
    expect(broken.stdout).toBe('');
    expect(existsSync(join(directory, 'no-suggest'))).toBe(false);
  }, cliTimeout);
});
