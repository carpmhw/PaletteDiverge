#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError, Option } from 'commander';
import {
  canonicalJson, distance, engineVersion, exploreRequest, importPalette,
} from '@palettediverge/color-engine';
import { exportFormats, exportPalette, renderDesign } from '@palettediverge/palette-export';
import type { ExportFormat } from '@palettediverge/palette-export';
import { renderPreview } from '@palettediverge/preview-components';
import {
  ContractError, parseExplorationRequest,
} from '@palettediverge/palette-schema';
import type { Palette } from '@palettediverge/palette-schema';
import { generationFormat, readJson, writeArtifacts } from './files.ts';
import manifest from '../package.json' with { type: 'json' };

type OutputOptions = { json?: boolean; force?: boolean; out: string };
type GenerateOptions = OutputOptions & {
  mode: string; seed?: string; candidates?: string; count?: string; harmony?: string;
  exclude?: string; minDistance?: string; locks?: string; anchors?: string;
};

const entry = fileURLToPath(import.meta.url);
const skillRoot = basename(entry) === 'color-explore.mjs' && basename(dirname(entry)) === 'scripts'
  ? dirname(dirname(entry)) : undefined;
const versions = { skillVersion: manifest.version, engineVersion, schemaVersion: 1 };
const program = new Command()
  .name('color-explore')
  .description('Generate and inspect deterministic dark color palettes.')
  .version(manifest.version)
  .showHelpAfterError()
  .exitOverride();

// 機器可讀輸出維持單一 JSON 文件；互動訊息也使用 stdout，錯誤走 stderr。
function report(json: boolean | undefined, value: unknown, message: string) {
  console.log(json ? canonicalJson(value) : message);
}

// 將 CLI 使用者的檔案輸入驗證一次，並對實際色碼重算對比而不採信舊報告。
async function readPalette(path: string) {
  return importPalette(await readJson(path));
}

program.command('generate')
  .description('Generate dark palettes and a comparison package')
  .option('--mode <mode>', 'palette mode', 'dark')
  .option('--seed <seed>')
  .option('--candidates <number>')
  .option('--count <number>')
  .option('--harmony <harmony>')
  .option('--exclude <path>', 'JSON array of fingerprints')
  .option('--locks <path>', 'JSON role to HEX object')
  .option('--anchors <path>', 'JSON array of HEX values')
  .option('--min-distance <number>')
  .requiredOption('--out <directory>')
  .option('--force')
  .option('--json')
  // 生成與 I/O 分離，manifest 留下完整請求供日後重現。
  .action(async (options: GenerateOptions) => {
    const request = parseExplorationRequest({
      schemaVersion: 1, mode: options.mode, seed: options.seed ?? randomBytes(12).toString('hex'),
      candidates: options.candidates === undefined ? undefined : Number(options.candidates),
      count: options.count === undefined ? undefined : Number(options.count),
      harmony: options.harmony,
      minDistance: options.minDistance === undefined ? undefined : Number(options.minDistance),
      exclude: options.exclude === undefined ? undefined : await readJson(options.exclude),
      locks: options.locks === undefined ? undefined : await readJson(options.locks),
      anchors: options.anchors === undefined ? undefined : await readJson(options.anchors),
    });
    const result = exploreRequest(request);
    const artifacts = new Map<string, string>();
    for (const [index, palette] of result.palettes.entries()) {
      const name = String(index + 1).padStart(3, '0');
      artifacts.set(`palettes/${name}.json`, exportPalette(palette, 'json'));
      artifacts.set(`tokens/${name}.css`, exportPalette(palette, 'css'));
    }
    artifacts.set('manifest.json', `${canonicalJson({ format: generationFormat, ...versions, request, diagnostics: result.diagnostics })}\n`);
    artifacts.set('contrast-report.json', `${canonicalJson(result.palettes.map(({ id, contrast }) => ({ id, contrast })))}\n`);
    artifacts.set('preview.html', renderPreview(result.palettes));
    await writeArtifacts(options.out, artifacts, { force: options.force === true, directory: true, skillRoot });
    if (result.diagnostics.returned < request.count) process.exitCode = 4;
    report(options.json, { ...versions, request, ...result }, `${result.diagnostics.returned}/${request.count} palettes · seed ${request.seed}\n${result.diagnostics.warnings.join('\n')}`.trimEnd());
  });

program.command('validate <palette>')
  .description('Validate required preview color pairs against the current palette')
  .option('--json')
  // 無效輸入與有效資料中不合格的色對分開回報。
  .action(async (input: string, options: Pick<OutputOptions, 'json'>) => {
    const palette = await readPalette(input);
    const pass = palette.contrast.every((pair) => pair.pass);
    if (!pass) process.exitCode = 3;
    report(options.json, { id: palette.id, pass, contrast: palette.contrast }, pass ? 'Required color pairs pass.' : 'Required color pairs failed.');
  });

program.command('compare <left> <right>')
  .description('Compare two palettes using the shared weighted distance')
  .option('--json')
  // 用當前 token 重算比對角色，避免比較到檔案中的舊 fingerprint。
  .action(async (left: string, right: string, options: Pick<OutputOptions, 'json'>) => {
    const [a, b] = await Promise.all([readPalette(left), readPalette(right)]);
    const value = distance(a.fingerprint, b.fingerprint);
    report(options.json, { distance: value, left: a.id, right: b.id }, `Distance: ${value}`);
  });

program.command('export <palette>')
  .description('Export selected tokens or record the chosen palette as DESIGN.md')
  .addOption(new Option('--format <format>').choices([...exportFormats, 'design']).makeOptionMandatory())
  .requiredOption('--out <path>')
  .option('--force')
  .option('--json')
  // 只有使用者指定單一方案輸出時才製作選定摘要。
  .action(async (input: string, options: OutputOptions & { format: ExportFormat | 'design' }) => {
    const palette = await readPalette(input);
    const data = options.format === 'design' ? renderDesign(palette) : exportPalette(palette, options.format);
    await writeArtifacts(options.out, new Map([['output', data]]), { force: options.force === true, directory: false, skillRoot });
    report(options.json, { path: options.out, format: options.format, id: palette.id }, `Wrote ${options.out}`);
  });

program.command('preview <input>')
  .description('Create an offline HTML preview from a palette or generation directory')
  .requiredOption('--out <path>')
  .option('--force')
  .option('--json')
  // 依檔名排序維持初始候選順序；部分結果的空目錄也能呈現。
  .action(async (input: string, options: OutputOptions) => {
    let palettes: Palette[];
    if ((await stat(input)).isDirectory()) {
      const dir = join(input, 'palettes');
      const names = await readdir(dir);
      palettes = await Promise.all(names.filter((name) => /^\d{3}\.json$/.test(name)).sort().map((name) => readPalette(join(dir, name))));
    } else {
      palettes = [await readPalette(input)];
    }
    await writeArtifacts(options.out, new Map([['output', renderPreview(palettes)]]), { force: options.force === true, directory: false, skillRoot });
    report(options.json, { path: options.out, count: palettes.length }, `Wrote ${options.out}`);
  });

try {
  const args = process.argv.slice(2);
  if (args.length === 2 && args.includes('--version') && args.includes('--json')) console.log(canonicalJson(versions));
  else await program.parseAsync(args, { from: 'user' });
} catch (error) {
  if (error instanceof CommanderError) process.exitCode = error.exitCode === 0 ? 0 : 2;
  else if (error instanceof ContractError || (error instanceof Error && error.name === 'ZodError')) {
    console.error(`${error instanceof ContractError ? error.code : 'INVALID_INPUT'}: ${error.message}`);
    process.exitCode = 2;
  } else {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
