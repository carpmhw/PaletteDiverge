import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { importThemePair } from '../../packages/color-engine/src/index.ts';
import { compareFrameworkCss, exportFrameworkCss } from '../../packages/palette-export/src/index.ts';
import type { FrameworkComparison } from '../../packages/palette-export/src/index.ts';
import { frameworkMappingDraft, parseFrameworkMapping } from '../../packages/palette-schema/src/framework-mapping.ts';
import type { AuditReport, AuditReview } from '../../packages/palette-schema/src/project-audit.ts';
import { frameworkGaps } from '../fixtures/framework-gaps.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const skill = join(repo, 'skills', 'color-exploration');
const cliTimeout = 90_000;
let root: string;
let site: string;
let work: string;
// 一律執行發佈的 bundle，並在沒有 node_modules 的工作目錄啟動，與安裝後的情況相同。
const run = (...args: string[]) => spawnSync(process.execPath, [join(skill, 'scripts', 'color-explore.mjs'), ...args], { cwd: work, encoding: 'utf8' });
const read = (path: string) => readFileSync(path, 'utf8');
// 以檔名、內容雜湊與修改時間記錄整個目錄，任何寫入都看得出來。
const fingerprint = (directory: string) => readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
  const path = join(entry.parentPath, entry.name);
  return [path, createHash('sha256').update(readFileSync(path)).digest('hex'), statSync(path).mtimeMs];
}).sort();

// 隔離的 shadcn/ui 網站：兩側都有既有色、非色彩變數與另一個不相關的檔案。
const globals = `@import "tailwindcss";
@custom-variant dark (&:is(.dark *));

:root {
  --radius: 0.5rem;
  --background: #ffffff;
  --foreground: #1c1f26;
  --primary: #2f6fdf;
  --primary-foreground: #ffffff;
  --muted-foreground: #a6abb5;
  --brand-glow: #ffd479;
}

.dark {
  --background: #111318;
  --foreground: #eceef2;
  --primary: #7ba6f7;
  --primary-foreground: #111318;
}
`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'palette 情境 '));
  site = join(root, '網站');
  work = join(root, '工作區');
  mkdirSync(join(site, 'app'), { recursive: true });
  mkdirSync(work);
  writeFileSync(join(site, 'app', 'globals.css'), globals);
  writeFileSync(join(site, 'app', 'other.css'), '.card { color: #123456; }\n');
  writeFileSync(join(site, 'package.json'), '{"dependencies":{"tailwindcss":"4.3.5"}}');
  cpSync(join(skill, 'assets', 'shadcn-mapping.json'), join(work, 'mapping.json'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('Skill 框架導入情境', () => {
  test('健檢、生成、選定、只匯出，再另行授權套用與複驗；改錯一色能指出偏差', () => {
    const css = join(site, 'app', 'globals.css');
    const before = fingerprint(site);
    // 健檢：先列清單，確認 :root 為淺色後重跑；已知失敗回 3。
    const { review } = JSON.parse(run('audit', css, '--json').stdout) as { review: AuditReview };
    const roles: Record<string, string> = { '--foreground': 'text', '--primary-foreground': 'onAccent', '--muted-foreground': 'textMuted' };
    writeFileSync(join(work, 'review.json'), JSON.stringify({ ...review, entries: review.entries.map((entry) => ({
      ...entry, mode: entry.mode ?? 'light', role: roles[entry.name] ?? (entry.name === '--primary' ? 'accent' : entry.role) })) }));
    const audit = run('audit', css, '--map', 'review.json', '--json');
    expect(audit.status, audit.stderr).toBe(3);
    expect((JSON.parse(audit.stdout) as AuditReport).sides.light!.checks.find(({ foreground, background }) => foreground === 'textMuted' && background === 'background')).toMatchObject({ pass: false });

    // 生成後選定第 2 組；映射與差異先預演，核准後才輸出到工作區。
    expect(run('generate', '--mode', 'both', '--pairing', 'paired', '--seed', '20261205', '--count', '3', '--out', '候選').status).toBe(0);
    const selected = '候選/pairs/002.json';
    const args = ['export', selected, '--format', 'shadcn', '--map', 'mapping.json', '--baseline', css];
    const workspace = fingerprint(work);
    const preview = run(...args, '--dry-run', '--json');
    expect(preview.status, preview.stderr).toBe(0);
    expect(fingerprint(work)).toEqual(workspace);
    const { comparison } = JSON.parse(preview.stdout) as { comparison: FrameworkComparison };
    expect(comparison.sides.light!.extra.map(({ name }) => name)).toEqual(['--radius', '--brand-glow']);
    expect(comparison.sides.light!.changed.map(({ name }) => name)).toContain('--primary');
    const exported = JSON.parse(run(...args, '--out', 'theme.css', '--json').stdout) as { css: string };
    expect(read(join(work, 'theme.css'))).toBe(exported.css);
    expect(run('export', selected, '--format', 'design', '--out', 'DESIGN.md').status).toBe(0);
    expect(Object.keys((JSON.parse(run('validate', selected, '--json').stdout) as { contrast: object }).contrast)).toEqual(['dark', 'light']);
    expect(fingerprint(site)).toEqual(before);

    // 尚未套用時的複驗不得相符；另獲授權後由測試代為修改，只取代兩個核准的區塊，其他變數保留。
    const verify = () => run('compare-css', css, '--theme', selected, '--map', 'mapping.json', '--json');
    expect(verify().status).toBe(3);
    const [light, dark] = [/:root \{\n([\s\S]*?)\n\}/, /\.dark \{\n([\s\S]*?)\n\}/].map((block) => exported.css.match(block)![1]);
    const applied = `@import "tailwindcss";\n@custom-variant dark (&:is(.dark *));\n\n:root {\n  --radius: 0.5rem;\n  --brand-glow: #ffd479;\n${light}\n}\n\n.dark {\n${dark}\n}\n`;
    writeFileSync(css, applied);
    const matched = verify();
    expect(matched.status, matched.stdout.slice(0, 400)).toBe(0);
    expect(JSON.parse(matched.stdout)).toMatchObject({ summary: { matched: true, extra: 2, failed: 0 } });

    // 刻意改錯深色主色，須指出預期與實際值及受影響的色對；淺色維持相符。
    const wanted = dark.match(/--primary: (#[\da-f]{6})/)![1];
    writeFileSync(css, applied.replace(/(\.dark \{[\s\S]*?--primary: )#[\da-f]{6}/, '$1#2a2a2a'));
    const wrong = verify();
    expect(wrong.status).toBe(3);
    const report = JSON.parse(wrong.stdout) as FrameworkComparison;
    expect(report.sides.dark!.changed).toMatchObject([{ name: '--primary', scope: '.dark', expected: wanted, actual: '#2a2a2a' }]);
    expect(report.sides.dark!.checks.filter(({ pass }) => !pass)).toMatchObject([{ foreground: 'primary-foreground', background: 'primary' }]);
    expect(report.sides.light).toMatchObject({ changed: [], missing: [], unresolved: [] });
    writeFileSync(css, globals);
    expect(fingerprint(join(site, 'app')).filter(([path]) => String(path).endsWith('other.css'))).toEqual(before.filter(([path]) => String(path).endsWith('other.css')));
  }, cliTimeout);

  test('只核准深色時不輸出也不核對淺色，套用後淺色區塊逐字不變', () => {
    expect(run('generate', '--mode', 'dark', '--seed', '20261205', '--count', '1', '--out', '單深').status).toBe(0);
    const theme = '單深/palettes/001.json';
    const result = JSON.parse(run('export', theme, '--format', 'shadcn', '--map', 'mapping.json', '--out', 'dark.css', '--json').stdout) as { css: string; uncoveredModes: string[]; comparison: null };
    expect(result).toMatchObject({ uncoveredModes: ['light'], comparison: null });
    expect(result.css).not.toContain(':root');
    const applied = join(work, 'applied.css');
    writeFileSync(applied, globals.slice(0, globals.indexOf('.dark {')) + result.css);
    expect(read(applied)).toContain(globals.slice(globals.indexOf(':root'), globals.indexOf('.dark {')));
    const check = JSON.parse(run('compare-css', applied, '--theme', theme, '--map', 'mapping.json', '--json').stdout) as FrameworkComparison;
    expect(check).toMatchObject({ notCompared: ['light'], summary: { matched: true } });
    expect(check.sides).not.toHaveProperty('light');
  }, cliTimeout);

  test('品牌主色須鎖定時，嚴格保色與維持色相分開比較，選定的一側不變', () => {
    expect(run('generate', '--mode', 'dark', '--seed', '20261205', '--count', '1', '--out', '品牌').status).toBe(0);
    const kept = JSON.parse(read(join(work, '品牌/palettes/001.json'))) as { tokens: Record<string, { hex: string }> };
    for (const strategy of ['strict', 'brand']) {
      const result = run('counterpart', '--from', '品牌/palettes/001.json', '--strategy', strategy, '--count', '1', '--out', strategy);
      expect([0, 4], result.stderr).toContain(result.status);
      if (result.status === 4) continue;
      const pair = JSON.parse(read(join(work, strategy, 'pairs/001.json'))) as Record<'dark' | 'light', typeof kept>;
      expect(pair.dark.tokens).toEqual(kept.tokens);
      if (strategy === 'strict') expect(pair.light.tokens.accent.hex).toBe(kept.tokens.accent.hex);
      expect(run('export', `${strategy}/pairs/001.json`, '--format', 'shadcn', '--map', 'mapping.json', '--dry-run').status).toBe(0);
    }
  }, cliTimeout);

  test('離線 bundle 對三個覆寫樣本回 3，未改動的輸出回 0，報告與原始碼相同', () => {
    const themeFile = join(repo, 'examples', 'explorer', 'theme-pair.json');
    const theme = importThemePair(JSON.parse(read(themeFile)));
    for (const framework of ['tailwind-v4', 'shadcn'] as const) {
      const expected = exportFrameworkCss(theme, frameworkMappingDraft(framework, ['dark', 'light']));
      const map = join(skill, 'assets', framework === 'shadcn' ? 'shadcn-mapping.json' : 'tailwind-mapping.json');
      for (const [css, status] of [['', 0], ...frameworkGaps.filter((gap) => gap.framework === framework).map((gap) => [gap.css, 3] as const)] as const) {
        const file = join(work, '樣本.css');
        writeFileSync(file, `${expected.css}${css}`);
        const result = run('compare-css', file, '--theme', themeFile, '--map', map, '--json');
        expect(result.status, css).toBe(status);
        expect(JSON.parse(result.stdout)).toEqual(JSON.parse(JSON.stringify(compareFrameworkCss(expected, readFileSync(file)))));
      }
    }
  }, cliTimeout);

  test('框架版本或映射不明時不輸出，也不推測', () => {
    const mapping = JSON.parse(read(join(work, 'mapping.json'))) as object;
    writeFileSync(join(work, 'v3.json'), JSON.stringify({ ...mapping, framework: 'tailwind-v3' }));
    writeFileSync(join(work, '無預設.json'), JSON.stringify({ ...mapping, defaultMode: undefined }));
    const before = fingerprint(work);
    for (const map of ['v3.json', '無預設.json']) expect(run('export', join(repo, 'examples/explorer/theme-pair.json'), '--format', 'shadcn', '--map', map, '--out', 'guess.css').status).toBe(2);
    expect(fingerprint(work)).toEqual(before);
  }, cliTimeout);

  test('指引要求先確認框架、分開授權，並禁止擅改網站；文件中的映射可直接使用', () => {
    const guide = read(join(skill, 'SKILL.md'));
    const section = guide.slice(guide.indexOf('**Tailwind CSS v4 or shadcn/ui.**')).split('\n\n')[0];
    for (const phrase of ['state the gap and ask', 'do not guess a mapping, read other projects or install dependencies', '`strict`, `brand` or `similar`',
      'four separate approvals', 'leaving the site unchanged', 'Without a baseline, say that differences could not be checked', 'only if the user permits it',
      'never claim the theme is applied without reading the file']) expect(section).toContain(phrase);
    const reference = read(join(skill, 'references', 'frameworks.md'));
    const [example] = [...reference.matchAll(/```json\n([\s\S]*?)```/g)].map(([, json]) => parseFrameworkMapping(JSON.parse(json)));
    expect(example.modes.dark!.variables).toHaveLength(3);
    // bundle 不得含有框架程式或在執行時引用。
    expect(read(join(skill, 'scripts', 'color-explore.mjs'))).not.toMatch(/from\s*["']tailwindcss|require\(["']tailwindcss|@tailwind /);
    expect(read(join(skill, 'THIRD-PARTY-LICENSES.txt'))).not.toMatch(/tailwindcss|shadcn/i);
  });
});
