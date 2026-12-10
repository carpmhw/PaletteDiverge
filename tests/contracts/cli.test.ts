import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const entry = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
// 每個測試會循序啟動十多個 CLI 子程序；CI runner 核心少、Windows 啟動慢，預設 5 秒會間歇逾時。
// 只放寬這類整合測試，單元測試仍保留預設上限以察覺效能退化。
const cliTimeout = 30_000;

test('CLI 以 JSON 輸出處理跨平台路徑、明確排除與覆寫', () => {
  const directory = mkdtempSync(join(tmpdir(), 'palette 測試 '));
  // 每次呼叫實際 Node 入口，以退出碼與檔案作為整合證據。
  const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], {
    cwd: directory, encoding: 'utf8',
  });
  try {
    const flags = ['generate', '--mode', 'dark', '--seed', '20261205', '--candidates', '128', '--count', '4', '--out', '色彩 成果', '--json'];
    const generated = run(...flags);
    expect(generated.stderr).toBe('');
    expect(generated.status).toBe(0);
    expect(JSON.parse(generated.stdout).palettes).toHaveLength(4);
    const palette = join(directory, '色彩 成果', 'palettes', '001.json');
    const original = readFileSync(palette, 'utf8');
    expect(run(...flags).status).toBe(1);
    expect(readFileSync(palette, 'utf8')).toBe(original);
    const excluded = join(directory, '拒絕色彩.json');
    writeFileSync(excluded, JSON.stringify([JSON.parse(original).fingerprint]));
    expect(run(...flags, '--exclude', excluded, '--force').status).toBe(0);
    expect(JSON.parse(readFileSync(palette, 'utf8')).id).not.toBe(JSON.parse(original).id);
    expect(run('validate', palette, '--json').status).toBe(0);
    expect(run('compare', palette, palette, '--json').stdout).toContain('"distance":0');
    expect(run('preview', '色彩 成果', '--out', '比較.html').status).toBe(0);
    expect(run('export', palette, '--format', 'css', '--out', '夜色.css').status).toBe(0);
    expect(readFileSync(join(directory, '夜色.css'), 'utf8')).toContain('[data-theme="dark"]');
    expect(readdirSync(directory).some((name) => name.startsWith('.palette-stage-'))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, cliTimeout);

test('CLI 對無效模式、部分結果與實際驗證失敗採不同退出碼', () => {
  const directory = mkdtempSync(join(tmpdir(), 'palette-errors-'));
  // 驗證命令列與檔案邊界，而非直接測試內部錯誤對照表。
  const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], {
    cwd: directory, encoding: 'utf8',
  });
  try {
    const invalidMode = run('generate', '--mode', 'unknown', '--out', 'out', '--json');
    expect(invalidMode.status).toBe(2);
    expect(invalidMode.stderr).toContain('INVALID_INPUT');
    expect(invalidMode.stdout).toBe('');
    const partial = run('generate', '--seed', '20261205', '--candidates', '1', '--out', 'out', '--json');
    expect(partial.status).toBe(4);
    const result = JSON.parse(partial.stdout);
    expect(result.palettes).toHaveLength(1);
    const palette = result.palettes[0];
    palette.tokens.onAccent = palette.tokens.accent;
    const invalid = join(directory, 'invalid.json');
    writeFileSync(invalid, JSON.stringify(palette));
    const validation = run('validate', invalid, '--json');
    expect(validation.status).toBe(3);
    expect(JSON.parse(validation.stdout).pass).toBe(false);
    palette.tokens.onAccent = { ...palette.tokens.accent, oklch: 'oklch(0 0 0)' };
    writeFileSync(invalid, JSON.stringify(palette));
    expect(run('export', invalid, '--format', 'json', '--out', 'updated.json').status).toBe(0);
    const rebuilt = JSON.parse(readFileSync(join(directory, 'updated.json'), 'utf8'));
    expect(rebuilt.tokens.onAccent).toEqual(palette.tokens.accent);
    expect(rebuilt.id).not.toBe(palette.id);
    expect(rebuilt.fingerprint.id).toBe(rebuilt.id);
    expect(rebuilt.tokenHash).not.toBe(palette.tokenHash);
    expect(rebuilt.engineVersion).toBe(palette.engineVersion);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, cliTimeout);

test('CLI 產出雙主題及 scoped 匯出，並保留各模式的不足診斷', () => {
  const directory = mkdtempSync(join(tmpdir(), 'palette-dual-'));
  // 在暫存專案呼叫正式 CLI，驗證寫入的配對資料可獨立讀回。
  const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8' });
  try {
    const light = run('generate', '--mode', 'light', '--seed', '20261205', '--count', '1', '--out', 'single', '--json');
    expect(light.status).toBe(0);
    expect(JSON.parse(light.stdout).palettes[0].mode).toBe('light');
    const paired = run('generate', '--mode', 'both', '--pairing', 'paired', '--count', '2', '--seed', '20261205', '--out', 'pair', '--json');
    expect(paired.status).toBe(0);
    const [first] = JSON.parse(paired.stdout).pairs;
    expect(first).toMatchObject({ strategy: 'paired', dark: { mode: 'dark' }, light: { mode: 'light' } });
    const path = 'pair/pairs/001.json';
    const validation = run('validate', path, '--json');
    expect(validation.status).toBe(0);
    expect(JSON.parse(validation.stdout).contrast).toMatchObject({ dark: first.dark.contrast, light: first.light.contrast });
    expect(JSON.parse(readFileSync(join(directory, 'pair/palettes/001-light.json'), 'utf8'))).toEqual(first.light);
    expect(run('export', path, '--format', 'json', '--out', 'roundtrip.json').status).toBe(0);
    expect(JSON.parse(readFileSync(join(directory, 'roundtrip.json'), 'utf8'))).toEqual(first);
    expect(run('export', path, '--format', 'css', '--out', 'both.css').status).toBe(0);
    const css = readFileSync(join(directory, 'both.css'), 'utf8');
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('[data-theme="light"]');
    expect(run('export', path, '--format', 'dtcg', '--out', 'both.tokens.json').status).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(join(directory, 'both.tokens.json'), 'utf8')))).toEqual(['dark', 'light']);
    const partial = run('generate', '--mode', 'both', '--pairing', 'independent', '--candidates', '1', '--seed', 'pair-check', '--out', 'partial', '--json');
    expect(partial.status).toBe(4);
    expect(JSON.parse(partial.stdout).diagnostics).toMatchObject({ dark: { generated: 1 }, light: { generated: 1 } });
    expect(run('preview', 'partial', '--out', 'partial.html').status).toBe(0);
    expect(readFileSync(join(directory, 'partial.html'), 'utf8')).toContain('Theme Pair Preview');
    expect(run('generate', '--seed', '20261205', '--count', '1', '--out', 'pair', '--force').status).toBe(0);
    expect(existsSync(join(directory, path))).toBe(false);
    writeFileSync(join(directory, 'locks.json'), JSON.stringify({ background: '#ffffff', text: '#ffffff' }));
    expect(run('generate', '--mode', 'light', '--out', 'empty-light', '--locks', 'locks.json', '--candidates', '1').status).toBe(4);
    expect(run('preview', 'empty-light', '--out', 'empty-light.html').status).toBe(0);
    expect(readFileSync(join(directory, 'empty-light.html'), 'utf8')).toContain('Light Palette Preview');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, cliTimeout);

test('--force 只替換 PaletteDiverge 輸出，並可復原未完整切換的輸出', () => {
  const directory = mkdtempSync(join(tmpdir(), 'palette-recovery-'));
  const out = join(directory, 'colors');
  const flags = [entry, 'generate', '--seed', '20261205', '--count', '1', '--out', out];
  try {
    mkdirSync(out);
    writeFileSync(join(out, 'manifest.json'), '{"name":"unrelated"}');
    expect(spawnSync(process.execPath, [...flags, '--force'], { encoding: 'utf8' }).status).toBe(1);
    expect(readFileSync(join(out, 'manifest.json'), 'utf8')).toBe('{"name":"unrelated"}');
    rmSync(out, { recursive: true });
    expect(spawnSync(process.execPath, flags, { encoding: 'utf8' }).status).toBe(0);
    writeFileSync(join(out, 'project-notes.txt'), 'Keep my notes');
    expect(spawnSync(process.execPath, [...flags, '--force'], { encoding: 'utf8' }).status).toBe(1);
    expect(readFileSync(join(out, 'project-notes.txt'), 'utf8')).toBe('Keep my notes');
    rmSync(join(out, 'project-notes.txt'));
    const original = readFileSync(join(out, 'manifest.json'), 'utf8');
    renameSync(out, `${out}.palette-backup`);
    expect(spawnSync(process.execPath, flags, { encoding: 'utf8' }).status).toBe(1);
    expect(readFileSync(join(out, 'manifest.json'), 'utf8')).toBe(original);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, cliTimeout);

test('preview --template 讀取自訂範本檔，並在不合規或缺少 review 版面時回傳 2', () => {
  const directory = mkdtempSync(join(tmpdir(), 'palette-template-'));
  const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8' });
  const example = fileURLToPath(new URL('../../skills/color-exploration/assets/template-example.html', import.meta.url));
  try {
    expect(run('generate', '--mode', 'dark', '--seed', '20261205', '--count', '12', '--out', 'out').status).toBe(0);
    const ok = run('preview', 'out', '--layout', 'review', '--template', example, '--out', 'ok.html');
    expect(ok.status).toBe(0);
    expect(readFileSync(join(directory, 'ok.html'), 'utf8').match(/<iframe /g)).toHaveLength(12);
    const grid = run('preview', 'out', '--template', example, '--out', 'grid.html');
    expect(grid.status).toBe(2);
    expect(grid.stderr).toContain('A custom template requires --layout review.');
    expect(existsSync(join(directory, 'grid.html'))).toBe(false);
    writeFileSync(join(directory, 'bad.html'), '<p>ok</p>\n<img src="https://example.com/a.png">');
    const bad = run('preview', 'out', '--layout', 'review', '--template', 'bad.html', '--out', 'bad-out.html');
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('Template line 2:');
    expect(run('preview', 'out', '--layout', 'review', '--template', 'admin', '--out', 'admin.html').status).toBe(0);
    expect(readFileSync(join(directory, 'admin.html'), 'utf8')).not.toContain('<iframe');
    expect(run('preview', 'out', '--layout', 'review', '--template', 'missing.html', '--out', 'm.html').status).not.toBe(0);
    const pair = run('generate', '--mode', 'both', '--seed', '20261205', '--count', '2', '--out', 'pairs');
    expect(pair.status).toBe(0);
    expect(run('preview', 'pairs', '--layout', 'review', '--template', example, '--out', 'pairs.html').status).toBe(0);
    expect(readFileSync(join(directory, 'pairs.html'), 'utf8').match(/<iframe /g)).toHaveLength(4);
    // 設計寬度只收 320–2560 的整數，且只能搭配自訂範本檔。
    for (const width of ['319', '2561', '12.5', 'abc', '']) {
      const wrong = run('preview', 'out', '--layout', 'review', '--template', example, '--template-width', width, '--out', `w-${width}.html`);
      expect(wrong.status).toBe(2);
      expect(wrong.stderr).toContain('--template-width must be an integer from 320 to 2560.');
    }
    for (const template of [['--template', 'admin'], []]) {
      const unpaired = run('preview', 'out', '--layout', 'review', ...template, '--template-width', '1024', '--out', 'unpaired.html');
      expect(unpaired.status).toBe(2);
      expect(unpaired.stderr).toContain('--template-width requires a custom template file.');
    }
    expect(run('preview', 'out', '--layout', 'review', '--template', example, '--template-width', '390', '--out', 'w390.html').status).toBe(0);
    for (const width of ['320', '2560']) {
      expect(run('preview', 'out', '--layout', 'review', '--template', example, '--template-width', width, '--out', `edge-${width}.html`).status).toBe(0);
    }
    expect(readFileSync(join(directory, 'w390.html'), 'utf8').match(/<iframe [^>]*width="390"/g)).toHaveLength(12);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, cliTimeout);

test('generate --anchors 接受色彩資料集物件，拒絕空的 colors', () => {
  const directory = mkdtempSync(join(tmpdir(), 'palette-anchors-'));
  const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8' });
  try {
    writeFileSync(join(directory, 'anchors.json'), JSON.stringify({ colors: ['#5e6ad2'], source: 's', license: 'l' }));
    const flags = ['generate', '--mode', 'dark', '--seed', '20261211', '--count', '1', '--anchors', 'anchors.json'];
    expect(run(...flags, '--out', 'out').status).toBe(0);
    expect(existsSync(join(directory, 'out', 'anchor-report.json'))).toBe(true);
    writeFileSync(join(directory, 'anchors.json'), JSON.stringify({ colors: [] }));
    expect(run(...flags, '--out', 'empty').status).toBe(2);
    writeFileSync(join(directory, 'anchors.json'), JSON.stringify({ colors: ['#5e6ad2ff'] }));
    const translucent = run(...flags, '--out', 'translucent');
    expect(translucent.status).toBe(2);
    expect(translucent.stderr).toContain('#RRGGBB');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, cliTimeout);
