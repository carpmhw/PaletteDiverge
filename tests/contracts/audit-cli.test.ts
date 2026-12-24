import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { auditProjectCss, canonicalJson, inventoryProjectCss } from '../../packages/color-engine/src/index.ts';
import { auditReportSchema } from '../../packages/palette-schema/src/project-audit.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const examples = join(repo, 'examples', 'explorer');
// 每個測試循序啟動多個 CLI 子程序；只放寬這類整合測試的逾時。
const cliTimeout = 60_000;
let directory: string;
// 實際啟動 Node 入口，以退出碼與標準輸出作為證據。
const run = (...args: string[]) => spawnSync(process.execPath, [join(repo, 'apps/cli/src/index.ts'), ...args], { cwd: directory, encoding: 'utf8' });
const write = (name: string, value: unknown) => writeFileSync(join(directory, name), typeof value === 'string' ? value : JSON.stringify(value));

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'palette 健檢 '));
  copyFileSync(join(examples, 'site.css'), join(directory, '網站 樣式.css'));
  copyFileSync(join(examples, 'site-review.json'), join(directory, '審閱.json'));
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('audit 命令', () => {
  test('先列清單：純 JSON、附審閱草稿，來源不變且不寫檔', () => {
    const before = readFileSync(join(directory, '網站 樣式.css'));
    const files = readdirSync(directory);
    const result = run('audit', '網站 樣式.css', '--json');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${canonicalJson(inventoryProjectCss(before))}\n`);
    const text = run('audit', '網站 樣式.css');
    expect(text.status).toBe(0);
    expect(text.stdout).toMatch(/^15 color variables · 2 skipped · 9 need a mode$/m);
    expect(text.stdout).toMatch(/^ {2}line 3 :root --background #ffffff · mode to confirm · background$/m);
    expect(text.stdout).toMatch(/^ {2}line 12 --overlay: function$/m);
    expect(readFileSync(join(directory, '網站 樣式.css'))).toEqual(before);
    expect(readdirSync(directory)).toEqual(files);
  }, cliTimeout);

  test('人讀清單列出與 HEX 不同的原值，且不輸出來源中的控制字元', () => {
    write('raw.css', ':root{--a:#ABCDEFFF !important;--b:var(\n--a);\u001bc\u001b[31m]color\nFAKE 0 of 9 failed:#445566}');
    const { stdout, status } = run('audit', 'raw.css');
    expect(status).toBe(0);
    expect(stdout).toMatch(/^ {2}line 1 :root --a #abcdef from #ABCDEFFF !important · /m);
    expect(stdout).toMatch(/^ {2}line 1 :root --b #abcdef from var\( --a\) · /m);
    expect(stdout).not.toContain('\u001b');
    expect(stdout).not.toContain('FAKE');
  }, cliTimeout);

  test('必檢失敗回 3 但仍輸出完整報告；人讀摘要不宣稱合格', () => {
    const result = run('audit', '網站 樣式.css', '--map', '審閱.json', '--json');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(3);
    const css = readFileSync(join(directory, '網站 樣式.css'));
    const report = auditReportSchema.parse(JSON.parse(result.stdout));
    expect(result.stdout).toBe(`${canonicalJson(auditProjectCss(css, JSON.parse(readFileSync(join(directory, '審閱.json'), 'utf8'))))}\n`);
    expect(report.summary).toMatchObject({ outcome: 'failed', failed: 2, complete: false });
    const text = run('audit', '網站 樣式.css', '--map', '審閱.json');
    expect(text.status).toBe(3);
    expect(text.stdout).toMatch(/^2 of 14 checked pairs failed · 28 unverified · incomplete$/m);
    expect(text.stdout).toMatch(/light textMuted \/ background \(default\) #8a8f99 on #ffffff 3\.24 < 4\.5/);
    expect(text.stdout).toMatch(/not a whole-site result/);
    expect(text.stdout).not.toMatch(/\bpass(ed)?\b/i);
  }, cliTimeout);

  test('指定底層上看不見的填色回 3，失敗與未驗證分開計數', () => {
    write('fill.css', '.dark{--background:#ffffff;--surface:#000000;--accent:#ffffff80;--on-accent:#000000}');
    const { review } = inventoryProjectCss(readFileSync(join(directory, 'fill.css')));
    write('fill.json', { ...review, entries: review.entries.map((entry) => (entry.role === 'accent' ? { ...entry, over: 'background' } : entry)) });
    const result = run('audit', 'fill.css', '--map', 'fill.json', '--json');
    expect(result.status).toBe(3);
    const report = auditReportSchema.parse(JSON.parse(result.stdout));
    expect(report.summary).toMatchObject({ outcome: 'failed', failed: 1, unverified: report.sides.dark!.unverified.length });
    expect(report.summary.unverified).toBeGreaterThan(0);
    expect(run('audit', 'fill.css', '--map', 'fill.json').stdout).toMatch(/^ {2}dark accent \/ background \(default\) #ffffff80 on #ffffff 1\.00 < 3$/m);
  }, cliTimeout);

  test('只有無效規則，或審閱清單仍指向失效宣告時回 2', () => {
    write('invalid.css', '.dark, {--text:#ffffff}\n.dark, :unknown {--text:#ffffff}');
    const listing = run('audit', 'invalid.css', '--json');
    expect(listing.status).toBe(2);
    expect(listing.stdout).toBe('');
    expect(listing.stderr).toMatch(/No supported color variables[\s\S]+line 1: syntax[\s\S]+line 1 --text: syntax[\s\S]+line 2: syntax/);
    write('partly.css', '.dark, {--text:#ffffff}\n.dark{--background:#000000;--copy:var(--text)}');
    const { review } = inventoryProjectCss(readFileSync(join(directory, 'partly.css')));
    write('partly.json', { ...review, entries: [{ line: 1, column: 9, scope: '.dark', name: '--text', mode: 'dark', role: 'text' }, ...review.entries] });
    const stale = run('audit', 'partly.css', '--map', 'partly.json', '--json');
    expect(stale.status).toBe(2);
    expect(stale.stdout).toBe('');
    expect(stale.stderr).toMatch(/Line 1: --text \(\.dark\) is not in the CSS\. List the variables again/);
  }, cliTimeout);

  test('沒有已知失敗回 0，未驗證另計', () => {
    write('pass.css', '.dark{--background:#000000;--text:#ffffff}');
    write('pass.json', inventoryProjectCss(readFileSync(join(directory, 'pass.css'))).review);
    const result = run('audit', 'pass.css', '--map', 'pass.json', '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).summary).toMatchObject({ outcome: 'no-known-failures', failed: 0, complete: false });
  }, cliTimeout);

  test('輸入錯誤回 2 且標準輸出為空；檔案 I/O 錯誤回 1', () => {
    write('large.css', `:root{--a:#112233}${' '.repeat(256 * 1024)}`);
    writeFileSync(join(directory, 'latin.css'), new Uint8Array([0x3a, 0xff]));
    write('none.css', ':root{\n--a:rgb(1 2 3);\n}');
    write('changed.css', `${readFileSync(join(directory, '網站 樣式.css'), 'utf8')}\n`);
    write('broken.json', '{');
    mkdirSync(join(directory, 'folder.css'));
    const cases: [string[], number, RegExp][] = [
      [['large.css'], 2, /exceeds 256 KiB/], [['latin.css'], 2, /not valid UTF-8/], [['none.css'], 2, /No supported color variables[\s\S]+line 2 --a: function/],
      [['changed.css', '--map', '審閱.json'], 2, /changed since this review/], [['網站 樣式.css', '--map', 'broken.json'], 2, /Invalid JSON/],
      [['網站 樣式.css', '--unknown'], 2, /unknown option/], [['missing.css'], 1, /ENOENT/], [['folder.css'], 1, /EISDIR|EPERM/], [['網站 樣式.css', '--map', 'missing.json'], 1, /ENOENT/],
    ];
    for (const [args, status, message] of cases) {
      const result = run('audit', ...args, '--json');
      expect(result.status, args.join(' ')).toBe(status);
      expect(result.stderr).toMatch(message);
      expect(result.stdout).toBe('');
    }
  }, cliTimeout);
});
