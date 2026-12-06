#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError, Option } from 'commander';
import {
  canonicalJson, closestAnchor, distance, engineVersion, exploreThemeRequest, importPalette, importThemePair, rejectedFingerprints,
} from '@palettediverge/color-engine';
import { exportFormats, exportPalette, exportThemePair, renderDesign, renderPairDesign } from '@palettediverge/palette-export';
import type { ExportFormat } from '@palettediverge/palette-export';
import { renderPreview } from '@palettediverge/preview-components';
import {
  ContractError, parseThemeRequest,
} from '@palettediverge/palette-schema';
import type { Palette, ThemePair, ThemeRequest } from '@palettediverge/palette-schema';
import { generationFormat, readJson, writeArtifacts } from './files.ts';
import { registerHistory, readHistory } from './history.ts';
import { extractImagePaletteFile } from './image.ts';
import manifest from '../package.json' with { type: 'json' };

type OutputOptions = { json?: boolean; force?: boolean; out: string };
type GenerateOptions = OutputOptions & {
  mode: string; pairing?: string; seed?: string; candidates?: string; count?: string; harmony?: string;
  exclude?: string; minDistance?: string; locks?: string; anchors?: string;
  history?: string; ignoreHistory?: boolean;
};

const entry = fileURLToPath(import.meta.url);
const skillRoot = basename(entry) === 'color-explore.mjs' && basename(dirname(entry)) === 'scripts'
  ? dirname(dirname(entry)) : undefined;
const versions = { skillVersion: manifest.version, engineVersion, schemaVersion: 1 };
const program = new Command()
  .name('color-explore')
  .description('Generate and inspect deterministic color palettes.')
  .version(manifest.version)
  .showHelpAfterError()
  .exitOverride();

// 機器可讀輸出維持單一 JSON 文件；互動訊息也使用 stdout，錯誤走 stderr。
function report(json: boolean | undefined, value: unknown, message: string) {
  console.log(json ? canonicalJson(value) : message);
}

// 從實際色碼重算對比而不採信舊報告；歷史可將已讀取的單一候選交給同一入口。
function parseTheme(value: unknown) {
  return value && typeof value === 'object' && 'pairId' in value ? importThemePair(value) : importPalette(value);
}

// 延續原有的單一檔案入口，所有命令都使用相同的候選資料契約。
async function readTheme(path: string) {
  return parseTheme(await readJson(path));
}

program.command('generate')
  .description('Generate palettes or theme pairs and a comparison package')
  .option('--mode <mode>', 'palette mode', 'dark')
  .option('--pairing <strategy>', 'paired or independent, for --mode both')
  .option('--seed <seed>')
  .option('--candidates <number>')
  .option('--count <number>')
  .option('--harmony <harmony>')
  .option('--exclude <path>', 'JSON array of fingerprints')
  .option('--history <path>', 'Exclude rejected entries from an explicitly named history file')
  .option('--ignore-history', 'Do not read the history file; --exclude still applies')
  .option('--locks <path>', 'JSON role to HEX object')
  .option('--anchors <path>', 'JSON array of HEX values')
  .option('--min-distance <number>')
  .requiredOption('--out <directory>')
  .option('--force')
  .option('--json')
  // 生成與 I/O 分離，manifest 留下完整請求供日後重現。
  .action(async (options: GenerateOptions) => {
    const request = parseThemeRequest({
      schemaVersion: 1, mode: options.mode, seed: options.seed ?? randomBytes(12).toString('hex'),
      candidates: options.candidates === undefined ? undefined : Number(options.candidates),
      count: options.count === undefined ? undefined : Number(options.count),
      harmony: options.harmony,
      minDistance: options.minDistance === undefined ? undefined : Number(options.minDistance),
      exclude: options.exclude === undefined ? undefined : await readJson(options.exclude),
      locks: options.locks === undefined ? undefined : await readJson(options.locks),
      anchors: options.anchors === undefined ? undefined : await readJson(options.anchors),
      ...(options.pairing === undefined ? {} : { pairing: options.pairing }),
    });
    if (options.history && !options.ignoreHistory) {
      request.exclude = [...(request.exclude ?? []), ...rejectedFingerprints(await readHistory(options.history))];
    }
    const result = exploreThemeRequest(request);
    const themes = 'pairs' in result ? result.pairs : result.palettes;
    const artifacts = new Map<string, string>();
    for (const [index, theme] of themes.entries()) {
      const name = String(index + 1).padStart(3, '0');
      if ('pairId' in theme) {
        artifacts.set(`pairs/${name}.json`, exportThemePair(theme, 'json'));
        artifacts.set(`palettes/${name}-dark.json`, exportPalette(theme.dark, 'json'));
        artifacts.set(`palettes/${name}-light.json`, exportPalette(theme.light, 'json'));
        artifacts.set(`tokens/${name}.css`, exportThemePair(theme, 'css'));
      } else {
        artifacts.set(`palettes/${name}.json`, exportPalette(theme, 'json'));
        artifacts.set(`tokens/${name}.css`, exportPalette(theme, 'css'));
      }
    }
    artifacts.set('manifest.json', `${canonicalJson({ format: generationFormat, ...versions, request, diagnostics: result.diagnostics })}\n`);
    const contrasts = themes.map((theme) => 'pairId' in theme
      ? { pairId: theme.pairId, dark: theme.dark.contrast, light: theme.light.contrast }
      : { id: theme.id, contrast: theme.contrast });
    artifacts.set('contrast-report.json', `${canonicalJson(contrasts)}\n`);
    artifacts.set('preview.html', renderPreview(themes, false, request.mode));
    const anchors = request.anchors;
    const anchorReport = anchors?.length ? themes.flatMap((theme) => {
      const palettes = 'pairId' in theme ? [theme.dark, theme.light] : [theme];
      return palettes.map((palette) => ({
        id: palette.id, mode: palette.mode, accent: palette.tokens.accent.hex,
        ...closestAnchor(palette.tokens.accent.hex, anchors),
      }));
    }) : undefined;
    if (anchorReport) artifacts.set('anchor-report.json', `${canonicalJson(anchorReport)}\n`);
    await writeArtifacts(options.out, artifacts, { force: options.force === true, directory: true, paired: 'pairs' in result, skillRoot });
    if (themes.length < request.count) process.exitCode = 4;
    const warnings = 'pairs' in result
      ? [...result.diagnostics.dark.warnings.map((warning) => `Dark: ${warning}`),
        ...result.diagnostics.light.warnings.map((warning) => `Light: ${warning}`)]
      : result.diagnostics.warnings;
    report(options.json, { ...versions, request, ...result, anchorReport }, `${themes.length}/${request.count} ${'pairs' in result ? 'pairs' : 'palettes'} · seed ${request.seed}\n${warnings.join('\n')}`.trimEnd());
  });

registerHistory(program, parseTheme, skillRoot);

program.command('extract <image>')
  .description('Extract reusable anchors from a local PNG, JPEG or WebP image')
  .option('--seed <seed>')
  .option('--count <number>', 'Number of color groups', '5')
  .option('--out <file>', 'Write the anchor array for use with generate --anchors')
  .option('--force')
  .option('--json')
  // 檔案輸出保持與 --anchors 相容；診斷獨立保留在 CLI 回應。
  .action(async (path: string, options: { seed?: string; count: string; out?: string; force?: boolean; json?: boolean }) => {
    const seed = options.seed ?? randomBytes(12).toString('hex');
    const result = await extractImagePaletteFile(path, { count: Number(options.count), seed });
    if (options.out) {
      await writeArtifacts(options.out, new Map([['output', `${canonicalJson(result.anchors)}\n`]]), {
        force: options.force === true, directory: false, skillRoot,
      });
    }
    report(options.json || !options.out, { ...result, seed }, `${result.anchors.length} anchors · seed ${seed} · wrote ${options.out}`);
  });

program.command('validate <palette>')
  .description('Validate required preview color pairs against the current palette')
  .option('--json')
  // 無效輸入與有效資料中不合格的色對分開回報。
  .action(async (input: string, options: Pick<OutputOptions, 'json'>) => {
    const theme = await readTheme(input);
    const contrast = 'pairId' in theme ? { dark: theme.dark.contrast, light: theme.light.contrast } : theme.contrast;
    const checks = Array.isArray(contrast) ? contrast : [...contrast.dark, ...contrast.light];
    const pass = checks.every((pair) => pair.pass);
    if (!pass) process.exitCode = 3;
    report(options.json, { id: 'pairId' in theme ? theme.pairId : theme.id, pass, contrast }, pass ? 'Required color pairs pass.' : 'Required color pairs failed.');
  });

program.command('compare <left> <right>')
  .description('Compare two palettes using the shared weighted distance')
  .option('--json')
  // 用當前 token 重算比對角色，避免比較到檔案中的舊 fingerprint。
  .action(async (left: string, right: string, options: Pick<OutputOptions, 'json'>) => {
    const [a, b] = await Promise.all([readTheme(left), readTheme(right)]);
    if ('pairId' in a && 'pairId' in b) {
      const dark = distance(a.dark.fingerprint, b.dark.fingerprint);
      const light = distance(a.light.fingerprint, b.light.fingerprint);
      report(options.json, { dark, light, left: a.pairId, right: b.pairId }, `Dark distance: ${dark}\nLight distance: ${light}`);
      return;
    }
    if ('pairId' in a || 'pairId' in b) throw new ContractError('INVALID_INPUT', 'Compare two palettes or two theme pairs.');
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
    const theme = await readTheme(input);
    const data = 'pairId' in theme
      ? (options.format === 'design' ? renderPairDesign(theme) : exportThemePair(theme, options.format))
      : (options.format === 'design' ? renderDesign(theme) : exportPalette(theme, options.format));
    await writeArtifacts(options.out, new Map([['output', data]]), { force: options.force === true, directory: false, skillRoot });
    report(options.json, { path: options.out, format: options.format, id: 'pairId' in theme ? theme.pairId : theme.id }, `Wrote ${options.out}`);
  });

program.command('preview <input>')
  .description('Create an offline HTML preview from a palette or generation directory')
  .requiredOption('--out <path>')
  .option('--force')
  .option('--json')
  // 依檔名排序維持初始候選順序；部分結果的空目錄也能呈現。
  .action(async (input: string, options: OutputOptions) => {
    let palettes: (Palette | ThemePair)[];
    let emptyMode: ThemeRequest['mode'] | undefined;
    if ((await stat(input)).isDirectory()) {
      const entries = await readdir(input);
      const dual = entries.includes('pairs');
      const dir = join(input, dual ? 'pairs' : 'palettes');
      if (dual) emptyMode = 'both';
      const names = await readdir(dir);
      palettes = await Promise.all(names.filter((name) => /^\d{3}\.json$/.test(name)).sort().map((name) => readTheme(join(dir, name))));
      if (palettes.length === 0 && !dual && entries.includes('manifest.json')) {
        const manifest = await readJson(join(input, 'manifest.json'));
        if (manifest && typeof manifest === 'object' && 'format' in manifest && manifest.format === generationFormat && 'request' in manifest) {
          emptyMode = parseThemeRequest(manifest.request).mode;
        }
      }
    } else {
      palettes = [await readTheme(input)];
    }
    await writeArtifacts(options.out, new Map([['output', renderPreview(palettes, false, emptyMode)]]), { force: options.force === true, directory: false, skillRoot });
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
