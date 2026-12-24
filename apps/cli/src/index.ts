#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError, Option } from 'commander';
import {
  auditProjectCss, canonicalHash, canonicalJson, closestAnchor, contrastUsage, diagnoseCounterpartRequest, distance, engineVersion, exploreThemeRequest, formatRatio,
  importPalette, importThemePair, inspectProjectPalette, inventoryProjectCss, projectReport, rejectedFingerprints, suggestAccents, summarizeCandidates,
} from '@palettediverge/color-engine';
import type { SummaryLanguage } from '@palettediverge/color-engine';
import { exportFormats, exportMappedCss, exportPalette, exportThemePair, renderDesign, renderPairDesign } from '@palettediverge/palette-export';
import type { ExportFormat } from '@palettediverge/palette-export';
import { previewTemplates, adminSummary, parseCustomTemplate, renderPreview } from '@palettediverge/preview-components';
import type { PreviewTemplate } from '@palettediverge/preview-components';
import {
  ContractError, integrationProfileSchema, integrationReportSchema, parseAnchorsFile, parseCssMapping, parseIntegrationProfile, parseThemeRequest,
} from '@palettediverge/palette-schema';
import type { IntegrationReport, Palette, ProjectPalette, ThemePair, ThemeRequest } from '@palettediverge/palette-schema';
import { counterpartStrategies, parseCounterpartRequest } from '@palettediverge/palette-schema/counterpart';
import type { CounterpartDiagnostics } from '@palettediverge/palette-schema/counterpart-diagnostics';
import type { AuditReport } from '@palettediverge/palette-schema/project-audit';
import { ProjectCssError, projectCssLimit } from '@palettediverge/palette-schema/project-css';
import type { ProjectCssSkip } from '@palettediverge/palette-schema/project-css';
import { assertSourceOutside, generationFormat, readJson, writeArtifacts } from './files.ts';
import { registerHistory, readHistory } from './history.ts';
import { extractImagePaletteFile } from './image.ts';
import manifest from '../package.json' with { type: 'json' };

type OutputOptions = { json?: boolean; force?: boolean; out: string };
type GenerateOptions = OutputOptions & {
  mode: string; pairing?: string; seed?: string; candidates?: string; count?: string; harmony?: string;
  exclude?: string; minDistance?: string; locks?: string; anchors?: string;
  history?: string; ignoreHistory?: boolean;
  integration?: string; styleProfile?: string; summary?: boolean; lang: SummaryLanguage;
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

// preview 與批次匯出共用目錄判斷與排序，兩邊的第 N 組才對得上。
async function readThemeDirectory(input: string) {
  const entries = await readdir(input);
  const dual = entries.includes('pairs');
  const dir = join(input, dual ? 'pairs' : 'palettes');
  const names = (await readdir(dir)).filter((name) => /^\d{3}\.json$/.test(name)).sort();
  return { entries, dual, names, themes: await Promise.all(names.map((name) => readTheme(join(dir, name)))) };
}

// export 與 preview 對映射選項採相同限制與讀取方式，審閱值才等於匯出值。
// standalone 只給 DESIGN.md 匯出：專案設定用來說明用途，不需要搭配映射。
async function readMapping({ map, integration }: { map?: string; integration?: string }, standalone = false) {
  if (integration && !map && !standalone) throw new ContractError('INVALID_INPUT', 'Use --integration only with --map.');
  return {
    mapping: map === undefined ? undefined : parseCssMapping(await readJson(map)),
    profile: integration === undefined ? undefined : parseIntegrationProfile(await readJson(integration)),
  };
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
  .option('--integration <file>', 'Apply a local project profile')
  .option('--style-profile <file>', 'Prefer eligible candidates closer to a local style profile')
  .option('--summary', 'Include deterministic candidate summaries')
  .addOption(new Option('--lang <language>').choices(['en', 'zh-TW']).default('en'))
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
      anchors: options.anchors === undefined ? undefined : parseAnchorsFile(await readJson(options.anchors)),
      integration: options.integration === undefined ? undefined : await readJson(options.integration),
      styleProfile: options.styleProfile === undefined ? undefined : await readJson(options.styleProfile),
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
    const summaries = options.summary ? summarizeCandidates(
      themes.flatMap((theme) => 'pairId' in theme ? [theme.dark, theme.light] : [theme]), options.lang, result.integration?.palettes,
    ) : undefined;
    artifacts.set('manifest.json', `${canonicalJson({
      format: generationFormat, ...versions, request, diagnostics: result.diagnostics, ...(summaries && { summaryLanguage: options.lang }),
    })}\n`);
    const contrasts = themes.map((theme) => 'pairId' in theme
      ? { pairId: theme.pairId, dark: theme.dark.contrast, light: theme.light.contrast }
      : { id: theme.id, contrast: theme.contrast });
    artifacts.set('contrast-report.json', `${canonicalJson(contrasts)}\n`);
    if (result.integration) artifacts.set('integration-report.json', `${canonicalJson(result.integration)}\n`);
    // 風格偏差與專案檢查分開存放；完整設定已隨 request 寫入 manifest，可據以重播同一順序。
    if (result.style) artifacts.set('style-report.json', `${canonicalJson(result.style)}\n`);
    if (summaries) artifacts.set('candidate-summary.json', `${canonicalJson(summaries)}\n`);
    artifacts.set('preview.html', renderPreview(themes, false, request.mode, { summaries, project: result.integration?.palettes }));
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
    if (themes.length < request.count) {
      process.exitCode = 4;
      for (const [mode, findings] of Object.entries(result.integration?.diagnostics ?? {})) {
        if (findings?.status === 'checked' && findings.failures.length) {
          console.error(`${mode} project rules: ${findings.failures.slice(0, 4).map(({ id, count }) => `${id} (${count})`).join(', ')}`);
        }
      }
    }
    const warnings = 'pairs' in result
      ? [...result.diagnostics.dark.warnings.map((warning) => `Dark: ${warning}`),
        ...result.diagnostics.light.warnings.map((warning) => `Light: ${warning}`)]
      : result.diagnostics.warnings;
    // 人讀輸出只摘要可比較的組數；逐項目標、實測與偏差在 style-report.json 與 --json 輸出。
    const styled = result.style?.palettes;
    const styleLine = styled ? `Style profile: ${styled.filter(({ evaluated }) => evaluated > 0).length}/${styled.length} palettes compared · style-report.json` : '';
    report(options.json, { ...versions, request, ...result, anchorReport, summaries }, `${themes.length}/${request.count} ${'pairs' in result ? 'pairs' : 'palettes'} · seed ${request.seed}\n${[styleLine, ...warnings].filter(Boolean).join('\n')}`.trimEnd());
  });

// 診斷的人讀摘要：先列固定條件的衝突與待取樣項目，再列各項淘汰；次數是候選數，同一候選可重複列入，因此不加總。
function describeDiagnostics({ input, preflight, sampling, results }: CounterpartDiagnostics) {
  const ratios = (ratio: number | undefined, required: number | undefined, reason: string | undefined) =>
    ratio === undefined ? reason ?? '' : `${formatRatio(ratio)} < ${required}`;
  const side = (name: string | undefined, hex: string | undefined) => [name, hex !== name && hex].filter(Boolean).join(' ');
  const { contrast, project, similarity } = sampling;
  const listed = 6;
  const rules = project.status === 'checked' ? project.failures : [];
  const omitted = Math.max(0, contrast.failures.length - listed) + Math.max(0, rules.length - listed);
  return [
    ...(preflight ? [preflight.outcome === 'infeasible'
      ? `Strict preflight: no solution for accent ${preflight.accent} in ${preflight.target}; changing the seed will not help.`
      : `Strict preflight: no fixed conflict for accent ${preflight.accent} in ${preflight.target}; surfaces are checked by sampling.`,
    ...preflight.checks.filter(({ status }) => status === 'conflict').map(({ rule, foreground, foregroundHex, background, backgroundHex, state, ratio, required, reason }) =>
      `  ${rule === 'contrast' ? '' : `${rule}: `}${side(foreground, foregroundHex)}${background ? ` / ${side(background, backgroundHex)}` : ''}${state ? ` (${state})` : ''} ${ratios(ratio, required, reason)}`)] : []),
    `Sampling: ${sampling.budget} candidates · ${sampling.eligible} eligible · ${sampling.returned} returned`,
    ...contrast.failures.slice(0, listed).map(({ foreground, background, state, count, example }) =>
      `  ${foreground} / ${background} (${state}) failed in ${count} of ${sampling.budget} candidates · example ${example.foregroundHex} on ${example.backgroundHex} ${ratios(example.ratio, example.required, undefined)}`),
    ...rules.slice(0, listed).map(({ rule, count, example }) =>
      `  ${rule} failed in ${count} of ${sampling.budget} candidates · example ${side(example.foreground, example.foregroundHex)} ${ratios(example.ratio, example.required, example.reason)}`),
    ...(omitted ? [`  ${omitted} more failed checks in counterpart-diagnostics.json`] : []),
    `  Similarity: ${similarity.history} near excluded history · ${similarity.duplicate} duplicate · ${similarity.selection} too close to a chosen result`,
    ...results.map(({ accent, colorDifference }, index) => `  ${String(index + 1).padStart(3, '0')} accent ${accent} · OKLab difference ${colorDifference.toFixed(4)} from ${input.source.accent}`),
  ];
}

program.command('counterpart')
  .description('Recommend the opposite mode for a kept palette or one side of a theme pair')
  .requiredOption('--from <file>', 'Palette or theme pair JSON to keep')
  .addOption(new Option('--keep <mode>', 'Side to keep; required for a theme pair').choices(['dark', 'light']))
  .addOption(new Option('--strategy <strategy>', 'brand (default), strict or similar').choices([...counterpartStrategies]))
  .option('--seed <seed>', 'Defaults to the kept palette seed')
  .option('--count <number>', 'Results to return (default 6)')
  .option('--candidates <number>')
  .option('--min-distance <number>')
  .option('--integration <file>', 'Check each side against a local project profile that covers its mode')
  .option('--exclude <path>', 'JSON array of fingerprints; only the new mode applies')
  .option('--diagnose', 'Also write counterpart-diagnostics.json explaining rejected candidates')
  .option('--suggest-accent', 'With --strategy strict, also search nearby accent lightness and write separate suggestions')
  .requiredOption('--out <directory>')
  .option('--force')
  .option('--json')
  // 固定使用者選定的一側，只生成另一模式。輸出沿用生成目錄格式，配對可直接交給 preview、validate、export 與 history；
  // 推薦依據另存 counterpart-report.json。來源不合格回 3 且不寫檔；DESIGN.md 要等使用者選定後另行匯出。
  // 診斷與主色替代都是另外的檔案與 JSON 欄位；替代配對放在 suggestions/，不計入組數，嚴格不足時仍回 4。
  .action(async (options: OutputOptions & {
    from: string; keep?: string; strategy?: string; seed?: string; count?: string; candidates?: string; minDistance?: string;
    integration?: string; exclude?: string; diagnose?: boolean; suggestAccent?: boolean;
  }) => {
    const number = (value: string | undefined) => value === undefined ? undefined : Number(value);
    const request = parseCounterpartRequest({
      schemaVersion: 1, source: await readJson(options.from), keep: options.keep, strategy: options.strategy, seed: options.seed,
      count: number(options.count), candidates: number(options.candidates), minDistance: number(options.minDistance),
      integration: options.integration === undefined ? undefined : await readJson(options.integration),
      exclude: options.exclude === undefined ? undefined : await readJson(options.exclude),
    });
    await assertSourceOutside(options.from, options.out);
    const suggested = options.suggestAccent ? suggestAccents(request) : undefined;
    const { outcome: result, diagnostics: explained } = diagnoseCounterpartRequest(request);
    const artifacts = new Map<string, string>();
    for (const [index, pair] of result.pairs.entries()) {
      const name = String(index + 1).padStart(3, '0');
      artifacts.set(`pairs/${name}.json`, exportThemePair(pair, 'json'));
      artifacts.set(`palettes/${name}-dark.json`, exportPalette(pair.dark, 'json'));
      artifacts.set(`palettes/${name}-light.json`, exportPalette(pair.light, 'json'));
      artifacts.set(`tokens/${name}.css`, exportThemePair(pair, 'css'));
    }
    artifacts.set('manifest.json', `${canonicalJson({ format: generationFormat, ...versions, command: 'counterpart', request, diagnostics: result.diagnostics })}\n`);
    artifacts.set('contrast-report.json', `${canonicalJson(result.pairs.map(({ pairId, dark, light }) => ({ pairId, dark: dark.contrast, light: light.contrast })))}\n`);
    artifacts.set('counterpart-report.json', `${canonicalJson(result.report)}\n`);
    if (options.diagnose) artifacts.set('counterpart-diagnostics.json', `${canonicalJson(explained)}\n`);
    if (suggested) {
      artifacts.set('accent-suggestions.json', `${canonicalJson(suggested.report)}\n`);
      for (const [index, pair] of suggested.pairs.entries()) artifacts.set(`suggestions/${String(index + 1).padStart(3, '0')}.json`, exportThemePair(pair, 'json'));
    }
    if (result.integration) artifacts.set('integration-report.json', `${canonicalJson(result.integration)}\n`);
    artifacts.set('preview.html', renderPreview(result.pairs, false, 'both', { project: result.integration?.palettes }));
    await writeArtifacts(options.out, artifacts, { force: options.force === true, directory: true, paired: true, skillRoot });
    if (result.pairs.length < request.count) {
      process.exitCode = 4;
      const findings = result.integration?.diagnostics[result.report.target];
      if (findings?.status === 'checked' && findings.failures.length) {
        console.error(`${result.report.target} project rules: ${findings.failures.slice(0, 4).map(({ id, count }) => `${id} (${count})`).join(', ')}`);
      }
    }
    // 人讀輸出列出名次與分數（相似度，不是通過率）；逐項差異在 counterpart-report.json 與 --json 輸出。
    const lines = result.report.results.map(({ rank, score }) => `${String(rank).padStart(3, '0')} score ${score === null ? 'not scored' : score.toFixed(1)}`);
    const suggestionLines = !suggested ? [] : suggested.pairs.length ? [
      'Adjusted accents (not strict results) · nearest in the search range:',
      ...suggested.report.suggestions.map(({ rank, accent, colorDifference }) => {
        const name = String(rank).padStart(3, '0');
        return `  ${name} ${suggested.report.original} → ${accent} · OKLab difference ${colorDifference.toFixed(4)} · suggestions/${name}.json`;
      }),
    ] : [suggested.report.search.infeasible === suggested.report.search.accents // 只有每個主色都被預檢證明無解，才說整個色相無解；取樣沒找到不算證明。
      ? 'Adjusted accents: every lightness of this hue conflicts with a fixed condition. Try --strategy brand or review the project rules.'
      : `Adjusted accents: none found in ${suggested.report.search.trials} trials; a solution may still exist.`];
    report(options.json, {
      ...versions, request, ...result, ...(options.diagnose && { counterpartDiagnostics: explained }), ...(suggested && { accentSuggestions: suggested }),
    }, [`${result.pairs.length}/${request.count} counterparts · keep ${request.keep} → ${result.report.target} · ${request.strategy} · seed ${request.seed}`,
      ...lines, ...result.report.diagnostics.warnings, ...(options.diagnose ? describeDiagnostics(explained) : []), ...suggestionLines].join('\n'));
  });

registerHistory(program, parseTheme, skillRoot);

// 略過項目只列位置、名稱與原因；原文摘錄留在 JSON，不直接輸出到終端。
function describeSkips(skipped: readonly ProjectCssSkip[], listed: number) {
  return [
    ...skipped.slice(0, listed).map(({ line, name, scope, reason }) => `  line ${line}${name ? ` ${name}` : ''}${scope ? ` in ${scope}` : ''}: ${reason}`),
    ...(skipped.length > listed ? [`  ${skipped.length - listed} more with --json`] : []),
  ];
}

// 健檢的人讀摘要：先列已知失敗，再列待處理的數量。刻意不使用「通過」字樣，避免被當成整站結論。
function describeAudit({ sides, summary, missingCounterparts, source }: AuditReport) {
  const listed = 20;
  const failures = Object.entries(sides).flatMap(([mode, side]) => side.checks.filter(({ pass }) => !pass).map((check) => ({ mode, ...check })));
  return [
    summary.checked ? `${summary.failed} of ${summary.checked} checked pairs failed · ${summary.unverified} unverified · ${summary.complete ? 'complete' : 'incomplete'}`
      : `No color pair could be checked · ${summary.unverified} unverified · incomplete`,
    ...failures.slice(0, listed).map(({ mode, foreground, background, state, foregroundHex, backgroundHex, ratio, required }) =>
      `  ${mode} ${foreground} / ${background} (${state}) ${foregroundHex} on ${backgroundHex} ${formatRatio(ratio)} < ${required}`),
    ...(failures.length > listed ? [`  ${failures.length - listed} more with --json`] : []),
    ...Object.entries(sides).map(([mode, { colors, duplicates, similar, similarOmitted, unmapped }]) =>
      `${mode}: ${colors.length} colors · ${duplicates.length} repeated values · ${similar.length + similarOmitted} similar pairs · ${unmapped.length} without a role`),
    `${missingCounterparts.length} without a counterpart in the other mode · ${summary.unreviewed} not reviewed · ${summary.skipped} skipped`,
    `Source: ${source.origin ?? 'not stated'} · License: ${source.license ?? 'not stated'}`,
    'Covers only the mapped variables and listed states; this is not a whole-site result.',
  ];
}

program.command('audit <css>')
  .description('List color variables in a local CSS file, or audit them against a reviewed map')
  .option('--map <file>', 'Reviewed list (the "review" object of the listing, with every mode confirmed)')
  .option('--json')
  // 沒有 --map 時只列清單與審閱草稿，不猜測模式就下判定。只讀不寫；必檢失敗仍輸出完整報告並回 3。
  .action(async (path: string, options: { map?: string; json?: boolean }) => {
    // 最多讀到上限後一個位元組，過大的檔案不會整個載入；是否超限仍由共用解析器判定。
    const chunks: Buffer[] = [];
    for await (const chunk of createReadStream(path, { end: projectCssLimit })) chunks.push(chunk);
    const input = Buffer.concat(chunks);
    if (options.map === undefined) {
      const inventory = inventoryProjectCss(input);
      const pending = inventory.review.entries.filter(({ mode }) => mode === null).length;
      report(options.json, inventory, [
        `${inventory.entries.length} color variables · ${inventory.skipped.length} skipped · ${pending} need a mode`,
        ...inventory.entries.map(({ line, scope, name, hex, value, ambiguous, mode, role }) =>
          `  line ${line} ${scope} ${name} ${hex}${value !== hex ? ` from ${value.replace(/\s+/g, ' ')}` : ''} · ${mode ?? 'mode to confirm'} · ${role ?? 'no role suggested'}${ambiguous ? ' · same name, different values' : ''}`),
        ...(inventory.skipped.length ? ['Skipped:', ...describeSkips(inventory.skipped, 20)] : []),
        'Save the "review" object from --json, confirm each mode, role and layer, then rerun with --map.',
      ].join('\n'));
      return;
    }
    const result = auditProjectCss(input, await readJson(options.map));
    if (result.summary.failed) process.exitCode = 3;
    report(options.json, result, describeAudit(result).join('\n'));
  });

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
  .option('--integration <file>', 'Validate an explicit local project profile')
  // 無效輸入與有效資料中不合格的色對分開回報。
  .action(async (input: string, options: Pick<GenerateOptions, 'json' | 'integration'>) => {
    const theme = await readTheme(input);
    const palettes = 'pairId' in theme ? [theme.dark, theme.light] : [theme];
    const basePass = palettes.every((palette) => palette.contrast.every(({ pass }) => pass));
    let integration: IntegrationReport | undefined;
    if (options.integration) {
      const profile = parseIntegrationProfile(await readJson(options.integration));
      if (!palettes.some(({ mode }) => profile.modes[mode])) {
        throw new ContractError('INVALID_INPUT', 'Project profile does not apply to this palette.');
      }
      integration = projectReport(profile, palettes);
    }
    const pass = basePass && (integration?.palettes.every(({ checks }) => checks.every((check) => check.pass)) ?? true);
    if (!pass) process.exitCode = 3;
    // 用途附在驗證輸出而非 palette JSON，讓舊檔仍使用相同 schema。
    const contrast = palettes.map((palette) => palette.contrast.map((check) => ({ ...check, usage: contrastUsage(check) })));
    report(options.json, {
      id: 'pairId' in theme ? theme.pairId : theme.id, pass, contrast: contrast.length === 1 ? contrast[0] : { dark: contrast[0], light: contrast[1] },
      ...(integration && { basePass, integration }),
    }, pass ? 'Required color pairs pass.' : 'Required color pairs failed.');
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

program.command('export <input>')
  .description('Export selected tokens, record DESIGN.md, or map every candidate of a generation directory to CSS')
  .addOption(new Option('--format <format>').choices([...exportFormats, 'design']).makeOptionMandatory())
  .requiredOption('--out <path>')
  .option('--force')
  .option('--json')
  .option('--map <file>', 'Apply an explicit local CSS variable mapping')
  .option('--integration <file>', 'Revalidate mapped project roles, or explain project roles in DESIGN.md, against a local profile')
  // 單一檔案代表使用者的選定方案；目錄僅供映射後的批次 CSS，任一組不合格就整批不寫。
  // DESIGN.md 搭配 --integration 時以目前 HEX 重算專案檢查，不讀可能過期的報告檔。
  .action(async (input: string, options: OutputOptions & { format: ExportFormat | 'design'; map?: string; integration?: string }) => {
    const bulk = (await stat(input)).isDirectory();
    if ((options.map && options.format !== 'css') || (bulk && !options.map)) {
      throw new ContractError('INVALID_INPUT', bulk
        ? 'A generation directory requires --format css with --map.' : 'Provide --map with --format css.');
    }
    const design = options.format === 'design';
    if (options.integration && !options.map && !design) {
      throw new ContractError('INVALID_INPUT', 'Use --integration only with --map or --format design.');
    }
    const { mapping, profile } = await readMapping(options, design);
    // 單檔與批次共用同一段摘要，未對應的角色在兩種路徑都看得到。
    const describe = (reviews: ReturnType<typeof exportMappedCss>['reviews']) => reviews.map(({ mode, variables, unmapped }) =>
      `${mode}: ${variables.map(({ name, role, hex }) => `${name}=${hex}${role ? ` (${role})` : ' (fixed)'}`).join(', ')}\nUnmapped: ${unmapped.join(', ') || 'none'}`);
    if (bulk) {
      const { names, themes } = await readThemeDirectory(input);
      if (!themes.length) throw new ContractError('INVALID_INPUT', 'No palettes or pairs to export.');
      const artifacts = new Map<string, string>();
      const exports: { file: string; id: string; reviews: ReturnType<typeof exportMappedCss>['reviews'] }[] = [];
      const failures: string[] = [];
      for (const [index, theme] of themes.entries()) {
        const name = names[index].slice(0, 3);
        try {
          const { css, reviews } = exportMappedCss(theme, mapping!, profile);
          artifacts.set(`${name}.css`, css);
          exports.push({ file: `${name}.css`, id: 'pairId' in theme ? theme.pairId : theme.id, reviews });
        } catch (error) {
          // 只有驗證未過才彙整成結束碼 3；映射不涵蓋模式或缺設定屬輸入錯誤，直接拋出由頂層回 2。
          // 收齊驗證失敗編號再回報，使用者不必逐次重跑。
          if (!(error instanceof ContractError) || error.code !== 'VALIDATION_FAILED') throw error;
          failures.push(`Mapped export failed for ${name}: ${error.message}`);
        }
      }
      if (failures.length) {
        console.error(failures.join('\n'));
        process.exitCode = 3;
        return;
      }
      await writeArtifacts(options.out, artifacts, { force: options.force === true, directory: true, cssOnly: true, skillRoot });
      report(options.json, { path: options.out, format: options.format, exports },
        [`Wrote ${exports.length} files to ${options.out}`, ...exports.flatMap(({ file, reviews }) => [file, ...describe(reviews)])].join('\n'));
      return;
    }
    const theme = await readTheme(input);
    const mapped = mapping ? exportMappedCss(theme, mapping, profile) : undefined;
    const project = design && profile
      ? ('pairId' in theme ? [theme.dark, theme.light] : [theme]).map((side) => inspectProjectPalette(side, profile)) : undefined;
    const data = mapped?.css ?? ('pairId' in theme
      ? (options.format === 'design' ? renderPairDesign(theme, project) : exportThemePair(theme, options.format))
      : (options.format === 'design' ? renderDesign(theme, undefined, project) : exportPalette(theme, options.format)));
    await writeArtifacts(options.out, new Map([['output', data]]), { force: options.force === true, directory: false, skillRoot });
    report(options.json, { path: options.out, format: options.format, id: 'pairId' in theme ? theme.pairId : theme.id, mapping: mapped?.reviews },
      [`Wrote ${options.out}`, ...describe(mapped?.reviews ?? [])].join('\n'));
  });

program.command('preview <input>')
  .description('Create an offline HTML preview from a palette or generation directory')
  .requiredOption('--out <path>')
  .option('--force')
  .option('--json')
  .option('--template <template>', 'Built-in template (dashboard, admin, content) or a custom HTML file for --layout review')
  .addOption(new Option('--layout <layout>').choices(['grid', 'review']).default('grid'))
  .option('--map <file>', 'List the mapped CSS variables for each candidate')
  .option('--integration <file>', 'Revalidate mapped project roles against a local profile')
  .option('--template-width <px>', 'Viewport width the custom template is rendered at before scaling (320-2560, default 1280)')
  // 依檔名排序維持初始候選順序；部分結果的空目錄也能呈現。
  // --template 為內建名稱時沿用內建範本；其他值視為檔案路徑，讀入後交給共用套件檢查（規則只在 preview-components）。
  // --template-width 只在這裡驗證範圍與搭配，縮放規則在共用套件。
  .action(async (input: string, options: OutputOptions & { template?: string; layout: 'grid' | 'review'; map?: string; integration?: string; templateWidth?: string }) => {
    const builtIn = options.template === undefined ? undefined : Object.keys(previewTemplates).includes(options.template) ? options.template as PreviewTemplate : undefined;
    if (options.template !== undefined && !builtIn && options.layout !== 'review') {
      throw new ContractError('INVALID_INPUT', 'A custom template requires --layout review.');
    }
    const templateWidth = options.templateWidth === undefined ? undefined : Number(options.templateWidth);
    if (templateWidth !== undefined && !(/^\d+$/.test(options.templateWidth!) && templateWidth >= 320 && templateWidth <= 2560)) {
      throw new ContractError('INVALID_INPUT', '--template-width must be an integer from 320 to 2560.');
    }
    if (templateWidth !== undefined && (options.template === undefined || builtIn)) {
      throw new ContractError('INVALID_INPUT', '--template-width requires a custom template file.');
    }
    const customTemplate = options.template !== undefined && !builtIn ? parseCustomTemplate(await readFile(options.template, 'utf8')) : undefined;
    const { mapping, profile: mappingProfile } = await readMapping(options);
    let palettes: (Palette | ThemePair)[];
    let emptyMode: ThemeRequest['mode'] | undefined;
    let project: ProjectPalette[] | undefined;
    let summaryLanguage: SummaryLanguage | undefined;
    if ((await stat(input)).isDirectory()) {
      const { entries, dual, themes } = await readThemeDirectory(input);
      if (dual) emptyMode = 'both';
      palettes = themes;
      if (entries.includes('manifest.json')) {
        const manifest = await readJson(join(input, 'manifest.json'));
        if (manifest && typeof manifest === 'object' && 'format' in manifest && manifest.format === generationFormat && 'request' in manifest) {
          if (palettes.length === 0 && !dual) emptyMode = parseThemeRequest(manifest.request).mode;
          if ('summaryLanguage' in manifest && (manifest.summaryLanguage === 'en' || manifest.summaryLanguage === 'zh-TW')) {
            summaryLanguage = manifest.summaryLanguage;
          }
          const request = manifest.request;
          if (request && typeof request === 'object' && 'integration' in request) {
            project = [];
            if (entries.includes('integration-report.json')) {
              const profile = integrationProfileSchema.safeParse(request.integration);
              const contents = await readJson(join(input, 'integration-report.json')).catch((error: unknown) => {
                // 附加報告不完整仍可查看基礎候選；檔案權限等 I/O 錯誤維持原行為。
                if (error instanceof ContractError && error.code === 'INVALID_INPUT') return undefined;
                throw error;
              });
              const parsed = integrationReportSchema.safeParse(contents);
              if (profile.success && parsed.success && canonicalHash(profile.data) === parsed.data.profileHash) project = parsed.data.palettes;
            }
          }
        }
      }
    } else {
      palettes = [await readTheme(input)];
    }
    const sides = palettes.flatMap((palette) => 'pairId' in palette ? [palette.dark, palette.light] : [palette]);
    const summaries = summaryLanguage && summarizeCandidates(sides, summaryLanguage, project);
    await writeArtifacts(options.out, new Map([['output', renderPreview(palettes, false, emptyMode, { template: builtIn, customTemplate, templateWidth, summaries, project, layout: options.layout, mapping, profile: mappingProfile })]]), { force: options.force === true, directory: false, skillRoot });
    // 僅提醒不視為失敗；走 stderr 讓 --json 的 stdout 仍是單一文件。
    const { failedPalettes, failedIds } = adminSummary(builtIn === 'admin' ? sides : [], project);
    if (failedPalettes) console.error(`${failedPalettes} palettes have failing admin role checks: ${failedIds}.`);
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
    // 找不到色值多半是寫法不支援，附上原因才知道要改哪裡。
    if (error instanceof ProjectCssError && error.skipped.length) console.error(describeSkips(error.skipped, 5).join('\n'));
    process.exitCode = error instanceof ContractError && error.code === 'VALIDATION_FAILED' ? 3 : 2;
  } else {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
