import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { engineVersion, explore, previewPairs } from '../packages/color-engine/src/index.ts';
import { renderPreview } from '../packages/preview-components/src/index.ts';
import { imageDecoderAssets } from '../apps/cli/src/image.ts';
import cli from '../apps/cli/package.json' with { type: 'json' };
import explorer from '../apps/explorer/package.json' with { type: 'json' };
import workspace from '../package.json' with { type: 'json' };

const repo = fileURLToPath(new URL('../', import.meta.url));
const skill = join(repo, 'skills', 'color-exploration');
const entrypoint = 'scripts/color-explore.mjs';
const check = process.argv.includes('--check');

// 版本檔和嵌入資源須來自 repo 內相同版源碼；CI 逐位元檢查發佈檔。
async function emit(path: string, data: string) {
  const target = join(skill, path);
  if (check) {
    if (await readFile(target, 'utf8') !== data) throw new Error(`Stale Skill artifact: ${path}`);
  } else {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }
}

if (new Set([workspace.version, engineVersion, cli.version, explorer.version]).size !== 1) {
  throw new Error('Skill, CLI, Explorer and engine release versions must match.');
}
// 依 CLI 的依賴樹解析解碼器，將 WASM 和 JavaScript 組成同一份離線發佈檔。
const resolveFromCli = createRequire(new URL('../apps/cli/package.json', import.meta.url)).resolve;
const imageWasm = Object.fromEntries(await Promise.all(
  Object.entries(imageDecoderAssets).map(async ([format, path]) => [
    format,
    (await readFile(resolveFromCli(path))).toString('base64'),
  ]),
));
const buildResult = await build({
  absWorkingDir: repo,
  entryPoints: ['apps/cli/src/index.ts'],
  outfile: entrypoint,
  bundle: true,
  write: false,
  metafile: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  charset: 'utf8',
  legalComments: 'none',
  minify: true,
  define: { __PALETTE_IMAGE_WASM__: JSON.stringify(imageWasm) },
});

const bytes = buildResult.outputFiles[0].text.replaceAll('\r\n', '\n');
await emit(entrypoint, bytes);

const packages = new Set<string>();
for (const file of Object.keys(buildResult.metafile.inputs)) {
  const segments = file.split('/node_modules/');
  if (segments.length < 2) continue;
  const packageParts = segments.at(-1)!.split('/');
  const length = packageParts[0].startsWith('@') ? 2 : 1;
  packages.add(resolve(repo, [...segments.slice(0, -1), packageParts.slice(0, length).join('/')].join('/node_modules/')));
}

const notices = ['Third-party notices for the bundled Color Exploration CLI.\n'];
for (const directory of [...packages].sort()) {
  const metadata: { name: string; version: string; license: string } = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  if (!['MIT', 'Apache-2.0'].includes(metadata.license)) {
    throw new Error(`Unreviewed bundle dependency license: ${metadata.name} (${metadata.license})`);
  }
  const files = (await readdir(directory)).filter((file) => /^(licen[sc]e|notice)(?:\.|$)/i.test(file)).sort();
  if (!files.some((file) => /^licen[sc]e/i.test(file))) throw new Error(`License file not found for ${metadata.name}`);
  // jSquash 套件的 Apache 授權之外，WASM 內的 codec 也附有獨立授權。
  if (metadata.name.startsWith('@jsquash/')) files.push('codec/LICENSE.codec.md');
  notices.push(`\n## ${metadata.name}@${metadata.version} (${metadata.license})\n`);
  for (const file of files) notices.push((await readFile(join(directory, file), 'utf8')).replaceAll('\r\n', '\n').trimEnd() + '\n');
}
await emit('THIRD-PARTY-LICENSES.txt', notices.join(''));
await emit('LICENSE', (await readFile(join(repo, 'LICENSE'), 'utf8')).replaceAll('\r\n', '\n'));
await emit('assets/preview-pairs.json', `${JSON.stringify(previewPairs, null, 2)}\n`);
const fixture = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
await emit('assets/preview-template.html', renderPreview(fixture));
// 框架映射草稿隨 Skill 發佈，離線時也有可審閱的起點；內容與範例檔同源。
for (const name of ['tailwind-mapping.json', 'shadcn-mapping.json']) {
  await emit(`assets/${name}`, (await readFile(join(repo, 'examples', 'explorer', name), 'utf8')).replaceAll('\r\n', '\n'));
}

const files = (await readdir(skill, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name !== 'manifest.json')
  .map((entry) => relative(skill, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
const resources = await Promise.all(files.map(async (path) => ({
  path,
  sha256: createHash('sha256').update(await readFile(join(skill, path))).digest('hex'),
})));
await emit('manifest.json', `${JSON.stringify({
  skillVersion: cli.version, engineVersion, schemaVersion: 1, nodeRange: workspace.engines.node,
  entrypoint, bundleSha256: createHash('sha256').update(bytes).digest('hex'), resources,
}, null, 2)}\n`);
