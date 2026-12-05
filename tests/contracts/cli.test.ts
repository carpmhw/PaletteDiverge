import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const entry = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));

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
});

test('CLI 對無效模式、部分結果與實際驗證失敗採不同退出碼', () => {
  const directory = mkdtempSync(join(tmpdir(), 'palette-errors-'));
  // 驗證命令列與檔案邊界，而非直接測試內部錯誤對照表。
  const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], {
    cwd: directory, encoding: 'utf8',
  });
  try {
    const light = run('generate', '--mode', 'light', '--out', 'out', '--json');
    expect(light.status).toBe(2);
    expect(light.stderr).toContain('MODE_NOT_SUPPORTED');
    expect(light.stdout).toBe('');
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
});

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
});
