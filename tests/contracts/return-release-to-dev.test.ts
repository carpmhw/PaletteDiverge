import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { returnReleaseToDev } from '../../scripts/return-release-to-dev.ts';

const roots: string[] = [];

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
}

function commit(cwd: string, file: string, content: string, message: string) {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

// 建立含 main、dev 與發佈 tag 的本機遠端；seed 用來製造各種分支狀態，runner 模擬 workflow 的乾淨 checkout。
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'return-release-'));
  roots.push(root);
  const remote = join(root, 'remote.git');
  const seed = join(root, 'seed');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'init', '-q', '-b', 'main', seed);
  git(seed, 'remote', 'add', 'origin', remote);
  const base = commit(seed, 'package.json', '{ "version": "4.2.0" }\n', 'feat: 基準');
  git(seed, 'push', '-q', 'origin', 'main', `${base}:refs/heads/dev`);
  return {
    remote, seed, base,
    release() {
      git(seed, 'checkout', '-q', 'main');
      const released = commit(seed, 'package.json', '{ "version": "4.3.0" }\n', 'chore(release): 準備 4.3.0');
      git(seed, 'tag', 'v4.3.0', released);
      git(seed, 'push', '-q', 'origin', 'main', 'v4.3.0');
      return released;
    },
    developOnDev(file: string, content: string) {
      git(seed, 'fetch', '-q', 'origin', 'dev');
      git(seed, 'checkout', '-q', '-B', 'dev', 'origin/dev');
      const moved = commit(seed, file, content, 'feat: dev 的新工作');
      git(seed, 'push', '-q', 'origin', 'dev');
      return moved;
    },
    runner() {
      const runner = join(root, `runner-${roots.length}-${Date.now()}`);
      git(root, 'clone', '-q', remote, runner);
      return runner;
    },
    remoteDev: () => git(remote, 'rev-parse', 'refs/heads/dev'),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('將發佈提交帶回 dev', () => {
  it('dev 已包含發佈提交時不推送', { timeout: 30_000 }, () => {
    const repo = repository();
    const released = repo.release();
    git(repo.seed, 'push', '-q', 'origin', `${released}:refs/heads/dev`);
    expect(returnReleaseToDev(repo.runner(), 'v4.3.0')).toBe('up-to-date');
    expect(repo.remoteDev()).toBe(released);
  });

  it('dev 沒有新提交時快轉到發佈提交', { timeout: 30_000 }, () => {
    const repo = repository();
    const released = repo.release();
    expect(returnReleaseToDev(repo.runner(), 'v4.3.0')).toBe('fast-forward');
    expect(repo.remoteDev()).toBe(released);
  });

  it('dev 有新提交時以合併提交帶回並保留原提交', { timeout: 30_000 }, () => {
    const repo = repository();
    const released = repo.release();
    const moved = repo.developOnDev('feature.txt', '新功能\n');
    expect(returnReleaseToDev(repo.runner(), 'v4.3.0')).toBe('merge');
    const head = repo.remoteDev();
    expect(git(repo.remote, 'log', '-1', '--format=%P', head).split(' ')).toEqual([moved, released]);
    expect(git(repo.remote, 'log', '-1', '--format=%s', head)).toBe('chore(release): 將 v4.3.0 帶回 dev');
  });

  it('發生衝突時列出檔案且不改動 dev', { timeout: 30_000 }, () => {
    const repo = repository();
    repo.release();
    const moved = repo.developOnDev('package.json', '{ "version": "4.2.1" }\n');
    expect(() => returnReleaseToDev(repo.runner(), 'v4.3.0')).toThrow(/package\.json/);
    expect(repo.remoteDev()).toBe(moved);
  });
});
