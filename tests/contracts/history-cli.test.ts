import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { exploreThemes, rejectedFingerprints } from '../../packages/color-engine/src/index.ts';
import type { History } from '../../packages/palette-schema/src/index.ts';

const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
// 啟動 CLI 子程序的測試在少核心的 CI runner 上可能超過預設 5 秒，只對這類測試放寬上限。
const cliTimeout = 30_000;

test('CLI 交換雙主題歷史、查詢、刪除及清空', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'palette history '));
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1, candidates: 64 });
  if (!('pairs' in result)) throw new Error('Expected a theme pair.');
  const [pair] = result.pairs;
  expect(pair).toBeDefined();
  // 實際呼叫 CLI，驗證命令生成的交換檔能保留配對與狀態。
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'history', ...args], { cwd, encoding: 'utf8' });
  try {
    writeFileSync(join(cwd, 'pair.json'), JSON.stringify(pair));
    expect(run('list').status).toBe(2);
    expect(run('add', 'pair.json', '--file', 'history.json', '--status', 'rejected').status).toBe(0);
    const stored = JSON.parse(readFileSync(join(cwd, 'history.json'), 'utf8'));
    expect(stored).toMatchObject({ schemaVersion: 1, entries: [{ status: 'rejected', createdAt: expect.any(String), theme: pair }] });
    expect(JSON.parse(run('list', '--file', 'history.json', '--status', 'accepted').stdout).entries).toEqual([]);
    writeFileSync(join(cwd, 'history.json.palette-history-lock'), '');
    expect(run('add', 'pair.json', '--file', 'history.json').status).toBe(1);
    expect(JSON.parse(readFileSync(join(cwd, 'history.json'), 'utf8'))).toEqual(stored);
    rmSync(join(cwd, 'history.json.palette-history-lock'));
    expect(run('export', '--file', 'history.json', '--out', 'exchange.json').status).toBe(0);
    writeFileSync(join(cwd, 'exchange.json.palette-history-lock'), '');
    expect(run('export', '--file', 'history.json', '--out', 'exchange.json', '--force').status).toBe(1);
    rmSync(join(cwd, 'exchange.json.palette-history-lock'));
    expect(run('import', 'exchange.json', '--file', 'restored.json').status).toBe(0);
    expect(JSON.parse(run('list', '--file', 'restored.json').stdout)).toEqual(stored);
    expect(run('delete', stored.entries[0].id, '--file', 'restored.json').status).toBe(0);
    expect(JSON.parse(run('list', '--file', 'restored.json').stdout).entries).toEqual([]);
    expect(run('clear', '--file', 'history.json', '--yes').status).toBe(0);
    expect(JSON.parse(run('list', '--file', 'history.json').stdout).entries).toEqual([]);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}, cliTimeout);

test('拒絕的雙主題保留各模式指紋，已接受的方案不加入排除', () => {
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 });
  if (!('pairs' in result)) throw new Error('Expected a theme pair.');
  const [pair] = result.pairs;
  const record = { id: '00000000-0000-4000-8000-000000000001', createdAt: '2026-12-06T00:00:00.000Z', theme: pair };
  const document: History = { schemaVersion: 1, entries: [{ ...record, status: 'accepted' }] };
  expect(rejectedFingerprints(document)).toEqual([]);
  document.entries[0].status = 'rejected';
  expect(rejectedFingerprints(document)).toEqual([pair.dark.fingerprint, pair.light.fingerprint]);
});

test('生成可忽略歷史檔，仍然採用既有的顯式排除', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'palette exclusion '));
  const input = { schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 };
  const result = exploreThemes(input);
  if (!('palettes' in result)) throw new Error('Expected single palettes.');
  const [first] = result.palettes;
  // 與基線比較結果 ID，並確認忽略模式不讀取不存在的歷史檔案。
  const generate = (out: string, ...flags: string[]) => spawnSync(process.execPath,
    [cli, 'generate', '--seed', input.seed, '--count', '1', '--out', out, '--json', ...flags], { cwd, encoding: 'utf8' });
  try {
    writeFileSync(join(cwd, 'history.json'), JSON.stringify({ schemaVersion: 1, entries: [{
      id: '00000000-0000-4000-8000-000000000001', createdAt: '2026-12-06T00:00:00.000Z', status: 'rejected', theme: first,
    }] }));
    writeFileSync(join(cwd, 'exclude.json'), JSON.stringify([first.fingerprint]));
    expect(JSON.parse(generate('filtered', '--history', 'history.json').stdout).palettes[0].id).not.toBe(first.id);
    expect(JSON.parse(generate('ignored', '--history', 'missing.json', '--ignore-history').stdout).palettes[0].id).toBe(first.id);
    expect(JSON.parse(generate('explicit', '--history', 'missing.json', '--ignore-history', '--exclude', 'exclude.json').stdout).palettes[0].id).not.toBe(first.id);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}, cliTimeout);
