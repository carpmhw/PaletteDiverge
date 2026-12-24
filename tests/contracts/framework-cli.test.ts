import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { canonicalJson, importThemePair } from '../../packages/color-engine/src/index.ts';
import { compareFrameworkCss, exportFrameworkCss } from '../../packages/palette-export/src/index.ts';
import type { FrameworkComparison } from '../../packages/palette-export/src/index.ts';
import { frameworkMappingDraft, parseFrameworkMapping } from '../../packages/palette-schema/src/framework-mapping.ts';
import { frameworkGaps } from '../fixtures/framework-gaps.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const examples = join(repo, 'examples', 'explorer');
const cliTimeout = 60_000;
let directory: string;
const run = (...args: string[]) => spawnSync(process.execPath, [join(repo, 'apps/cli/src/index.ts'), ...args], { cwd: directory, encoding: 'utf8' });
const read = (name: string) => readFileSync(join(directory, name), 'utf8');
const write = (name: string, value: unknown) => writeFileSync(join(directory, name), typeof value === 'string' ? value : JSON.stringify(value));
const pair = importThemePair(JSON.parse(readFileSync(join(examples, 'theme-pair.json'), 'utf8')));

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'palette 框架 '));
  for (const name of ['theme-pair.json', 'shadcn-mapping.json', 'tailwind-mapping.json', 'site.css', 'mapping.json', 'project.json']) copyFileSync(join(examples, name), join(directory, name));
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('框架格式匯出', () => {
  test('範例映射與草稿相同', () => {
    for (const [name, framework] of [['shadcn-mapping.json', 'shadcn'], ['tailwind-mapping.json', 'tailwind-v4']] as const) {
      expect(parseFrameworkMapping(JSON.parse(read(name)))).toEqual(frameworkMappingDraft(framework, ['dark', 'light']));
    }
  });

  test.each([['shadcn', 'shadcn-mapping.json'], ['tailwind-v4', 'tailwind-mapping.json']] as const)('%s 預演不寫檔，正式輸出與預演及函式庫相同', (framework, map) => {
    const expected = exportFrameworkCss(pair, frameworkMappingDraft(framework, ['dark', 'light']));
    const files = readdirSync(directory);
    const preview = run('export', 'theme-pair.json', '--format', framework, '--map', map, '--baseline', 'site.css', '--dry-run', '--json');
    expect([preview.status, preview.stderr]).toEqual([0, '']);
    const comparison = compareFrameworkCss(expected, readFileSync(join(directory, 'site.css')));
    expect(preview.stdout).toBe(`${canonicalJson({ path: null, format: framework, id: pair.pairId, ...expected, comparison })}\n`);
    expect(readdirSync(directory)).toEqual(files);
    const text = run('export', 'theme-pair.json', '--format', framework, '--map', map, '--dry-run');
    expect(text.stdout).toContain(expected.css);
    expect(text.stdout).toContain('No baseline was given, so differences from the site were not checked.');
    const out = `${framework}.css`;
    expect(run('export', 'theme-pair.json', '--format', framework, '--map', map, '--out', out).status).toBe(0);
    expect(read(out)).toBe(expected.css);
    // 既有輸出須明確指定 --force 才會取代。
    write(out, 'kept');
    expect(run('export', 'theme-pair.json', '--format', framework, '--map', map, '--out', out).status).toBe(1);
    expect(read(out)).toBe('kept');
    expect(run('export', 'theme-pair.json', '--format', framework, '--map', map, '--out', out, '--force').status).toBe(0);
    expect(read(out)).toBe(expected.css);
  }, cliTimeout);

  test('無效映射與參數搭配回傳 2，且不寫檔', () => {
    const draft = JSON.parse(read('shadcn-mapping.json')) as { modes: { dark: { variables: { name: string; role: string }[] } } };
    write('重複.json', { ...draft, modes: { dark: { variables: [...draft.modes.dark.variables, { name: 'ring', role: 'accent' }] } } });
    write('單深.json', { ...draft, modes: { dark: draft.modes.dark } });
    const base = ['export', 'theme-pair.json', '--format', 'shadcn', '--out', 'never.css'];
    for (const [args, message] of [
      [[...base, '--map', '重複.json'], /unique[\s\S]*modes\.dark/],
      [[...base, '--map', '單深.json'], /does not cover light/],
      [[...base, '--map', 'mapping.json'], /framework/],
      [[...base, '--map', 'tailwind-mapping.json'], /tailwind-v4, not shadcn/],
      [base, /--map/],
      [[...base, '--map', 'shadcn-mapping.json', '--dry-run'], /either --out or --dry-run/],
      [['export', 'theme-pair.json', '--format', 'shadcn', '--map', 'shadcn-mapping.json'], /either --out or --dry-run/],
      [['export', 'theme-pair.json', '--format', 'css', '--baseline', 'site.css', '--out', 'never.css'], /only with --format/],
      [['export', 'theme-pair.json', '--format', 'css'], /--out/],
      [['export', '.', '--format', 'shadcn', '--map', 'shadcn-mapping.json', '--out', 'never.css'], /one palette or pair/],
      [['export', 'theme-pair.json', '--format', 'tailwind-v3', '--map', 'tailwind-mapping.json', '--out', 'never.css'], /tailwind-v4/],
    ] as const) {
      const result = run(...args);
      expect([result.status, result.stdout], args.join(' ')).toEqual([2, '']);
      expect(result.stderr).toMatch(message);
    }
    expect(existsSync(join(directory, 'never.css'))).toBe(false);
    write('控制.json', { ...draft, '\u001b[31mred': 1 });
    const { stderr } = run(...base, '--map', '控制.json');
    expect(stderr).toMatch(/\[31mred/);
    expect(stderr).not.toContain('\u001b');
  }, cliTimeout);

  test('驗證失敗回傳 3 並指出模式；基準無法讀取或輸出等於來源時都不寫檔', () => {
    write('嚴格.json', { schemaVersion: 1, modes: { light: { maxChroma: { accent: 0 } } } });
    const base = ['export', 'theme-pair.json', '--format', 'shadcn', '--map', 'shadcn-mapping.json'];
    const failed = run(...base, '--integration', '嚴格.json', '--out', 'never.css');
    expect([failed.status, failed.stdout]).toEqual([3, '']);
    expect(failed.stderr).toMatch(/VALIDATION_FAILED: Project checks failed for light; .* Failed: maxChroma\.accent\./);
    expect(run(...base, '--baseline', 'absent.css', '--out', 'never.css').status).toBe(1);
    expect(existsSync(join(directory, 'never.css'))).toBe(false);
    const site = read('site.css');
    const replaced = run(...base, '--baseline', 'site.css', '--out', './site.css', '--force');
    expect(replaced.status).toBe(2);
    expect(replaced.stderr).toMatch(/would replace the source file/);
    expect(read('site.css')).toBe(site);
  }, cliTimeout);

  test('compare-css 重讀套用後的檔案：相符回 0，偏差回 3 並列出預期與實際值，檔案不變', () => {
    const { css } = exportFrameworkCss(pair, frameworkMappingDraft('shadcn', ['dark', 'light']));
    write('套用 完成.css', `@import "tailwindcss";\n${css}`);
    const args = ['--theme', 'theme-pair.json', '--map', 'shadcn-mapping.json'];
    const matched = run('compare-css', '套用 完成.css', ...args);
    expect([matched.status, matched.stderr]).toEqual([0, '']);
    expect(matched.stdout).toMatch(/^Every exported variable matches this file\.\n[\s\S]*component usage were not checked\.$/m);
    const wrong = css.replace(`--primary: ${pair.dark.tokens.accent.hex}`, '--primary: #123456').replace(/(\.dark \{[\s\S]*?)--ring: #[\da-f]+/, '$1--\u202e\u200bbidi: #abcdef;\n  --ring: \u001b[31mred');
    write('偏差.css', wrong);
    const result = run('compare-css', '偏差.css', ...args, '--json');
    expect([result.status, result.stderr]).toEqual([3, '']);
    expect(JSON.parse(result.stdout)).toMatchObject({ summary: { changed: 1, unresolved: 1, matched: false }, sides: { dark: { changed: [{ name: '--primary', actual: '#123456', expected: pair.dark.tokens.accent.hex }] } } });
    const text = run('compare-css', '偏差.css', ...args);
    expect(text.stdout).toMatch(/^This file does not fully match the export\.$/m);
    expect(text.stdout).toMatch(new RegExp(`\\.dark --primary: #123456, proposed ${pair.dark.tokens.accent.hex}`));
    expect(text.stdout).toMatch(/\.dark --bidi$/m);
    for (const char of ['\u001b', '\u200b', '\u202e']) expect(text.stdout).not.toContain(char);
    expect(read('偏差.css')).toBe(wrong);
  }, cliTimeout);

  test('舊式 HSL 模板在差異中明示不相容', () => {
    write('舊.css', '@layer base { :root { --primary: 222.2 47.4% 11.2%; } }');
    const { status, stdout } = run('export', 'theme-pair.json', '--format', 'shadcn', '--map', 'shadcn-mapping.json', '--baseline', '舊.css', '--dry-run');
    expect(status).toBe(0);
    expect(stdout).toMatch(/line 1 :root --primary: channels/);
    expect(stdout).toMatch(/^Incompatible: this file uses color channels/m);
  }, cliTimeout);

  test.each(frameworkGaps)('$name 的覆寫：複驗回 3 並指出位置，色對只列未驗證，檔案不變', ({ framework, css, variable, list, pair: colors, modes }) => {
    const { css: exported } = exportFrameworkCss(pair, frameworkMappingDraft(framework, ['dark', 'light']));
    const map = framework === 'shadcn' ? 'shadcn-mapping.json' : 'tailwind-mapping.json';
    const args = ['--theme', 'theme-pair.json', '--map', map];
    write('覆寫.css', `${exported}${css}\n`);
    const result = run('compare-css', '覆寫.css', ...args, '--json');
    expect([result.status, result.stderr]).toEqual([3, '']);
    const report = JSON.parse(result.stdout) as FrameworkComparison;
    const line = exported.split('\n').length;
    const places = list === 'elsewhere' ? report.elsewhere : report.sides.dark!.unresolved;
    expect(places).toMatchObject([{ name: variable, line }]);
    for (const mode of ['dark', 'light'] as const) {
      const unverified = report.sides[mode]!.unverified.map(({ foreground, background }) => `${foreground} / ${background}`);
      expect(unverified.includes(colors), mode).toBe((modes as readonly string[]).includes(mode));
    }
    const text = run('compare-css', '覆寫.css', ...args);
    expect(text.status).toBe(3);
    expect(text.stdout).toMatch(/^This file does not fully match the export\.$/m);
    expect(text.stdout).toMatch(new RegExp(`line ${line} .*${variable}`));
    expect(text.stdout).toContain(`    ${colors}\n`);
    expect(text.stdout.includes('needs @theme inline with the same variable')).toBe(framework === 'tailwind-v4');
    // 匯出前的基準差異用同一套判定。
    const baseline = run('export', 'theme-pair.json', '--format', framework, '--map', map, '--baseline', '覆寫.css', '--dry-run', '--json');
    expect((JSON.parse(baseline.stdout) as { comparison: FrameworkComparison }).comparison).toEqual(report);
    expect(read('覆寫.css')).toBe(`${exported}${css}\n`);
  }, cliTimeout);

  test('專用別名改為 inline 且引用正確時回 0，指向其他變數時回 3', () => {
    const { css } = exportFrameworkCss(pair, frameworkMappingDraft('tailwind-v4', ['dark', 'light']));
    for (const [variable, status] of [['--pd-accent', 0], ['--pd-link', 3]] as const) {
      write('專用.css', `${css}@theme inline { --background-color-accent: var(${variable}); }\n`);
      expect(run('compare-css', '專用.css', '--theme', 'theme-pair.json', '--map', 'tailwind-mapping.json').status, variable).toBe(status);
    }
  }, cliTimeout);
});
