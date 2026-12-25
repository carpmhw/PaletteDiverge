import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import workspace from '../package.json' with { type: 'json' };
import { frameworkGaps } from '../tests/fixtures/framework-gaps.ts';

const repo = fileURLToPath(new URL('../', import.meta.url));
const packageRoot = join(repo, 'node_modules', 'skills');
const installer = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
  bin: { skills: string }; version: string;
};
const entry = join(packageRoot, installer.bin.skills);
const root = mkdtempSync(join(tmpdir(), 'palette skill 測試 '));
const home = join(root, 'home');
const project = join(root, 'project');
const source = join(root, 'source');
const name = 'color-exploration';
const remote = 'palette-fixture/palette-fixture';
const agents = ['codex', 'claude-code', 'opencode'];
const env = {
  ...process.env,
  HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  NO_TELEMETRY: '1', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${pathToFileURL(source).href}.insteadOf`,
  GIT_CONFIG_VALUE_0: `https://github.com/${remote}.git`,
};

// 失敗時保留原始輸出供診斷；比對成功指令的輸出時忽略 CI 終端樣式。
function run(executable: string, args: string[], cwd = project, exitCode = 0): string {
  const { status, stdout, stderr, error } = spawnSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 45_000 });
  assert.equal(status, exitCode, `${executable} ${args.join(' ')}\n${stdout}\n${stderr}\n${error ?? ''}`);
  console.log(`exit=${status}: ${executable} ${args.join(' ')}`);
  return stripVTControlCharacters(stdout);
}

// 本機 Git fixture 利用程序內 URL 對應，保留 Skills CLI 的真實 clone/ref 路徑。
function git(...args: string[]) {
  return run('git', args, source).trim();
}

// 只採 stdout 最後的 JSON 區段，並用實體路徑核對安裝範圍，避免 macOS 暫存路徑別名誤判。
function install(ref: string, options: string[], expectedScope: 'project' | 'global') {
  const output = run(process.execPath, [entry, 'add', ref, '--skill', name, '-a', ...agents, '-y', '--json', ...options]);
  const [installed] = JSON.parse(output.slice(output.lastIndexOf('\n[') + 1)) as {
    path: string; name: string; scope: string; status: string; agents: string[]; mode: string;
  }[];
  assert.equal(installed.status, 'installed');
  assert.equal(installed.name, name);
  assert.equal(installed.scope, expectedScope);
  assert.deepEqual([...installed.agents].sort(), ['Claude Code', 'Codex', 'OpenCode']);
  assert.equal(installed.mode, options.includes('--copy') ? 'copy' : 'symlink');
  const under = relative(realpathSync(expectedScope === 'global' ? home : project), realpathSync(installed.path));
  assert.ok(under && !isAbsolute(under) && !under.startsWith('..'), `Install escaped sandbox: ${installed.path}`);
  const manifest = JSON.parse(readFileSync(join(installed.path, 'manifest.json'), 'utf8'));
  assert.ok(manifest.resources.some(({ path }: { path: string }) => path === 'SKILL.md'));
  for (const { path, sha256 } of manifest.resources) {
    assert.equal(createHash('sha256').update(readFileSync(join(installed.path, path))).digest('hex'), sha256, path);
  }
  const bundle = join(installed.path, manifest.entrypoint);
  const version = JSON.parse(run(process.execPath, [bundle, '--version', '--json']));
  assert.equal(version.skillVersion, manifest.skillVersion);
  assert.equal(version.engineVersion, manifest.engineVersion);
  assert.equal(version.schemaVersion, manifest.schemaVersion);
  return { path: installed.path, bundle, bundleHash: manifest.bundleSha256 as string };
}

// 正式驗收用真實遠端的 tag、SHA 和預設分支，不能與本機 Git fixture 混用。
function verifyRemote(repository: string, tag: string) {
  assert.match(repository, /^[\w.-]+\/[\w.-]+$/);
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  assert.notEqual(repository, remote);
  const repoUrl = `https://github.com/${repository}.git`;
  const ref = `refs/tags/${tag}`;
  const refs = new Map(run('git', ['ls-remote', repoUrl, ref, `${ref}^{}`]).trim().split('\n')
    .filter(Boolean).map((line) => {
      const [hash, name] = line.split('\t');
      return [name, hash];
    }));
  const commit = refs.get(`${ref}^{}`) ?? refs.get(ref);
  assert.ok(commit, `Remote tag ${tag} does not exist in ${repository}.`);
  assert.match(commit, /^[\da-f]{40}$/);
  const checkedOut = run('git', ['rev-parse', 'HEAD'], repo).trim();
  assert.equal(commit, checkedOut, 'The remote tag does not match the build checkout.');
  const expected = JSON.parse(readFileSync(join(repo, 'skills', name, 'manifest.json'), 'utf8'));
  assert.equal(tag, `v${expected.skillVersion}`);
  assert.equal(install(`${repository}@${tag}`, ['--copy'], 'project').bundleHash, expected.bundleSha256);
  run(process.execPath, [entry, 'remove', name, '-y']);
  assert.equal(install(`${repository}@${commit}`, ['--copy'], 'project').bundleHash, expected.bundleSha256);
  run(process.execPath, [entry, 'remove', name, '-y']);
  install(repository, ['--copy'], 'project');
}

// 使用本機 Git refs 測試更新；禁網執行保留原使用者身分，使測試產物可由同一使用者清理。
function verifyLocal() {
  const tag = `v${workspace.version}`;
  mkdirSync(join(source, 'skills'), { recursive: true });
  cpSync(join(repo, 'skills', name), join(source, 'skills', name), { recursive: true });
  console.log(`Skills CLI ${installer.version}; Node ${process.version}; ${process.platform}`);
  git('init', '-b', 'main', '-q');
  git('config', 'user.name', 'Palette fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('add', 'skills');
  git('commit', '-qm', 'First Skill revision');
  git('tag', tag);
  const first = git('rev-parse', 'HEAD');
  for (const ref of [source, `${remote}@${tag}`]) {
    const listing = run(process.execPath, [entry, 'add', ref, '--list']);
    assert.match(listing, /Found 1 skill/);
    assert.match(listing, new RegExp(name));
  }
  const tracking = install(remote, ['--copy'], 'project');
  install(remote, ['--global'], 'global');
  const marker = 'fixture-revision.txt';
  writeFileSync(join(source, 'skills', name, marker), 'second revision\n');
  git('add', 'skills');
  git('commit', '-qm', 'Second Skill revision');
  git('tag', 'fixture-update');
  const check = run(process.execPath, [entry, 'check', '--project'], project, 1);
  assert.match(check, /color-exploration has an update/);
  run(process.execPath, [entry, 'update', name, '--project', '-y']);
  assert.equal(readFileSync(join(tracking.path, marker), 'utf8'), 'second revision\n');
  assert.match(run(process.execPath, [entry, 'check', '--project']), /up to date/);
  assert.match(run(process.execPath, [entry, 'list', '--json']), /color-exploration/);
  run(process.execPath, [entry, 'remove', name, '-y']);
  assert.ok(!existsSync(tracking.path));
  const pinnedGlobal = install(`${remote}@${first}`, ['--global', '--copy'], 'global');
  assert.ok(!existsSync(join(pinnedGlobal.path, marker)));
  run(process.execPath, [entry, 'remove', name, '-g', '-y']);
  assert.ok(!existsSync(pinnedGlobal.path));
  const pinned = install(`${remote}@${tag}`, [], 'project');
  assert.ok(!existsSync(join(pinned.path, marker)));
  run(process.execPath, [entry, 'remove', name, '-y']);
  const isolated = install(`${remote}@${tag}`, ['--copy'], 'project');
  renameSync(source, `${source}-moved`);

  writeFileSync(join(project, '專案 設定.json'), JSON.stringify({
    schemaVersion: 1, modes: { dark: { roleSet: 'admin', textUsage: { accent: ['surface'] } } },
  }));
  writeFileSync(join(project, '專案 映射.json'), JSON.stringify({
    schemaVersion: 1, modes: { dark: { variables: [{ name: '--sidebar', role: 'navBackground' }] } },
  }));
  for (const [from, to] of [['site.css', '既有 網站.css'], ['site-review.json', '網站 審閱.json'], ['theme-pair.json', '範例 配對.json']]) cpSync(join(repo, 'examples', 'explorer', from), join(project, to));
  const projectCommands: [string[], number][] = [
    [['generate', '--integration', '專案 設定.json', '--summary', '--lang', 'zh-TW', '--seed', '20261205', '--count', '1', '--out', '專案 成果'], 0],
    [['validate', '專案 成果/palettes/001.json', '--integration', '專案 設定.json', '--json'], 0],
    [['preview', '專案 成果', '--template', 'admin', '--out', '專案 預覽.html'], 0],
    [['export', '專案 成果/palettes/001.json', '--format', 'css', '--integration', '專案 設定.json', '--map', '專案 映射.json', '--out', '專案.css'], 0],
    [['audit', '既有 網站.css', '--json'], 0],
    [['audit', '既有 網站.css', '--map', '網站 審閱.json', '--json'], 3],
    [['audit', '專案 映射.json'], 2],
    [['generate', '--mode', 'both', '--seed', '20261205', '--count', '1', '--out', '框架 候選'], 0],
    ...(['tailwind-v4', 'shadcn'] as const).flatMap((format): [string[], number][] => {
      const map = join(isolated.path, 'assets', format === 'shadcn' ? 'shadcn-mapping.json' : 'tailwind-mapping.json');
      const theme = '框架 候選/pairs/001.json';
      return [
        [['export', theme, '--format', format, '--map', map, '--baseline', '既有 網站.css', '--dry-run'], 0],
        [['export', theme, '--format', format, '--map', map, '--out', `${format} 主題.css`], 0],
        [['compare-css', `${format} 主題.css`, '--theme', theme, '--map', map, '--json'], 0],
        [['compare-css', '既有 網站.css', '--theme', theme, '--map', map], 3],
      ];
    }),
    // 金樣原樣相符；接上已知會改變畫面顏色的宣告後，離線 bundle 也必須指出。
    ...([['tailwind-v4', ''], ['shadcn', ''], ...frameworkGaps.map(({ framework, css }) => [framework, css] as const)] as const).map(([framework, css], index): [string[], number] => {
      const file = `金樣 ${index}.css`;
      const short = framework === 'shadcn' ? 'shadcn' : 'tailwind';
      writeFileSync(join(project, file), `${readFileSync(join(repo, 'tests', 'contracts', 'goldens', 'framework', `${short}-pair.css`), 'utf8')}${css}\n`);
      return [['compare-css', file, '--theme', '範例 配對.json', '--map', join(isolated.path, 'assets', `${short}-mapping.json`)], css ? 3 : 0];
    }),
    [['export', '框架 候選/pairs/001.json', '--format', 'shadcn', '--map', '專案 映射.json', '--out', '無效.css'], 2],
  ];
  if (process.argv.includes('--offline')) {
    assert.equal(process.platform, 'linux', 'The verified offline smoke uses Linux network namespaces.');
    const runner = process.env.PALETTE_CI_SUDO_NET === '1' ? 'sudo' : 'unshare';
    const { uid, gid } = userInfo();
    const prefix = runner === 'sudo'
      ? ['-n', 'unshare', '--net', '--setgid', String(gid), '--setuid', String(uid)]
      : ['--user', '--map-root-user', '--net'];
    // 先證明隔離程序沒有外部介面，並維持使用者身分；user namespace 內的 root 會映射回原使用者。
    const probe = run(runner, [...prefix, process.execPath, '-e', `
      const os = require('node:os');
      if (Object.values(os.networkInterfaces()).flat().some(x => !x.internal)) process.exit(1);
      console.log(JSON.stringify([process.getuid(), process.getgid()]));
    `]);
    assert.deepEqual(JSON.parse(probe), runner === 'sudo' ? [uid, gid] : [0, 0]);
    assert.ok(!existsSync(join(project, 'node_modules')));
    // 實際取色使用兩個實色像素的 PNG；來源在隔離後才建立，不讀回工作區 fixtures。
    writeFileSync(join(project, '參考 圖片.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQv8BD/kD/YURmXYAAAAASUVORK5CYII=',
      'base64',
    ));
    const commands: [string[], number][] = [
      [['--version', '--json'], 0],
      [['generate', '--seed', '20261205', '--count', '2', '--out', '色彩 成果'], 0],
      [['validate', '色彩 成果/palettes/001.json', '--json'], 0],
      [['preview', '色彩 成果', '--out', '離線 比較.html'], 0],
      [['export', '色彩 成果/palettes/001.json', '--format', 'css', '--out', '色彩.css'], 0],
      [['generate', '--mode', 'light', '--seed', '20261205', '--count', '2', '--out', 'light'], 0],
      [['generate', '--mode', 'both', '--pairing', 'paired', '--seed', '20261205', '--count', '2', '--out', 'dual'], 0],
      [['validate', 'dual/pairs/001.json', '--json'], 0],
      [['preview', 'dual', '--out', 'dual.html'], 0],
      [['export', 'dual/pairs/001.json', '--format', 'design', '--out', 'DESIGN.md'], 0],
      [['history', 'add', 'dual/pairs/001.json', '--file', '本機 歷史.json', '--status', 'rejected'], 0],
      [['counterpart', '--from', '色彩 成果/palettes/002.json', '--count', '2', '--out', '另一 模式'], 0],
      [['counterpart', '--from', 'dual/pairs/001.json', '--keep', 'light', '--strategy', 'similar', '--count', '2', '--json', '--out', '深色 推薦'], 0],
      [['counterpart', '--from', '色彩 成果/palettes/002.json', '--strategy', 'strict', '--diagnose', '--suggest-accent', '--count', '2', '--json', '--out', '嚴格 診斷'], 4],
      [['validate', '嚴格 診斷/suggestions/001.json', '--json'], 0],
      [['validate', '另一 模式/pairs/001.json', '--json'], 0],
      [['preview', '另一 模式', '--out', '另一 模式.html'], 0],
      [['counterpart', '--from', 'dual/pairs/001.json', '--out', 'no-keep'], 2],
      [['extract', '參考 圖片.png', '--seed', '20261205', '--count', '2', '--out', '參考色.json'], 0],
      ...projectCommands,
      [['generate', '--seed', '20261205', '--candidates', '1', '--out', 'partial'], 4],
      [['export', '色彩 成果/palettes/001.json', '--format', 'css', '--out', join(isolated.path, 'protected.css')], 1],
      [['generate', '--seed', '20261205', '--count', '1', '--force', '--out', project], 1],
    ];
    for (const [args, code] of commands) run(runner, [...prefix, process.execPath, isolated.bundle, ...args], project, code);
    assert.ok(!existsSync(join(isolated.path, 'protected.css')));
    assert.match(readFileSync(join(project, '離線 比較.html'), 'utf8'), /Dark Palette Preview/);
    assert.match(readFileSync(join(project, 'dual.html'), 'utf8'), /Theme Pair Preview/);
    assert.match(readFileSync(join(project, 'DESIGN.md'), 'utf8'), /## Dark[\s\S]+## Light/);
    assert.match(readFileSync(join(project, '另一 模式.html'), 'utf8'), /Theme Pair Preview/);
    assert.ok(existsSync(join(project, '另一 模式', 'counterpart-report.json')));
    assert.ok(!existsSync(join(project, '另一 模式', 'DESIGN.md')));
    assert.deepEqual(JSON.parse(readFileSync(join(project, '參考色.json'), 'utf8')).sort(), ['#0000ff', '#ff0000']);
    if (process.env.PALETTE_SMOKE_ARTIFACTS) {
      const artifacts = process.env.PALETTE_SMOKE_ARTIFACTS;
      mkdirSync(artifacts, { recursive: true });
      cpSync(join(project, '色彩 成果'), join(artifacts, 'generation'), { recursive: true });
      cpSync(join(project, '離線 比較.html'), join(artifacts, 'offline.html'));
      cpSync(join(project, 'dual'), join(artifacts, 'dual'), { recursive: true });
    }
  } else {
    for (const [args, code] of projectCommands) run(process.execPath, [isolated.bundle, ...args], project, code);
  }
  assert.match(readFileSync(join(project, '專案 預覽.html'), 'utf8'), /Project checks passed[\s\S]+data-admin-roles style=/);
  assert.match(readFileSync(join(project, '專案.css'), 'utf8'), /--sidebar: #[\da-f]{6};/);
  assert.match(readFileSync(join(project, 'tailwind-v4 主題.css'), 'utf8'), /\[data-theme="dark"\] \{[\s\S]+@theme inline \{/);
  assert.match(readFileSync(join(project, 'shadcn 主題.css'), 'utf8'), /:root \{[\s\S]+\.dark \{/);
  assert.ok(!existsSync(join(project, '無效.css')));
  assert.equal(readFileSync(join(project, '既有 網站.css'), 'utf8'), readFileSync(join(repo, 'examples', 'explorer', 'site.css'), 'utf8'));
}

try {
  mkdirSync(home);
  mkdirSync(project);
  if (process.argv[2] === '--remote') verifyRemote(process.argv[3] ?? '', process.argv[4] ?? '');
  else verifyLocal();
} finally {
  rmSync(root, { recursive: true, force: true });
}
