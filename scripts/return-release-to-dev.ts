import { execFileSync, spawnSync } from 'node:child_process';

const bot = 'github-actions[bot]';
const botEmail = `41898282+${bot}@users.noreply.github.com`;
const devRef = 'refs/heads/dev';

// 子程序參數獨立傳入，tag 名稱不會被 shell 解讀；以機器人身分建立合併提交。
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', `user.name=${bot}`, '-c', `user.email=${botEmail}`, ...args], { cwd, encoding: 'utf8' }).trim();
}

// 帶回的是 Release tag 指向的提交而非 main 的 HEAD，避免夾帶尚未發佈的提交。
// 推送以 lease 鎖定讀到的 dev，期間有人更新 dev 就失敗而不覆蓋；衝突時中止合併、不推送，由維護者手動處理。
export function returnReleaseToDev(cwd: string, tag: string): 'up-to-date' | 'fast-forward' | 'merge' {
  git(cwd, 'fetch', '--quiet', '--no-tags', 'origin', `+${devRef}:refs/remotes/origin/dev`, `+refs/tags/${tag}:refs/tags/${tag}`);
  const released = git(cwd, 'rev-parse', `refs/tags/${tag}^{commit}`);
  const dev = git(cwd, 'rev-parse', 'refs/remotes/origin/dev');
  const isAncestor = (ancestor: string, descendant: string) => spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd }).status === 0;
  if (isAncestor(released, dev)) return 'up-to-date';
  const lease = `--force-with-lease=${devRef}:${dev}`;
  if (isAncestor(dev, released)) {
    git(cwd, 'push', '--quiet', lease, 'origin', `${released}:${devRef}`);
    return 'fast-forward';
  }
  git(cwd, 'checkout', '--quiet', '--detach', dev);
  const merge = spawnSync('git', ['-c', `user.name=${bot}`, '-c', `user.email=${botEmail}`, 'merge', '--quiet', '--no-ff', '--no-edit',
    '-m', `chore(release): 將 ${tag} 帶回 dev`, released], { cwd, encoding: 'utf8' });
  if (merge.status !== 0) {
    const conflicts = git(cwd, 'diff', '--name-only', '--diff-filter=U');
    git(cwd, 'merge', '--abort');
    throw new Error(`Merging ${tag} into dev conflicts; merge it manually. Conflicting files:\n${conflicts || merge.stderr}`);
  }
  git(cwd, 'push', '--quiet', lease, 'origin', `HEAD:${devRef}`);
  return 'merge';
}

if (import.meta.main) {
  const tag = process.argv[2] ?? '';
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('Pass the published release tag, for example v4.3.0.');
  console.log(`dev: ${returnReleaseToDev(process.cwd(), tag)}`);
}
