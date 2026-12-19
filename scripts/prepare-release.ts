import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { compareVersion, proposeVersion } from './release-version.ts';
import { syncReleaseVersions } from './sync-release-versions.ts';

const releaseTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const branch = 'release/next';
const bot = 'github-actions[bot]';
const botEmail = `41898282+${bot}@users.noreply.github.com`;
const subjectPrefix = 'chore(release): 準備 ';

type Release = { tag_name: string; draft: boolean; prerelease: boolean };
type PullRequest = { number: number; title: string; body: string | null; user: { login: string }; head: { sha: string } };

// GitHub 的正式 Release 與 Git 參照都存在且能從 main 到達，才是有效基準。
export function publishedRelease(releases: Release[], mergedTags: string[], allTags: string[]): string {
  const stable = releases.filter((release) => !release.draft && !release.prerelease && releaseTag.test(release.tag_name));
  for (const { tag_name: tag } of stable) {
    if (!allTags.includes(tag)) throw new Error(`Missing release tag ${tag}. Fetch the release refs before retrying.`);
  }
  const latest = stable.map(({ tag_name }) => tag_name)
    .filter((tag) => mergedTags.includes(tag))
    .sort((left, right) => compareVersion(right.slice(1), left.slice(1)))[0];
  if (!latest) throw new Error('No published stable release is reachable from main.');
  return latest;
}

// 專用分支只可更新機器人以 main 為基底所產生的一個提交。
export function releaseBranchUpdate(previous?: {
  author: string; committer: string; subject: string; parentOnMain: boolean; singleCommit: boolean;
  sameTree: boolean; sameBase: boolean; sameOverride: boolean;
}): 'push' | 'reuse' {
  if (!previous) return 'push';
  if (previous.author !== botEmail || previous.committer !== botEmail || !previous.subject.startsWith(subjectPrefix)
    || !releaseTag.test(`v${previous.subject.slice(subjectPrefix.length)}`)
    || !previous.parentOnMain || !previous.singleCommit) {
    throw new Error(`Refusing to replace ${branch}: it contains non-automation changes.`);
  }
  return previous.sameBase && previous.sameTree && previous.sameOverride ? 'reuse' : 'push';
}

// 子程序參數獨立傳入，GitHub API 內容或提交文字不會被 shell 解讀。
function output(executable: string, ...args: string[]): string {
  return execFileSync(executable, args, { encoding: 'utf8' }).trimEnd();
}

type Run = (executable: string, args: string[]) => string;
// 長時間的建置與驗證直接輸出到工作流程日誌；其餘指令取回輸出供後續判斷。
const streamed = ['skill:build', 'skill:check', 'check:references'];
const runCommand: Run = (executable, args) => streamed.includes(args[0])
  ? (execFileSync(executable, args, { stdio: 'inherit' }), '')
  : output(executable, ...args);

// 產物範圍只含 pnpm 工作區 manifest、現有 Skill 產物與配方品質報告，避免意外納入其他檔案。
// 品質報告以提案版本的引擎重建後再完整比對；現行與相容索引的兩份報告都記錄引擎版本，一併暫存。
// 任一步失敗即拋出，不暫存、不提交也不推送。
// run 只為隔離測試注入，正式流程一律用實際子程序。
export function prepareArtifacts(version: string, run: Run = runCommand): void {
  const workspaces: { path: string }[] = JSON.parse(run('pnpm', ['-r', 'list', '--depth', '-1', '--json']));
  const manifests = syncReleaseVersions(workspaces.map(({ path }) => path), version);
  run('pnpm', ['skill:build']);
  run('pnpm', ['skill:check']);
  const bundle = JSON.parse(run('node', ['skills/color-exploration/scripts/color-explore.mjs', '--version', '--json']));
  if (bundle.skillVersion !== version || bundle.engineVersion !== version) throw new Error('The rebuilt Skill version does not match the proposal.');
  run('pnpm', ['check:references', '--write']);
  run('pnpm', ['check:references']);
  const generated = ['scripts/color-explore.mjs', 'manifest.json', 'THIRD-PARTY-LICENSES.txt', 'LICENSE', 'assets/preview-template.html', 'assets/preview-pairs.json']
    .map((file) => `skills/color-exploration/${file}`);
  run('git', ['add', '--', ...manifests, ...generated, 'examples/references/quality-report.json', 'examples/references/legacy-quality-report.json']);
  if (run('git', ['status', '--porcelain', '--untracked-files=normal']).split('\n').some((line) => line && line[1] !== ' ')) {
    throw new Error('Version preparation produced unexpected files.');
  }
  run('git', ['diff', '--cached', '--check']);
}

// 僅開啟或更新準備 PR；在現有發佈工作流之前不建立任何 tag。
function runPreparation(repository: string, requested: string): void {
  const head = output('git', 'rev-parse', 'HEAD');
  const remoteRef = `refs/heads/${branch}`;
  const previousHead = output('git', 'ls-remote', 'origin', remoteRef).split('\t')[0];
  const releases: Release[] = JSON.parse(output('gh', 'api', '--paginate', '--slurp', `repos/${repository}/releases?per_page=100`)).flat();
  const allTags = output('git', 'tag', '--list').split('\n');
  const baseline = publishedRelease(releases, output('git', 'tag', '--merged', head).split('\n'), allTags);
  const current: { version: string } = JSON.parse(readFileSync('package.json', 'utf8'));
  const pullRequests: PullRequest[] = JSON.parse(output('gh', 'api', '-X', 'GET', `repos/${repository}/pulls`,
    '-f', 'base=main', '-f', 'state=open', '-f', `head=${repository.split('/')[0]}:${branch}`));
  const [pr] = pullRequests;
  if (pullRequests.length > 1 || (pr && (pr.user.login !== bot || pr.head.sha !== previousHead))) {
    throw new Error(`An unexpected PR or branch change uses ${branch}; review it before retrying.`);
  }
  let previous;
  let stored = '';
  if (previousHead) {
    output('git', 'fetch', '--no-tags', 'origin', remoteRef);
    const [author, committer, subject, parents = '', previousOverride = ''] = output('git', 'show', '-s',
      '--format=%ae%n%ce%n%s%n%P%n%(trailers:key=Release-Version-Override,valueonly,separator=%x2C)', previousHead).split('\n');
    const [parent, ...otherParents] = parents.split(' ');
    const parentOnMain = Boolean(parent) && spawnSync('git', ['merge-base', '--is-ancestor', parent, head]).status === 0;
    const previousVersion = subject.slice(subjectPrefix.length);
    if (subject.startsWith(subjectPrefix) && releaseTag.test(`v${previousVersion}`)
      && compareVersion(previousVersion, baseline.slice(1)) > 0) stored = previousOverride;
    previous = { author, committer, subject, parentOnMain, singleCommit: otherParents.length === 0,
      sameTree: false, sameBase: parent === head, sameOverride: !requested || requested === stored };
  }
  const override = requested || stored || undefined;
  const commits = output('git', 'log', '--format=%B%x00', `${baseline}..${head}`).split('\0').map((message) => message.trim());
  const plan = proposeVersion({
    published: baseline.slice(1), current: current.version, commits, override,
    occupied: allTags.filter((tag) => releaseTag.test(tag)).map((tag) => tag.slice(1)),
  });
  if (plan.state !== 'propose') {
    const summary = plan.state === 'pending' ? `Version ${plan.version} is approved and awaiting publication.` : 'No commits require a new version.';
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
    return;
  }
  if (output('git', 'status', '--porcelain', '--untracked-files=normal')) throw new Error('Version preparation requires a clean checkout.');
  releaseBranchUpdate(previous);
  prepareArtifacts(plan.version);
  const tree = output('git', 'write-tree');
  if (previous) previous.sameTree = output('git', 'rev-parse', `${previousHead}^{tree}`) === tree;
  if (releaseBranchUpdate(previous) === 'push') {
    // 覆寫和版本產物同一提交推送；即使 PR 說明更新失敗，重跑仍可還原。
    output('git', '-c', `user.name=${bot}`, '-c', `user.email=${botEmail}`, 'commit', '-m', `${subjectPrefix}${plan.version}`,
      ...(override ? ['--trailer', `Release-Version-Override: ${override}`] : []));
    output('git', 'push', `--force-with-lease=${remoteRef}:${previousHead}`, 'origin', `HEAD:${remoteRef}`);
  }
  const title = `chore(release): 準備 v${plan.version}`;
  const subjects = plan.subjects.map((subject) => `- ${subject.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}`);
  const body = [`基準：\`${baseline}\` · 建議：\`${plan.suggested}\` · 提案：\`${plan.version}\`${override ? '（人工覆寫）' : ''}`, '',
    '### 納入版號計算的提交', ...(subjects.length ? subjects : ['- 無（人工覆寫）']), '',
    '合併本 PR 只核准版號。等 `main` 的 CI 通過後，仍須手動執行 **Publish release**。'].join('\n');
  if (!pr) {
    console.log(output('gh', 'pr', 'create', '--repo', repository, '--base', 'main', '--head', branch, '--title', title, '--body', body));
  } else if (pr.title !== title || pr.body !== body) {
    output('gh', 'api', '-X', 'PATCH', `repos/${repository}/pulls/${pr.number}`, '-f', `title=${title}`, '-f', `body=${body}`);
  }
}

if (import.meta.main) {
  runPreparation(process.env.GITHUB_REPOSITORY ?? '', process.env.RELEASE_VERSION_OVERRIDE ?? '');
}
