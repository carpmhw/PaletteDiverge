import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { engineVersion, explore, exploreThemes, importPalette, importThemePair, inspectProjectPalette, summarizeCandidates } from '../../packages/color-engine/src/index.ts';
import { collectCandidates } from '../../packages/color-engine/src/exploration.ts';
import { parseExplorationRequest, parseIntegrationProfile } from '../../packages/palette-schema/src/index.ts';
import { adminSummary, adminThemeSummary, renderPreview } from '../../packages/preview-components/src/index.ts';

const request = { schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12 } as const;

test('離線預覽列出元件對照，嵌入版只有主色行', () => {
  const palette = explore(request).palettes[6];
  const file = renderPreview([palette]);
  expect(file).toContain('Accent: fill ✓ · text 3.0');            // 最低值落在 3.0x
  expect(file).toContain('(reference, not checked)');
  expect(file).toContain('<caption>Component checks</caption>');
  expect(file).toContain('<p class="meta accent-usage">Accent: fill ✓ · text 3.02:1 ✗ (reference, not checked) · links use link ✓</p>');
  expect(file).toContain('<th scope="row">Accent as text</th><td>accent / surface</td><td>3.30</td><td>4.5:1</td><td>Reference · not checked</td>');
  const embedded = renderPreview([palette], true);
  expect(embedded).toContain('class="meta accent-usage"');
  expect(embedded).not.toContain('component-checks');
});

test('split 時主色已合格不稱 fill only，未合格才稱 fill only', () => {
  const profile = parseIntegrationProfile({ schemaVersion: 1, modes: { dark: {
    roleSet: 'admin', textUsage: { accent: ['background', 'surface', 'surfaceRaised'] }, accentUsage: 'split', onText: 'tinted',
    avoidHues: [
      { id: 'avoid-tape-yellow', roles: ['@accents', '@charts'], from: 60, to: 110 },
      { id: 'reserve-success', roles: ['accent', 'background', 'surface'], from: 130, to: 160 },
      { id: 'reserve-danger', roles: ['accent', 'background', 'surface'], from: 10, to: 40 }],
    maxChroma: { background: 0.05, surface: 0.05 },
    fixedColors: [
      { id: 'address-tape', hex: '#f6e27a', on: ['surface', 'background'], minContrast: 3, awayFrom: ['accent', 'link'],
        minHueDistance: 40, textOn: { color: '#2b2300', minContrast: 4.5 } },
      { id: 'address-tape-private', hex: '#f4d3d0', on: ['surface'], minContrast: 3, textOn: { color: '#3a1714', minContrast: 4.5 } }],
  } } });
  // 圖表色調整讓 12 組選取改變，改從全部合格候選取指定主色。
  const { eligible } = collectCandidates(parseExplorationRequest({ ...request, candidates: 512, integration: profile }));
  const line = (accent: string) => {
    const entry = eligible.find((candidate) => candidate.palette.tokens.accent.hex === accent);
    expect(entry).toBeDefined();
    const palette = entry!.palette;
    return renderPreview([palette], false, undefined, { project: [inspectProjectPalette(palette, profile)] })
      .match(/<p class="meta accent-usage">.*?<\/p>/)![0];
  };
  expect(line('#00e0ff')).toContain('text checked on background/surface/surfaceRaised');
  expect(line('#00e0ff')).not.toContain('fill only');
  expect(line('#008aca')).toContain('fill only, text uses accentText');
});

// 判斷依據是報告中的 fill 列，而非 accentText 是否與主色不同：fitHue 退回主色時仍須稱 fill only。
test('主色用途行依報告的 fill 列判斷，fitHue 退回主色時仍稱 fill only', () => {
  const result = explore({ ...request, candidates: 64 });
  const palette = result.palettes[0];
  const accent = palette.tokens.accent.hex;
  const row = (id: string, usage: 'fill' | 'text', foreground: string) =>
    ({ id, foreground, background: 'surface', state: 'default', usage, ratio: 2, required: 4.5, pass: usage === 'fill' });
  const outcome = { id: palette.id, mode: palette.mode, tokenHash: palette.tokenHash, status: 'checked', derivedTokens: { accentText: accent },
    checks: [row('textUsage.accent.surface', 'fill', 'accent'), row('textUsage.accentText.surface', 'text', 'accentText')] };
  const html = renderPreview([palette], false, undefined, { project: [outcome as never] });
  expect(html.match(/<p class="meta accent-usage">.*?<\/p>/)![0]).toContain('fill only, text uses accentText');
  expect(html.match(/<p class="meta accent-usage">.*?<\/p>/)![0]).toMatch(/fill only, text uses accentText \(lowest [\d.]+:1 ✗\)/);
});

test('雙主題兩側都有元件對照', () => {
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  expect(renderPreview(result.pairs).match(/Component checks/g)).toHaveLength(2);
});

test('專案檢查改用已驗證的主色行，固定色名稱經跳脫且表格排在專案驗證之前', () => {
  const profile = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  profile.modes.dark.fixedColors[1].id = '<tape>';
  const result = explore({ ...request, integration: profile });
  const file = renderPreview([result.palettes[0]], false, undefined, { project: result.integration!.palettes });
  expect(file).toMatch(/Accent: fill ✓ · text checked on background\/surface\/surfaceRaised, lowest \d+\.\d\d:1 ✓ · links use link ✓/);
  expect(file).toContain('<th scope="row">Fixed color · &lt;tape&gt;</th><td>&lt;tape&gt; / surface</td>');
  expect(file).not.toContain('<tape>');
  expect(file).not.toContain('Reference · not checked');
  expect(file.indexOf('<caption>Component checks</caption>')).toBeLessThan(file.indexOf('<summary>Project validation</summary>'));
});

test('匯入報告的底色名稱是自由文字，主色行與配對欄都須跳脫', () => {
  const profile = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  const result = explore({ ...request, integration: profile });
  const background = '<img src=x onerror=alert(1)>';
  const project = result.integration!.palettes.map((outcome) => ({ ...outcome,
    checks: outcome.checks.map((check) => check.background ? { ...check, background } : check) }));
  for (const embedded of [false, true]) {
    const html = renderPreview([result.palettes[0]], embedded, undefined, { project });
    expect(html).toContain('checked on &lt;img src=x onerror=alert(1)&gt;/');
    expect(html).not.toContain('<img');
  }
});

test('admin 版型標明後台角色來源，並畫出所有固定色', () => {
  const plain = explore(request).palettes[0];
  const onDemand = renderPreview([plain], false, undefined, { template: 'admin' });
  expect(onDemand).toContain('<p>Same layout and content in every palette.</p><p class="role-status">Admin layout · 19 admin roles derived on demand</p>');
  expect(onDemand).toMatch(/data-admin-roles style="[^"]*; --navBackground: #[0-9a-f]{6}/);
  expect(renderPreview([plain])).not.toContain('role-status');
  const embedded = renderPreview([plain], true, undefined, { template: 'admin' });
  expect(embedded).toContain('data-admin-roles style=');
  expect(embedded).not.toContain('Admin layout');
  expect(renderPreview([], false, 'dark', { template: 'admin' })).not.toContain('class="role-status"');

  const profile = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  const result = explore({ ...request, integration: profile });
  const file = renderPreview([result.palettes[0]], false, undefined, { template: 'admin', project: result.integration!.palettes });
  expect(file).toContain('Admin layout · 19 admin roles applied (project profile)');
  // 固定色在兩個底色各有一列檢查，色票仍只畫一次並維持設定順序。
  expect([...file.matchAll(/class="project-swatch" style="background-color:(#[0-9a-f]{6})" aria-hidden="true"><\/span> ([^<]+)</g)]
    .map(([, hex, name]) => [hex, name])).toEqual([['#f6e27a', 'address-tape'], ['#f4d3d0', 'address-tape-private']]);
});

test('只有部分面板來自專案設定時列出數量，主題配對兩側分開計算', () => {
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 2,
    integration: { schemaVersion: 1, modes: { dark: { roleSet: 'admin' } } } });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  expect(renderPreview(result.pairs, false, undefined, { template: 'admin', project: result.integration!.palettes }))
    .toContain('Admin layout · 19 admin roles applied (project profile for 2 of 4 palettes, derived for the rest)</p>');
});

test('推導檢查失敗時頁首累計失敗數，檢查名稱去重並排序', () => {
  const [source] = explore(request).palettes;
  const black = importPalette({ ...source, tokens: { ...source.tokens, background: { ...source.tokens.background, hex: '#000000' } } });
  expect(renderPreview([black, black], false, undefined, { template: 'admin' }))
    .toContain('<p class="role-status">Admin layout · 19 admin roles derived on demand · 2 checks failed: admin.navBackground</p>');
  // 背景與表面同色時沒有中間層；刻意排在前面，確認名稱依字母而非面板順序。
  const flat = importPalette({ ...source, tokens: { ...source.tokens, surface: { ...source.tokens.surface, hex: source.tokens.background.hex } } });
  expect(renderPreview([flat, black], false, undefined, { template: 'admin' }))
    .toMatch(/checks failed: admin\.navBackground, admin\.surfaceSunken[^<]*<\/p>/);
});

test('即時推導時狀態徽章改列淡底配對，其他版型仍列實色結果', () => {
  const [palette] = explore(request).palettes;
  expect(renderPreview([palette], false, undefined, { template: 'admin' }))
    .toMatch(/<th scope="row">Status badge<\/th><td>successText \/ successSubtle<\/td><td>\d+\.\d\d<\/td><td>4\.5:1<\/td><td>Pass<\/td>/);
  expect(renderPreview([palette])).toContain('<th scope="row">Status badge</th><td>onSuccess / success</td>');
});

test('grid 版面與未指定版面逐位元相同，嵌入版忽略 review', () => {
  const { palettes } = explore({ ...request, count: 2 });
  for (const embedded of [false, true]) {
    expect(renderPreview(palettes, embedded, undefined, { layout: 'grid' })).toBe(renderPreview(palettes, embedded));
  }
  expect(renderPreview(palettes, true, undefined, { layout: 'review' })).toBe(renderPreview(palettes, true));
});

test('grid 輸出不含審閱版面，且與加入審閱版面前逐位元相同', () => {
  const { palettes } = explore({ ...request, count: 2 });
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  for (const html of [renderPreview(palettes), renderPreview(result.pairs, false, undefined, { layout: 'grid' })]) {
    for (const marker of ['candidate-list', 'review-panel', 'data-step', '.review']) expect(html).not.toContain(marker);
  }
  // 基準取自 0b3b054 的 renderPreview；版號隨發佈變動，雜湊前先固定。刻意修改 grid 版面時才更新。
  const stable = renderPreview(palettes).replaceAll(`Engine: ${engineVersion}`, 'Engine: x');
  expect(createHash('sha256').update(stable).digest('hex')).toBe('e7489942165ee4279d09705b57b837de49ae6b694c7fcd763594b62d8da2083e');
});

test('顯示的對比值無條件捨去，未達標的 4.4965 不會顯示成 4.50', () => {
  const [source] = explore({ ...request, count: 1 }).palettes;
  const { tokens } = source;
  // 主色 #008cb5 在 #001d27 上為 4.4965；三個底色都設為同色，最低值行與對照表才會一致。
  const edge = importPalette({ ...source, tokens: { ...tokens, accent: { ...tokens.accent, hex: '#008cb5' },
    background: { ...tokens.background, hex: '#001d27' }, surface: { ...tokens.surface, hex: '#001d27' }, surfaceRaised: { ...tokens.surfaceRaised, hex: '#001d27' } } });
  const html = renderPreview([edge]);
  expect(html).toContain('<td>accent / surface</td><td>4.49</td><td>4.5:1</td><td>Reference · not checked</td>');
  expect(html).toMatch(/class="meta accent-usage">[^<]*text 4\.49:1 ✗/);
  expect(html).not.toContain('4.50');
});

test('review 版面保留相同的元件對照數字，並以候選清單切換', () => {
  const { palettes } = explore(request);
  const grid = renderPreview(palettes, false, undefined, { layout: 'grid' });
  const review = renderPreview(palettes, false, undefined, { layout: 'review' });
  const tables = (html: string) => html.match(/<table class="component-checks">.*?<\/table>/g);
  expect(tables(review)).toHaveLength(12);
  expect(tables(review)).toEqual(tables(grid));
  expect(review).toContain('<nav class="candidate-list" aria-label="Candidates">');
  expect(review).toContain('<button type="button" data-step="-1">Previous</button><output class="position">Palette 1 of 12</output>'
    + '<button type="button" data-step="1">Next</button>');
  const { tokens } = palettes[0];
  const strip = [tokens.background, tokens.surface, tokens.accent, tokens.link, tokens.warning]
    .map(({ hex }) => `<span style="background-color:${hex}"></span>`).join('');
  expect(review).toContain(`aria-pressed="true" data-position="Palette 1 of 12"><span class="swatches" aria-hidden="true">${strip}</span>Palette 1</button>`);
});

test('review 的名稱行與主色用途行在範例之前，且不重複出現在資訊欄', () => {
  const { palettes } = explore({ ...request, count: 2 });
  const summaries = summarizeCandidates(palettes, 'en');
  const html = renderPreview(palettes, false, undefined, { layout: 'review', summaries });
  const [first] = html.split('<article ').slice(1);
  const heading = first.match(/<\/h2><div class="review-heading">(.*?)<\/div><div class="review-panel">/s);
  expect(heading).not.toBeNull();
  expect(heading![1]).toContain(summaries[0].label);
  expect(heading![1]).toContain('Accent:');
  expect(first.indexOf('accent-usage')).toBeLessThan(first.indexOf('class="sample'));
  expect(first.match(/class="meta accent-usage"/g)).toHaveLength(1);
  expect(first.split(summaries[0].label).length - 1).toBe(1);
  expect(renderPreview(palettes, false, undefined, { summaries })).not.toContain('review-heading');
  expect(renderPreview(palettes, false, undefined, { layout: 'grid' })).not.toContain('review-heading');
});

test('review 候選項以跳脫後的摘要標籤命名，配對取深色側', () => {
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 2 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  const sides = result.pairs.flatMap(({ dark, light }) => [dark, light]);
  const summaries = summarizeCandidates(sides, 'en').map((summary) => ({ ...summary, label: `<${summary.mode}>` }));
  const html = renderPreview(result.pairs, false, undefined, { layout: 'review', summaries });
  expect(html).toContain('</span>&lt;dark&gt;</button>');
  expect(html).not.toContain('</span>&lt;light&gt;</button>');
  expect(renderPreview(result.pairs, false, undefined, { layout: 'review' })).toContain('</span>Theme pair 2</button>');
});

test('帶映射時每個面板列出變數來源與未映射角色，無法匯出的組只換成原因', () => {
  const [source] = explore(request).palettes;
  const black = importPalette({ ...source, tokens: { ...source.tokens, background: { ...source.tokens.background, hex: '#000000' } } });
  // 映射通常已由 schema 驗證；直接傳入帶標記的名稱，確認寫入前仍會跳脫。
  const mapping = { schemaVersion: 1 as const, selector: 'data-theme' as const, modes: { dark: { variables: [
    { name: '--<b>', role: 'navBackground' as const }, { name: '--tape', hex: '#f6e27a' },
  ] } } };
  const html = renderPreview([source, black], false, undefined, { mapping });
  const [passed, failed] = html.split('<article ').slice(1);
  expect(passed).toContain('<table class="mapped-variables"><caption>Mapped variables</caption><thead><tr>'
    + '<th scope="col">Variable</th><th scope="col">HEX</th><th scope="col">Source</th></tr></thead>');
  expect(passed).toMatch(/<th scope="row">--&lt;b&gt;<\/th><td>#[0-9a-f]{6}<\/td><td>navBackground<\/td>/);
  expect(passed).toContain('<tr><th scope="row">--tape</th><td>#f6e27a</td><td>fixed</td></tr></tbody></table></div><p class="meta">Unmapped: background, ');
  // 變數表預設收合以免把範例推出視野；無法匯出是阻擋狀態，不收合。
  const [details] = passed.match(/<details class="mapped-variables-details">.*?<\/details>/s)!;
  expect(details).toMatch(/^<details class="mapped-variables-details"><summary>Mapped variables \(2; (\d+) unmapped\)<\/summary>/);
  expect(details).toContain('<table class="mapped-variables">');
  expect(details).toContain('<p class="meta">Unmapped: ');
  expect(Number(details.match(/(\d+) unmapped/)![1])).toBe(details.match(/Unmapped: ([^<]+)</)![1].split(', ').length);
  expect(failed).not.toContain('mapped-variables-details');
  expect(html).not.toContain('<b>');
  expect(failed).toContain('<p class="meta">Cannot export: Admin role checks failed for dark; CSS was not exported.</p>');
  expect(failed).not.toContain('mapped-variables');
  expect(renderPreview([source], true, undefined, { mapping })).toBe(renderPreview([source], true));
});

test('配對以整組判定可否匯出，專案設定一併套用', () => {
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 1 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  const variables = [{ name: '--accent-text', role: 'accentText' as const }];
  const darkOnly = { schemaVersion: 1 as const, selector: 'data-theme' as const, modes: { dark: { variables } } };
  expect(renderPreview(result.pairs, false, undefined, { mapping: darkOnly, profile: {
    schemaVersion: 1, modes: { dark: { textUsage: { accent: ['surface'] }, accentUsage: 'split' } },
  } }).match(/Cannot export: CSS mapping does not cover light\./g)).toHaveLength(2);
});

test('numbers 取代欄標題的候選編號，內嵌與離線檔一致', () => {
  const { palettes } = explore({ ...request, count: 4 });
  for (const embedded of [false, true]) {
    const html = renderPreview(palettes, embedded, undefined, { numbers: [1, 2, 3, 6] });
    expect(html).toContain('<h2>Palette 6</h2>');
    expect(html).not.toContain('Palette 4');
  }
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 2 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  for (const embedded of [false, true]) {
    const html = renderPreview(result.pairs, embedded, undefined, { numbers: [3, 6] });
    expect(html).toContain('<h2>Theme pair 6 · Light</h2>');
    expect(html).not.toContain('Theme pair 1');
  }
});

test('內嵌單組只在提供摘要時於範例上方顯示名稱', () => {
  const { palettes } = explore({ ...request, count: 1 });
  const summaries = summarizeCandidates(palettes, 'en').map((summary) => ({ ...summary, label: 'Named', nearest: { id: 'x', distance: 0.1236 } }));
  const named = renderPreview(palettes, true, undefined, { summaries });
  expect(named).toContain('<p class="meta">Named · Nearest distance 0.124</p>');
  expect(named.indexOf('class="meta">Named')).toBeLessThan(named.indexOf('<div class="sample"'));
  expect(renderPreview(palettes, true)).not.toContain('class="meta">');
});

test('後台角色狀態以候選計組，配對任一面推導失敗只算一組', () => {
  const options = { schemaVersion: 1 as const, mode: 'both' as const, seed: '20261205', count: 2 };
  const result = exploreThemes(options);
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  expect(adminThemeSummary(result.pairs)).toEqual({ total: 2, profiled: 0, failedThemes: 0, failedIds: [] });

  const [first, second] = result.pairs;
  const { dark } = first;
  const black = importThemePair({ ...first,
    dark: { ...dark, tokens: { ...dark.tokens, background: { ...dark.tokens.background, hex: '#000000' } } } });
  const failed = adminThemeSummary([black, second]);
  expect(failed.failedThemes).toBe(1);
  expect(failed.failedIds).toContain('admin.navBackground');
  expect(adminThemeSummary([black, black]).failedIds).toEqual(failed.failedIds);
  const summary = adminSummary([black.dark, second.dark]);
  expect(Array.isArray(summary.failedIdList)).toBe(true);
  expect(summary.failedIdList).toEqual(summary.failedIds.split(', '));

  const profiled = exploreThemes({ ...options, integration: { schemaVersion: 1, modes: { dark: { roleSet: 'admin' } } } });
  if (!('pairs' in profiled)) throw new Error('Expected dual themes.');
  expect(adminThemeSummary(profiled.pairs, profiled.integration!.palettes)).toMatchObject({ total: 2, profiled: 0 });
  expect(adminThemeSummary(profiled.pairs.map(({ dark }) => dark), profiled.integration!.palettes)).toMatchObject({ total: 2, profiled: 2 });
});
