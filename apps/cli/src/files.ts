import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, link, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ContractError } from '@palettediverge/palette-schema';

export const generationFormat = 'palettediverge-generation';

// 路徑不存在是正常輸出條件；其他 I/O 錯誤保留原始訊息及退出分類。
async function status(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

// 檢查最近存在的實體路徑，可攔截從 symlink 寫入已安裝 Skill 的路徑。
async function realDestination(path: string): Promise<string> {
  if (await status(path)) return realpath(path);
  return join(await realDestination(dirname(path)), basename(path));
}

// 只替換本工具建立的目錄；已存在的使用者檔案或連結需要由使用者自行處理。
async function expectGenerationDirectory(path: string) {
  if (!(await status(path))?.isDirectory()) throw new Error(`Not a PaletteDiverge output directory: ${path}`);
  const manifest = join(path, 'manifest.json');
  if (!(await status(manifest))?.isFile()) throw new Error(`Missing PaletteDiverge output manifest: ${path}`);
  const marker = await readJson(manifest);
  if (typeof marker !== 'object' || marker === null || !('format' in marker) || marker.format !== generationFormat
      || !('schemaVersion' in marker) || marker.schemaVersion !== 1) {
    throw new Error(`Not a PaletteDiverge output directory: ${path}`);
  }
  const files = ['manifest.json', 'contrast-report.json', 'anchor-report.json', 'integration-report.json', 'style-report.json',
    'counterpart-report.json', 'counterpart-diagnostics.json', 'accent-suggestions.json', 'candidate-summary.json', 'preview.html'];
  const folders = { palettes: /^\d{3}(?:-dark|-light)?\.json$/, tokens: /^\d{3}\.css$/, pairs: /^\d{3}\.json$/, suggestions: /^\d{3}\.json$/ };
  for (const item of await readdir(path, { withFileTypes: true })) {
    if (item.isFile() && files.includes(item.name)) continue;
    if (item.isDirectory() && Object.hasOwn(folders, item.name)) {
      const pattern = folders[item.name as keyof typeof folders];
      const entries = await readdir(join(path, item.name), { withFileTypes: true });
      if (entries.every((entry) => entry.isFile() && pattern.test(entry.name))) continue;
    }
    throw new Error(`Output contains an unrecognized entry: ${join(path, item.name)}`);
  }
}

// 批次 CSS 匯出沒有 manifest，只認內容全為 NNN.css 的目錄，--force 才不會清掉候選目錄或使用者檔案。
async function expectCssDirectory(path: string) {
  if (!(await status(path))?.isDirectory()
      || !(await readdir(path, { withFileTypes: true })).every((entry) => entry.isFile() && /^\d{3}\.css$/.test(entry.name))) {
    throw new Error(`Not a PaletteDiverge CSS export directory: ${path}`);
  }
}

// 鎖定與寫入前都用同一實體路徑規則，防止透過別名改寫安裝中的 Skill。
export async function assertWritableDestination(destination: string, skillRoot?: string, directory = false) {
  const target = resolve(destination);
  if (skillRoot) {
    const installed = await realpath(skillRoot);
    const realTarget = await realDestination(target);
    // 同時檢查上層輸出目錄，以免整批替換時連同 Skill 一起搬走。
    const isWithin = (from: string, to: string) => {
      const path = relative(from, to);
      return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
    };
    if (isWithin(installed, realTarget) || (directory && isWithin(realTarget, installed))) {
      throw new Error('Output must be outside the installed Skill directory.');
    }
  }
  return target;
}

// 推薦另一模式時，來源檔若位於輸出目錄內，--force 的整批替換會連來源一起移走；以實體路徑比對後拒絕。
export async function assertSourceOutside(source: string, destination: string) {
  const [from, target] = await Promise.all([realpath(source), realDestination(resolve(destination))]);
  const path = relative(target, from);
  if (path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))) {
    throw new ContractError('INVALID_INPUT', 'Choose an --out directory that does not contain the --from file.');
  }
}

// 框架匯出讀取網站的既有 CSS 作為基準；--force 也不得以輸出取代任何來源檔，修改網站須由使用者另行決定。
export async function assertNotSource(source: string, destination: string) {
  const [from, target] = await Promise.all([realpath(source), realDestination(resolve(destination))]);
  if (from === target) throw new ContractError('INVALID_INPUT', `--out would replace the source file ${source}. Choose another path.`);
}

// 所有輸出必須能在一次發佈前完整暫存；Skill 目錄只提供讀取。
// cssOnly 為扁平的批次匯出目錄：不建立候選子目錄，也只替換同類目錄。
export async function writeArtifacts(
  destination: string,
  artifacts: ReadonlyMap<string, string>,
  { force, directory, paired = false, cssOnly = false, skillRoot }:
    { force: boolean; directory: boolean; paired?: boolean; cssOnly?: boolean; skillRoot?: string },
) {
  const expectReplaceable = cssOnly ? expectCssDirectory : expectGenerationDirectory;
  const target = await assertWritableDestination(destination, skillRoot, directory);
  const backup = `${target}.palette-backup`;
  if (directory && !(await status(target)) && await status(backup)) {
    await expectReplaceable(backup);
    await rename(backup, target);
  }
  const existing = await status(target);
  if (existing && !force) throw new Error(`Output exists: ${target}. Use --force to replace it.`);
  if (existing && (directory ? !existing.isDirectory() : !existing.isFile())) {
    throw new Error(`Output type does not match: ${target}`);
  }
  if (existing && directory) {
    await expectReplaceable(target);
    if (await status(backup)) {
      await expectReplaceable(backup);
      await rm(backup, { recursive: true });
    }
  }
  await mkdir(dirname(target), { recursive: true });
  const temporary = await mkdtemp(join(dirname(target), '.palette-stage-'));
  const payload = join(temporary, 'output');
  let hasBackup = false;
  try {
    if (!directory) {
      const [content] = artifacts.values();
      await writeFile(payload, content);
      if (force) await rename(payload, target);
      else await link(payload, target);
      return;
    }
    await mkdir(payload);
    if (!cssOnly) {
      await mkdir(join(payload, 'palettes'));
      await mkdir(join(payload, 'tokens'));
    }
    if (paired) await mkdir(join(payload, 'pairs'));
    for (const [name, contents] of artifacts) {
      const path = join(payload, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
    }
    if (existing) {
      await rename(target, backup);
      hasBackup = true;
    }
    try {
      await rename(payload, target);
    } catch (error) {
      if (hasBackup) await rename(backup, target);
      throw error;
    }
    if (hasBackup) await rm(backup, { recursive: true });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

// 只有 JSON 解析失敗屬無效輸入；找不到檔案等 I/O 錯誤由 CLI 邊界處理。
export async function readJson(path: string): Promise<unknown> {
  const content = await readFile(path, 'utf8');
  try {
    return JSON.parse(content);
  } catch {
    throw new ContractError('INVALID_INPUT', `Invalid JSON: ${path}`);
  }
}
