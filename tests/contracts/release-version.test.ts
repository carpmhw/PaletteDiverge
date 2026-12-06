import { describe, expect, it } from 'vitest';
import { proposeVersion } from '../../scripts/release-version.ts';
import { syncReleaseVersions } from '../../scripts/sync-release-versions.ts';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishedRelease, releaseBranchUpdate } from '../../scripts/prepare-release.ts';

describe('發佈版號建議', () => {
  it.each([
    [['fix: 修正'], '4.1.1'],
    [['fix: 修正', 'feat(explorer): 新操作'], '4.2.0'],
    [['feat!: 不相容'], '5.0.0'],
    [['refactor(core): 改介面\n\nBREAKING CHANGE: 舊介面已移除'], '5.0.0'],
    [['fix: 改介面\n\nBREAKING CHANGE: 舊介面已移除\n\n請先遷移現有設定。'], '5.0.0'],
    [['fix: 修改範例\n\n以下是描述文字：\nBREAKING CHANGE: 只是範例'], '4.1.1'],
    [['docs: 說明\n\n這不是 BREAKING CHANGE: 的 footer', 'chore: 清理'], undefined],
  ])('依提交建議版本 %j', (commits, version) => {
    const plan = proposeVersion({ published: '4.1.0', current: '4.1.0', commits, occupied: [] });
    expect(plan).toMatchObject(version ? { state: 'propose', suggested: version, version } : { state: 'none' });
  });

  it('保留更高的覆寫，拒絕低於建議、非法或被占用的版本', () => {
    const input = { published: '4.1.0', current: '4.1.0', commits: ['feat: 功能'], occupied: ['4.3.0'] };
    expect(proposeVersion({ ...input, override: '4.4.0' })).toMatchObject({ suggested: '4.2.0', version: '4.4.0' });
    expect(() => proposeVersion({ ...input, override: '4.1.2' })).toThrow('lower');
    expect(() => proposeVersion({ ...input, override: '4.02.0' })).toThrow('stable');
    expect(() => proposeVersion({ ...input, override: '4.3.0' })).toThrow('occupied');
    expect(() => proposeVersion({ ...input, occupied: ['4.2.0'] })).toThrow('occupied');
  });

  it('已合併的版號僅有 tag 時仍待發佈', () => {
    expect(proposeVersion({ published: '4.1.0', current: '4.2.0', commits: ['feat: 功能'], occupied: ['4.2.0'] }))
      .toEqual({ state: 'pending', version: '4.2.0' });
  });
});

it('只採用在 main 歷史上的正式 Release 錨點', () => {
  const releases = [
    { tag_name: 'v4.0.0', draft: false, prerelease: false },
    { tag_name: 'v4.1.0', draft: false, prerelease: false },
    { tag_name: 'v4.2.0', draft: true, prerelease: false },
    { tag_name: 'v4.3.0', draft: false, prerelease: true },
    { tag_name: 'v9.0.0', draft: false, prerelease: false },
  ];
  expect(publishedRelease(releases, ['v4.0.0', 'v4.1.0', 'v4.2.0', 'v4.3.0', 'v4.4.0'], [...releases.map((release) => release.tag_name)]))
    .toBe('v4.1.0');
  expect(() => publishedRelease(releases, [], ['v4.1.0'])).toThrow('Missing release tag');
  expect(() => publishedRelease([], [], [])).toThrow('No published stable release');
});

it('只有可經確認的版本準備分支能更新，內容相同時不重推', () => {
  const bot = '41898282+github-actions[bot]@users.noreply.github.com';
  const generated = { author: bot, committer: bot, subject: 'chore(release): 準備 4.2.0', parentOnMain: true, singleCommit: true, sameTree: false, sameBase: false, sameOverride: true };
  expect(releaseBranchUpdate(undefined)).toBe('push');
  expect(releaseBranchUpdate(generated)).toBe('push');
  expect(releaseBranchUpdate({ ...generated, sameBase: true, sameTree: true })).toBe('reuse');
  expect(releaseBranchUpdate({ ...generated, sameBase: true, sameTree: true, sameOverride: false })).toBe('push');
  expect(() => releaseBranchUpdate({ ...generated, author: 'maintainer@example.org' })).toThrow('non-automation');
  expect(() => releaseBranchUpdate({ ...generated, committer: 'maintainer@example.org' })).toThrow('non-automation');
  expect(() => releaseBranchUpdate({ ...generated, singleCommit: false })).toThrow('non-automation');
});

it('同步所有工作區版號而不重寫其他欄位或鎖檔，重跑不產生差異', () => {
  const root = mkdtempSync(join(tmpdir(), 'palette-release-'));
  try {
    const directories = ['', 'apps/cli', 'apps/explorer', 'packages/color-engine', 'packages/palette-schema',
      'packages/palette-export', 'packages/preview-components'].map((path) => join(root, path));
    const source = '{\n  "version": "4.1.0",\n  "engines": { "node": "^24.0.0" }\n}\n';
    for (const directory of directories) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'package.json'), source);
    }
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    expect(syncReleaseVersions(directories, '4.2.0')).toHaveLength(7);
    for (const directory of directories) {
      expect(readFileSync(join(directory, 'package.json'), 'utf8')).toBe(source.replace('4.1.0', '4.2.0'));
    }
    expect(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe('lockfileVersion: 9.0\n');
    expect(syncReleaseVersions(directories, '4.2.0')).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
