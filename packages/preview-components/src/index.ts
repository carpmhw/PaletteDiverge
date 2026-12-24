import { cssVariables, exportMappedCss } from '@palettediverge/palette-export';
import { adminRolesFor, componentChecks, contrastUsage, enhancedText, findProjectOutcome, formatRatio, hasProfileAdminRoles, simulateHex, simulateVision } from '@palettediverge/color-engine';
import type { CandidateSummary, ComponentCheck, VisionHint, VisionMode } from '@palettediverge/color-engine';
import { ContractError, adminRoles, lightPreviewCanvas, previewCanvas } from '@palettediverge/palette-schema';
import type { CssMapping, IntegrationProfile, Palette, ProjectPalette, ThemePair } from '@palettediverge/palette-schema';

export const previewTemplates = {
  dashboard: {
    label: 'Dashboard', brand: 'Fieldwork', caption: 'Workspace / Atlas', heading: 'Sprint overview',
    description: '15 changes across four workstreams.', chart: 'Changes by workstream',
    categories: ['Build 5', 'Design 4', 'Review 2', 'Ship 4'], rows: ['Interface', 'API review', 'Release'],
    table: 'Recent work', item: 'Task', filter: 'Filter tasks', dialog: 'Review sprint',
    order: ['chart', 'toolbar', 'table'],
  },
  admin: {
    label: 'Administration', brand: 'Inventory', caption: 'Operations / Stock', heading: 'Inventory register',
    description: '15 items across four warehouses.', chart: 'Items by warehouse',
    categories: ['North 5', 'South 4', 'East 2', 'West 4'], rows: ['Item 104', 'Item 109', 'Item 128'],
    table: 'Warehouse records', item: 'Item', filter: 'Filter items', dialog: 'Review inventory',
    order: ['toolbar', 'table', 'chart'],
  },
  content: {
    label: 'Content website', brand: 'The Bulletin', caption: 'Library / Issue 12', heading: 'Stories from the coast',
    description: '15 stories across four sections.', chart: 'Stories by section',
    categories: ['Field 5', 'People 4', 'Notes 2', 'Maps 4'], rows: ['The tide chart', 'Harbor notes', 'A path inland'],
    table: 'Reading list', item: 'Story', filter: 'Filter stories', dialog: 'Review story',
    order: ['table', 'chart', 'toolbar'],
  },
} as const;
export type PreviewTemplate = keyof typeof previewTemplates;
// customTemplate 須先經 parseCustomTemplate 檢查；只在離線 review 版面生效。
// templateWidth 是自訂範本看到的視窗寬度（CSS px），範圍由呼叫端驗證；沒有自訂範本時不影響輸出。
type PreviewOptions = { template?: PreviewTemplate; vision?: VisionMode; enhanced?: boolean; summaries?: readonly CandidateSummary[]; project?: readonly ProjectPalette[]; layout?: 'grid' | 'review'; mapping?: CssMapping; profile?: IntegrationProfile; numbers?: readonly number[]; titles?: readonly string[]; customTemplate?: string; templateWidth?: number };

// 依文件位置排序的禁止項；外部網址只看 src、href 與 url( 的開頭，data: 與 # 錨點不受影響。
const templateRules = [
  [/<script/i, '<script is not allowed'],
  [/<[a-z][^>]*?[\s"'/]on[a-z]+\s*=/i, 'event handler attributes are not allowed'],
  [/<link/i, '<link is not allowed'],
  [/<(?:iframe|object|embed)/i, 'embedded content is not allowed'],
  [/@import/i, '@import is not allowed'],
  [/(?:\b(?:src|href)\s*=\s*["']?|url\(\s*["']?)\s*(?:https?:|\/\/)/i, 'external URLs are not allowed'],
] as const;

// 讀入範本時檢查一次，目的是給出清楚的錯誤；真正的防護是 iframe 沙箱與 CSP，因此不做完整 HTML 解析。
// 報告文件中最前面的違規，多行標籤以屬性所在行計算；大小以 UTF-8 位元組計，與檔案大小一致。
export function parseCustomTemplate(html: string): string {
  if (new TextEncoder().encode(html).length > 512 * 1024) throw new ContractError('INVALID_INPUT', 'Template exceeds 512 KB.');
  const found = templateRules.flatMap(([pattern, reason]) => {
    const match = pattern.exec(html);
    if (!match) return [];
    // 事件屬性從標籤開頭比對，行號改指向屬性本身。
    const offset = reason.startsWith('event') ? match[0].search(/on[a-z]+\s*=$/i) : 0;
    return [{ index: match.index + offset, reason }];
  }).sort((a, b) => a.index - b.index)[0];
  if (found) throw new ContractError('INVALID_INPUT', `Template line ${html.slice(0, found.index).split('\n').length}: ${found.reason}.`);
  return html;
}

const previewStyles = `
  :root { color-scheme: dark; font: 15px/1.45 system-ui, sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #18181b; color: #f3f3f5; }
  body:has(.embedded) { background: ${previewCanvas}; }
  .page { padding: clamp(.75rem, 3vw, 2.5rem); }
  .compare { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr)); gap: 1.25rem; }
  .compare.dual { grid-template-columns: repeat(auto-fit, minmax(min(100%, 28rem), 1fr)); }
  .pair-views { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1.25rem; }
  .compare article { min-inline-size: 0; }
  .compare h2 { font-size: 1.05rem; }
  .embedded.dual { padding: .65rem; background: #18181b; }
  .embedded .pair-views { grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: .65rem; }
  .preview-layout { display: block; margin-block: 1rem; }
  .meta { overflow-wrap: anywhere; }
  .sample { --preview-canvas: ${previewCanvas}; color-scheme: dark; background: linear-gradient(var(--background), var(--background)), var(--preview-canvas); color: var(--text); padding: 1rem; border: 1px solid var(--borderSubtle); min-block-size: 31rem; }
  .sample[data-theme="light"] { --preview-canvas: ${lightPreviewCanvas}; color-scheme: light; }
  .sample :is(h3, h4, p, figure) { margin: 0; }
  .sample header, .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; }
  .sample header { justify-content: space-between; border-bottom: 1px solid var(--borderSubtle); padding-bottom: .65rem; }
  .sample header strong { font-weight: 800; letter-spacing: -.035em; }
  .workspace { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; padding-top: .85rem; }
  .sample nav { display: flex; gap: .6rem; flex-wrap: wrap; }
  @media (min-width: 35rem) {
    .embedded .workspace { grid-template-columns: 7rem minmax(0, 1fr); }
    .embedded .workspace nav { align-content: start; flex-direction: column; }
  }
  .card { background: var(--surface); border: 1px solid var(--borderSubtle); padding: .8rem; display: grid; gap: .8rem; min-inline-size: 0; }
  .muted { color: var(--textMuted); }
  .sample a { color: var(--link); }
  .sample :focus-visible { outline: 2px solid var(--focusRing); outline-offset: 2px; }
  .sample button, .sample input {
    font: inherit; padding: .35em .65em; min-block-size: 2rem; border-radius: .25rem;
    background: var(--surface); color: var(--text); border: 1px solid var(--borderInteractive);
  }
  /* 讓半透明邊界直接疊在周圍的預覽表面，與對比驗證的合成方式一致。 */
  .sample :is(button, input) { background-clip: padding-box; }
  .sample button { cursor: pointer; }
  .sample button:hover { background-color: var(--surfaceHover); }
  .sample button:disabled { color: var(--textDisabled); border-color: var(--borderSubtle); cursor: default; }
  .sample button.primary { background: var(--accent); color: var(--onAccent); border: 0; }
  .sample button.primary:hover { background: var(--accentHover); }
  .sample button.primary:active { background: var(--accentActive); }
  .sample .selected { background: var(--accentSecondary); color: var(--onAccentSecondary); padding: .15em .45em; }
  .raised { background: var(--surfaceRaised); color: var(--text); padding: .55rem; }
  .bars { display: grid; grid-template-columns: repeat(4, 1fr); align-items: end; gap: .4rem; margin-block: .55rem; block-size: 2.8rem; }
  .bars span { background: var(--bar); block-size: var(--value); border-radius: .15rem .15rem 0 0; }
  .bars span:nth-child(1) { --bar: var(--chart1); --value: 100%; }
  .bars span:nth-child(2) { --bar: var(--chart2); --value: 80%; }
  .bars span:nth-child(3) { --bar: var(--chart3); --value: 40%; }
  .bars span:nth-child(4) { --bar: var(--chart4); --value: 80%; }
  .chart-key { display: flex; flex-wrap: wrap; gap: .25rem .7rem; margin: 0; padding: 0; list-style-position: inside; }
  .sample input { max-inline-size: 100%; }
  table { text-align: start; border-collapse: collapse; inline-size: 100%; }
  :is(td, th) { text-align: start; padding: .25em .4em; border-block-end: 1px solid var(--borderSubtle, #707076); }
  caption { text-align: start; font-weight: 700; margin-block-end: .25rem; }
  .table-scroll { overflow: auto; max-inline-size: 100%; }
  .sample tbody tr:hover { background: var(--surfaceHover); }
  .badge { display: inline-block; padding: .15em .35em; border-radius: .2rem; }
  .success { color: var(--onSuccess); background: var(--success); }
  .warning { color: var(--onWarning); background: var(--warning); }
  .danger { color: var(--onDanger); background: var(--danger); }
  .info { color: var(--onInfo); background: var(--info); }
  [data-admin-roles] nav { background: var(--navBackground); color: var(--navTextMuted); padding: .35rem; }
  [data-admin-roles] nav a { color: var(--navText); padding: .15em .45em; }
  [data-admin-roles] nav a:hover { background: var(--navHover); }
  [data-admin-roles] nav .selected { background: var(--navActive); color: var(--navText); }
  [data-admin-roles] input, [data-admin-roles] thead { background-color: var(--surfaceSunken); }
  [data-admin-roles] tbody tr:hover { background-color: var(--accentSubtle); }
  [data-admin-roles] .badge { border: 1px solid; }
  [data-admin-roles] .success { background: var(--successSubtle); color: var(--successText); border-color: var(--successBorder); }
  [data-admin-roles] .warning { background: var(--warningSubtle); color: var(--warningText); border-color: var(--warningBorder); }
  [data-admin-roles] .danger { background: var(--dangerSubtle); color: var(--dangerText); border-color: var(--dangerBorder); }
  [data-admin-roles] .info { background: var(--infoSubtle); color: var(--infoText); border-color: var(--infoBorder); }
  .project-swatch { display: inline-block; inline-size: 1em; block-size: 1em; border: 1px solid currentColor; }
  .sample dialog {
    background: linear-gradient(var(--surfaceRaised), var(--surfaceRaised)),
      linear-gradient(var(--surface), var(--surface)), linear-gradient(var(--background), var(--background)), var(--preview-canvas);
    color: var(--text); border: 1px solid var(--borderInteractive); max-inline-size: 90%;
  }
  .sample dialog :is(h1, p) { margin: 0 0 .75rem; }
  dialog:modal { overscroll-behavior: contain; }
  dialog::backdrop { background: #0009; overflow: hidden; overscroll-behavior: contain; }
  .help span { display: none; }
  .help:is(:focus-within, :hover) span { display: inline; }
  .report { margin-block: .75rem; }
  .vision-hint { margin: .65rem 0; padding: .45rem; border: 1px solid currentColor; }
`;

// 內嵌比較每列最多兩個面板；另外附加而非併入共用樣式，離線檔的輸出才不會跟著改變。
// 配對深淺並列時已占兩欄，一列只放一組；只看單側時每組剩一個面板，才可兩組並排。
const embeddedStyles = `
  .embedded .compare:not(.dual) { grid-template-columns: repeat(auto-fit, minmax(max(min(100%, 26rem), calc(50% - .625rem)), 1fr)); }
  .embedded .compare.dual { grid-template-columns: minmax(0, 1fr); }
  .embedded .compare.dual:has([data-preview-mode][hidden]) { grid-template-columns: repeat(auto-fit, minmax(max(min(100%, 28rem), calc(50% - .625rem)), 1fr)); }
`;

// 只附加於 review 版面，grid 與嵌入版的輸出不受影響。
// 自訂範本要保留整個寬度給縮放後的範本，因此不加入這段分欄；拆出來讓內建範本的輸出與原本位元相同。
const reviewSplitStyles = `  @media (min-width: 72rem) {
    /* 配對或兩組並排時單側寬度不足以再分欄；只剩一側顯示時才分。 */
    .review :is(.compare:not(.two-up) > article, .compare:not(.two-up) > .pair-views:has(> [hidden]) > article) > .review-panel { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  }
`;

const reviewStyles = `
  .review { display: grid; grid-template-columns: 16rem minmax(0, 1fr); align-items: start; gap: 1.25rem; }
  /* .pair-views 自帶 display: grid，會蓋掉 hidden 的預設樣式。 */
  .review [hidden] { display: none; }
  .candidate-list { position: sticky; inset-block-start: 0; display: flex; flex-direction: column; gap: .35rem; max-block-size: 100vh; overflow: auto; padding: .25rem; background: #18181b; }
  :is(.candidate-list, .stepper) button { font: inherit; padding: .35em .65em; min-block-size: 2.25rem; cursor: pointer; }
  .candidate-list button { position: relative; display: flex; align-items: center; gap: .5rem; flex-shrink: 0; text-align: start; background: transparent; color: inherit; border: 1px solid #707076; border-radius: .25rem; }
  .candidate-list button[aria-pressed="true"] { background: #3f3f46; border-color: #f3f3f5; box-shadow: inset 0 0 0 1px #f3f3f5; }
  .candidate-list button[data-pinned] { border-style: dashed; }
  .visually-hidden { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .swatches { display: flex; flex-shrink: 0; }
  .swatches span { inline-size: .75rem; block-size: 1.25rem; }
  .review-main { min-inline-size: 0; }
  .stepper { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
  .position { font-variant-numeric: tabular-nums; }
  .review .compare { grid-template-columns: minmax(0, 1fr); }
  .review h2 { margin-block: .5rem; }
  .review .component-checks { font-size: .9em; }
  .review-panel { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; gap: 1rem; }
  @media (min-width: 64rem) {
    .review .compare.two-up { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  }
${reviewSplitStyles}  @media (width < 40rem) {
    /* 改為區塊排版，sticky 清單的可停留範圍才涵蓋整個審閱區。 */
    .review { display: block; }
    .candidate-list { z-index: 1; flex-direction: row; }
  }
`;

// 只附加於使用自訂範本的 review 版面。iframe 固定為設計寬度，外框填滿可用寬度並裁掉縮放前的版面寬度；
// 縮放比例與兩者高度由審閱 script 依內容設定。
const templateStyles = `
  .template-frame { overflow: clip; }
  /* 外框用 clip 而非 hidden：hidden 仍是捲動容器，範本內的 # 錨點 scrollIntoView 會捲動外框，裁掉上方且無法捲回。 */
  /* 固定保留捲軸空間：傳統捲軸下，外框變寬→縮放後變高→頁面出現捲軸→外框變窄→變矮→捲軸消失，會來回振盪。 */
  html { scrollbar-gutter: stable; }
  .template-frame > iframe { display: block; border: 0; transform-origin: 0 0; }
  /* 原尺寸對話框：標題列固定，只有範本區捲動。display 只在開啟時設定，避免蓋掉關閉狀態的隱藏。 */
  .full-size { padding: 0; background: #18181b; color: #f3f3f5; border: 1px solid #707076; }
  .full-size[open] { display: flex; flex-direction: column; }
  .full-size header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; padding: .5rem .75rem; }
  .full-size h3 { margin: 0; font-size: 1rem; }
  .full-size-scroll { overflow: auto; min-block-size: 0; }
  .full-size iframe { display: block; border: 0; }
  :is(.open-full, .full-size button) { font: inherit; padding: .35em .65em; min-block-size: 2.25rem; cursor: pointer; }
  .fixed-colors { display: flex; flex-wrap: wrap; gap: .25rem .75rem; }
`;

const componentLabels: Record<Exclude<ComponentCheck['component'], 'fixedColor'>, string> = {
  link: 'Link text', primaryButton: 'Primary button text', accentAsText: 'Accent as text', statusBadge: 'Status badge',
};

// 種子、版本等自由文字只進入 HTML 文字節點，避免被解析為標記。
function escapeText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// 後台角色以專案衍生結果優先，否則即時推導；失敗只計推導檢查，專案檢查另有狀態列。
// 版型、頁首狀態與 CLI 提示共用同一份統計；檢查名稱跨面板去重排序，因部分失敗項目不在元件對照表內。
export function adminSummary(palettes: readonly Palette[], project?: readonly ProjectPalette[]) {
  const outcomes = palettes.map((palette) => {
    const outcome = findProjectOutcome(palette, project);
    if (hasProfileAdminRoles(outcome)) {
      return { source: 'profile' as const, derivedTokens: outcome.derivedTokens, checks: undefined };
    }
    return { source: 'derived' as const, ...adminRolesFor(palette) };
  });
  const failures = outcomes.map(({ checks }) => checks?.filter(({ pass }) => !pass).map(({ id }) => id) ?? []);
  const failedIdList = [...new Set(failures.flat())].sort();
  return {
    outcomes,
    failedPalettes: failures.filter((ids) => ids.length).length,
    failedChecks: failures.flat().length,
    failedIdList,
    failedIds: failedIdList.join(', '),
  };
}

// 介面上的一「組」是一個候選（配對算一組），逐面結果沿用 adminSummary 再依候選歸組。
// 配對要兩面都來自專案設定才算專案組，任一面推導失敗就算失敗組。
export function adminThemeSummary(themes: readonly (Palette | ThemePair)[], project?: readonly ProjectPalette[]) {
  const groups = themes.map((theme) => adminSummary('pairId' in theme ? [theme.dark, theme.light] : [theme], project));
  return {
    total: themes.length,
    profiled: groups.filter(({ outcomes }) => outcomes.every(({ source }) => source === 'profile')).length,
    failedThemes: groups.filter(({ failedPalettes }) => failedPalettes).length,
    failedIds: [...new Set(groups.flatMap(({ failedIdList }) => failedIdList))].sort(),
  };
}

// 每組候選共用同一固定內容；動態部份僅為經 schema 驗證的 token 及安全識別碼。
// derived 只在後台版型提供，其他版型維持基礎角色。
function sample(palette: Palette, index: number, template: PreviewTemplate, vision: VisionMode, project?: ProjectPalette,
  derived?: ReturnType<typeof adminRolesFor>['derivedTokens']): string {
  const data = previewTemplates[template];
  const display = simulateVision(palette.tokens, vision, palette.mode, derived);
  const sections = {
    chart: `<figure class="raised"><figcaption>${data.chart}</figcaption>
          <div class="bars" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
          <ul class="chart-key">${data.categories.map((name) => `<li>${name}</li>`).join('')}</ul>
        </figure>`,
    toolbar: `<div class="toolbar"><label>${data.filter} <input type="text" size="11"></label>
          <button type="button" class="primary" data-open="detail-${index}">Review</button>
          <button type="button" disabled>Archive</button>
        </div>`,
    table: `<div class="table-scroll" tabindex="0" role="region" aria-label="${data.table}">
          <table><caption>${data.table}</caption><thead><tr><th scope="col">${data.item}</th><th scope="col">Status</th></tr></thead>
            <tbody><tr><th scope="row">${data.rows[0]}</th><td><span class="badge success">✓ Ready</span></td></tr>
            <tr><th scope="row">${data.rows[1]}</th><td><span class="badge warning">! Pending</span></td></tr>
            <tr><th scope="row">${data.rows[2]}</th><td><span class="badge danger">× Blocked</span></td></tr></tbody>
          </table>
        </div>`,
  };
  // 圖表以分類名稱、狀態以角色名稱列出，附距離供比較。
  const similar = (group: VisionHint['group']) => display.hints.filter((hint) => hint.group === group).map(({ roles, distance }) =>
    `${roles.map((role) => group === 'chart' ? data.categories[Number(role.slice(-1)) - 1] : role[0].toUpperCase() + role.slice(1)).join(' / ')} (${distance.toFixed(3)})`).join('; ');
  const [charts, statuses] = [similar('chart'), similar('status')];
  const hint = vision === 'original' ? '' : `<p class="vision-hint">${vision} ${vision === 'grayscale' ? 'view' : 'simulation'}. `
    + 'It is not diagnostic, does not guarantee color recognition, and does not change the contrast report.'
    + (charts && ` Similar chart categories: ${charts}.`)
    + (statuses && ` Similar status colors: ${statuses}. Add text or an icon instead of relying on color alone.`) + '</p>\n';
  const derivedCss = derived ? adminRoles.map((role) => `; --${role}: ${simulateHex(derived[role], vision)}`).join('') : '';
  // 同一固定色在每個底色各有一列檢查；以名稱去重，Map 保留設定順序。
  const fixed = new Map(template === 'admin' ? project?.checks.flatMap(({ foreground, hex }) => hex ? [[foreground, hex] as const] : []) : []);
  return `${hint}<div class="sample" data-template="${template}" data-theme="${palette.mode}"${derived ? ' data-admin-roles' : ''} style="${cssVariables(display.tokens)}${derivedCss}">
    <header><strong>${data.brand}</strong><span class="muted">${data.caption}</span></header>
    <div class="workspace">
      <nav aria-label="Sample navigation"><span class="selected">Overview</span><a href="#work-${index}">Activity</a></nav>
      <div class="card" id="work-${index}">
        <h3>${data.heading}</h3><p class="muted">${data.description}</p>
        ${data.order.map((section) => sections[section]).join('')}
        <div class="toolbar"><p class="badge info">ⓘ Sample data</p>${Array.from(fixed, ([name, hex]) =>
    `<span><span class="project-swatch" style="background-color:${simulateHex(hex, vision)}" aria-hidden="true"></span> ${escapeText(name)}</span>`).join('')}
          <div class="help"><button type="button" aria-describedby="tip-${index}">Help</button>
            <span id="tip-${index}" role="tooltip">These rows are the same in every preview.</span></div>
        </div>
      </div>
    </div>
    <dialog id="detail-${index}" aria-labelledby="title-${index}">
      <h1 id="title-${index}">${data.dialog}</h1><p>Preview of the dialog surface and text.</p>
      <form method="dialog"><button autofocus>Close</button></form>
    </dialog>
  </div>`;
}

// 加強文字另列一表，基本結果照抄原報告。對比取自未模擬的色值，切換檢視模式不會改變判定。
function enhancedTable(palette: Palette): string {
  const rows = palette.contrast.filter((check) => contrastUsage(check) === 'text').map((check) => ({ ...check, ...enhancedText(check.ratio) }));
  return '<details class="report enhanced-text"><summary>Enhanced text contrast: '
    + `${rows.filter(({ normal }) => normal).length} of ${rows.length} text pairs meet 7:1</summary>`
    + '<div class="table-scroll" tabindex="0" role="region" aria-label="Enhanced text contrast"><table><caption>Large text means at least 24px, or 18.66px bold. Basic results are unchanged.</caption>'
    + '<thead><tr><th scope="col">Pair</th><th scope="col">State</th><th scope="col">Ratio</th><th scope="col">Basic 4.5:1</th><th scope="col">Normal text</th><th scope="col">Large text</th></tr></thead><tbody>'
    + rows.map(({ foreground, background, state, ratio, pass, normal, large }) =>
      `<tr><th scope="row">${foreground} / ${background}</th><td>${state}</td><td>${formatRatio(ratio)}</td><td>${pass ? 'Pass' : 'Fail'}</td>`
      + `<td>${normal ? 'Meets' : 'Below'} 7:1</td><td>${large ? 'Meets' : 'Below'} 4.5:1</td></tr>`).join('')
    + '</tbody></table></div></details>';
}

// 以整個主題（配對含兩側）呼叫匯出器，審閱頁的可否匯出與 CLI export 一致；回傳順序與面板相同。
// 只在這個逐組邊界接住 ContractError，讓其他候選照常顯示。profile 只影響映射值，不改變頁面上的專案檢查。
// 一併回傳變數值供自訂範本使用；無法匯出時不給變數，範本只拿到角色變數。
function mappedVariables(theme: Palette | ThemePair, mapping: CssMapping, profile?: IntegrationProfile):
  { html: string; variables?: readonly { name: string; hex: string }[] }[] {
  try {
    // 專案資料在預覽中視為不可信，名稱與角色一律跳脫。清單很長，預設收合以免把範例推出視野。
    return exportMappedCss(theme, mapping, profile).reviews.map(({ variables, unmapped }) => ({ variables, html:
      `<details class="mapped-variables-details"><summary>Mapped variables (${variables.length}; ${unmapped.length} unmapped)</summary>`
      + '<div class="report table-scroll" tabindex="0" role="region" aria-label="Mapped variable results">'
      + '<table class="mapped-variables"><caption>Mapped variables</caption><thead><tr><th scope="col">Variable</th>'
      + '<th scope="col">HEX</th><th scope="col">Source</th></tr></thead><tbody>'
      + variables.map(({ name, role, hex }) =>
        `<tr><th scope="row">${escapeText(name)}</th><td>${hex}</td><td>${escapeText(role ?? 'fixed')}</td></tr>`).join('')
      + `</tbody></table></div><p class="meta">Unmapped: ${unmapped.join(', ') || 'none'}</p></details>` }));
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    const failure = { html: `<p class="meta">Cannot export: ${escapeText(error.message)}</p>` };
    return 'pairId' in theme ? [failure, failure] : [failure];
  }
}

// 檔案可離線開啟；Explorer 嵌入版沿用固定內容並隔離色彩與 DOM。
// 嵌入版空間有限，元件對照只留主色用途行，完整表格與其樣式僅進離線檔。
// numbers 讓呼叫端在只顯示部分候選時沿用原本的編號；未提供時依傳入順序編號。
// titles 供單色票面板改用呼叫端的標示（例如推薦時區分固定側與目標）；文字會跳脫，配對面板不受影響。
// 父頁讀不到沙箱 iframe 的版面，嵌入版比較多組時由本頁回報下方還沒捲到的組數。
// review 版面以頂層主題（單一色票或一組配對）為切換單位，並可釘選一組與目前組並排；全部面板仍寫入檔案，由 script 切換 hidden，停用 script 時退回全部顯示。
// 自訂範本以無 script 的沙箱 iframe 取代內建範例；同源只為讓審閱頁讀取內容高度。未提供範本時輸出與原本位元相同。
// 自訂範本固定以設計寬度渲染再等比縮小，窄欄與並排時仍看到專案的桌面版面；面板也因此不分欄。
export function renderPreview(themes: readonly (Palette | ThemePair)[], embedded = false, emptyMode?: Palette['mode'] | 'both',
  { template = 'dashboard', vision = 'original', enhanced = false, summaries, project, layout = 'grid', mapping, profile, numbers, titles, customTemplate, templateWidth = 1280 }: PreviewOptions = {}): string {
  const dual = emptyMode === 'both' || themes.some((theme) => 'pairId' in theme);
  const bareSample = embedded && !dual && themes.length === 1;
  const review = layout === 'review' && !embedded && themes.length > 0;
  const custom = review && customTemplate !== undefined;
  const palettes = themes.flatMap<{ palette: Palette; title: string; group?: number }>((theme, index) => 'pairId' in theme
    ? [{ palette: theme.dark, title: 'Dark', group: index }, { palette: theme.light, title: 'Light', group: index }]
    : [{ palette: theme, title: titles?.[index] ? escapeText(titles[index]) : `Palette ${numbers?.[index] ?? index + 1}`, group: undefined }]);
  const title = dual ? 'Theme Pair Preview' : (palettes[0]?.palette.mode ?? emptyMode) === 'light' ? 'Light Palette Preview' : 'Dark Palette Preview';
  // 配對的兩側各算一組；其他版型不推導。
  const { outcomes: admin, failedChecks, failedIds } = adminSummary(template === 'admin' ? palettes.map(({ palette }) => palette) : [], project);
  const mapped = mapping && !embedded ? themes.flatMap((theme) => mappedVariables(theme, mapping, profile)) : [];
  // 自訂範本不論版型一律提供後台角色，沿用 admin 版型的來源規則（專案設定優先，否則即時推導）。
  const templateRoles = custom ? adminSummary(palettes.map(({ palette }) => palette), project).outcomes : [];
  const panels = palettes.map(({ palette, title, group }, index) => {
    const summary = summaries?.find(({ id, mode }) => id === palette.id && mode === palette.mode);
    const outcome = findProjectOutcome(palette, project);
    const status = outcome?.status === 'not-applicable' ? 'Project checks not applicable'
      : !outcome ? 'Project checks unverified' : outcome.checks.every(({ pass }) => pass) ? 'Project checks passed' : 'Project checks failed';
    const projectRows = outcome?.checks.map((check) => `<li>${escapeText(check.foreground)}${check.background ? ` / ${escapeText(check.background)}` : ''}: `
      + `${check.pass ? 'Pass' : 'Fail'}${check.usage ? ` (${escapeText(check.usage)})` : ''}`
      + `${check.ratio === undefined ? '' : ` · ${formatRatio(check.ratio)} / ${check.required}:1`}`
      + `${check.reason ? ` · ${escapeText(check.reason)}` : ''}</li>`).join('');
    const checks = componentChecks(palette, outcome, admin[index]?.checks);
    // 同一元件有多個底色時，任一列未達標就不能標示通過。
    const mark = (component: ComponentCheck['component']) =>
      checks.every((check) => check.component !== component || check.pass) ? '✓' : '✗';
    const accentText = checks.filter(({ component }) => component === 'accentAsText');
    const lowest = formatRatio(Math.min(...accentText.map(({ ratio }) => ratio)));
    // 主色可作填色不代表可作文字，兩者分開陳述，並註明文字數字是否經專案檢查。
    const accentUsage = `<p class="meta accent-usage">Accent: fill ${mark('primaryButton')} · `
      // 以報告的 fill 列判斷：fitHue 退回主色時 accentText 與主色相同，仍屬只能填色。
      + (outcome?.checks.some(({ id, usage }) => id.startsWith('textUsage.accent.') && usage === 'fill')
        ? `fill only, text uses accentText (lowest ${lowest}:1 ${mark('accentAsText')})`
        : accentText[0].source === 'project'
          ? `text checked on ${accentText.map(({ background }) => escapeText(background)).join('/')}, lowest ${lowest}:1 ${mark('accentAsText')}`
          : `text ${lowest}:1 ${mark('accentAsText')} (reference, not checked)`)
      + ` · links use link ${mark('link')}</p>`;
    // 固定色 id 與匯入報告的色對名稱是自由文字，寫入前須跳脫；窄螢幕沿用可聚焦的捲動容器。
    const checkTable = embedded ? '' : '<div class="report table-scroll" tabindex="0" role="region" aria-label="Component check results">'
      + '<table class="component-checks"><caption>Component checks</caption><thead><tr><th scope="col">Component</th><th scope="col">Pair</th>'
      + '<th scope="col">Ratio</th><th scope="col">Required</th><th scope="col">Result</th></tr></thead><tbody>'
      + checks.map(({ component, foreground, background, ratio, required, source, pass }) =>
        `<tr><th scope="row">${component === 'fixedColor' ? `Fixed color · ${escapeText(foreground)}` : componentLabels[component]}</th>`
        + `<td>${escapeText(foreground)} / ${escapeText(background)}</td><td>${formatRatio(ratio)}</td><td>${required}:1</td>`
        + `<td>${source === 'reference' ? 'Reference · not checked' : pass ? 'Pass' : 'Fail'}</td></tr>`).join('')
      + '</tbody></table></div>';
    const summaryLine = summary ? `<p class="meta">${escapeText(summary.label)}${summary.nearest ? ` · Nearest distance ${summary.nearest.distance.toFixed(3)}` : ''}</p>` : '';
    const projectStatus = `${project ? `<p class="meta">${status}</p>${projectRows ? `<details><summary>Project validation</summary><ul>${projectRows}</ul></details>` : ''}` : ''}`;
    const details = summaryLine + accentUsage + checkTable + (mapped[index]?.html ?? '') + projectStatus;
    // review 版面把這兩行移到範例上方，資訊欄只留其餘內容。
    const reviewDetails = checkTable + (mapped[index]?.html ?? '') + projectStatus;
    // 範本自己的 :root 規則寫在變數之後，可覆寫非顏色變數；色值與內建範例一樣套用色覺模擬。
    // srcdoc 是屬性值，先跳脫 & 再跳脫 "；變數名稱已由映射 schema 限定字元。
    const frameDoc = custom && '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">'
      + `<style>:root{${cssVariables(simulateVision(palette.tokens, vision, palette.mode).tokens)}`
      + Object.entries(templateRoles[index].derivedTokens).map(([role, hex]) => ` --${role}: ${simulateHex(hex, vision)};`).join('')
      + (mapped[index]?.variables ?? []).map(({ name, hex }) => ` ${name}: ${simulateHex(hex, vision)};`).join('')
      + `}</style>${customTemplate}`;
    const heading = group !== undefined && (!embedded || themes.length > 1) ? `Theme pair ${numbers?.[group] ?? group + 1} · ${title}` : title;
    // 摘要放在範例上方，開啟後立即看得到；明細預設收合，不把範例推出視野。
    const view = (enhanced ? enhancedTable(palette) : '') + (frameDoc
      ? `<div class="template-frame"><iframe width="${templateWidth}" title="${heading} template preview" sandbox="allow-same-origin" srcdoc="${frameDoc.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe></div>`
      : sample(palette, index, template, vision, outcome, admin[index]?.derivedTokens));
    const content = details + view;
    if (bareSample) return content;
    const groupAttr = group === undefined ? '' : ` data-preview-group="${group}"`;
    const article = `<article data-preview-mode="${palette.mode}"${groupAttr}><h2${custom ? ` id="panel-title-${index}"` : ''}>${heading}</h2>`;
    if (embedded) return `${article}${content}</article>`;
    const rows = palette.contrast.map((check) =>
      `<tr><th scope="row">${check.foreground} / ${check.background}</th><td>${contrastUsage(check)}</td><td>${formatRatio(check.ratio)}</td><td>${check.required}</td><td>${check.required === 0 ? 'Decorative · not required' : check.pass ? 'Pass' : 'Fail'}</td></tr>`,
    ).join('');
    const origin = `<p class="meta">Seed: ${escapeText(palette.seed)} · Engine: ${escapeText(palette.engineVersion)}</p>`;
    const contrastReport = `<details class="report"><summary>Contrast report</summary><div class="table-scroll" tabindex="0" role="region" aria-label="Contrast report">
        <table><caption>Color pairs</caption><thead><tr><th scope="col">Pair</th><th scope="col">Usage</th><th scope="col">Ratio</th><th scope="col">Required</th><th scope="col">Result</th></tr></thead><tbody>${rows}</tbody></table>
      </div></details>`;
    // 審閱時範例排最前，切換後不必捲過數字就能看到畫面。
    // 不認得專案變數的範本也要看得到固定色，名稱行下另列色票；固定色 id 是自由文字，須跳脫。
    const fixed = new Map(custom ? outcome?.checks.flatMap(({ foreground, hex }) => hex ? [[foreground, hex] as const] : []) : []);
    const fixedLine = fixed.size ? `<p class="meta fixed-colors">${Array.from(fixed, ([name, hex]) =>
      `<span><span class="project-swatch" style="background-color:${simulateHex(hex, vision)}" aria-hidden="true"></span> ${escapeText(name)}</span>`).join(' ')}</p>` : '';
    // 原尺寸檢視刻意留在同頁：新分頁是頂層頁面，沒有沙箱與連結攔截。放在單位內，既有的開啟中對話框防護與隱藏時關閉同樣適用。
    // iframe 開啟時才由 script 建立，避免每組的 srcdoc 在檔案中重複一份。
    const openFull = custom ? `<button type="button" class="open-full" aria-describedby="panel-title-${index}" hidden>Open at full size</button>` : '';
    const fullSize = custom ? `<dialog class="full-size" aria-labelledby="full-size-${index}"><header><h3 id="full-size-${index}">${heading} full size</h3>`
      + '<form method="dialog"><button>Close</button></form></header><div class="full-size-scroll" tabindex="0" role="region" aria-label="Full size template"></div></dialog>' : '';
    if (review) return `${article}<div class="review-heading">${summaryLine}${accentUsage}${fixedLine}${openFull}</div><div class="review-panel"><div>${view}</div><div>${origin}${reviewDetails}${contrastReport}</div></div>${fullSize}</article>`;
    return `${article}
      ${origin}
      ${content}
      ${contrastReport}</article>`;
  });
  // 專案設定與即時推導的畫面外觀相同，須在頁首明說角色來源與推導檢查結果。
  const profiled = admin.filter(({ source }) => source === 'profile').length;
  const roleStatus = admin.length === 0 ? '' : `<p class="role-status">Admin layout · ${adminRoles.length} admin roles ${
    profiled === 0 ? 'derived on demand' : profiled === admin.length ? 'applied (project profile)'
      : `applied (project profile for ${profiled} of ${admin.length} palettes, derived for the rest)`
  }${failedChecks ? ` · ${failedChecks} checks failed: ${escapeText(failedIds)}` : ''}</p>`;
  let panelIndex = 0;
  const groupedPanels = themes.map((theme) => {
    if (!('pairId' in theme)) return panels[panelIndex++];
    const members = panels.slice(panelIndex, panelIndex + 2).join('');
    panelIndex += 2;
    return `<div class="pair-views">${members}</div>`;
  }).join('');
  const selector = dual ? '<label class="preview-layout">Preview mode <select id="preview-mode"><option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option><option value="both" selected>Side by side</option></select></label>' : '';
  const compare = `<div class="${dual ? 'compare dual' : 'compare'}">${groupedPanels || '<p>No qualifying palettes.</p>'}</div>`;
  // 色條與標籤取配對的深色側；色條跟範例一樣套用色覺模擬。
  const candidates = review ? themes.map((theme, index) => {
    const palette = 'pairId' in theme ? theme.dark : theme;
    const kind = 'pairId' in theme ? 'Theme pair' : 'Palette';
    const label = summaries?.find(({ id, mode }) => id === palette.id && mode === palette.mode)?.label ?? `${kind} ${index + 1}`;
    const swatches = (['background', 'surface', 'accent', 'link', 'warning'] as const)
      .map((role) => `<span style="background-color:${simulateHex(palette.tokens[role].hex, vision)}"></span>`).join('');
    return { position: `${kind} ${index + 1} of ${themes.length}`, label: `${kind} ${numbers?.[index] ?? index + 1}`, content: `<span class="swatches" aria-hidden="true">${swatches}</span>${escapeText(label)}` };
  }) : [];
  const views = !review ? `${selector}${compare}` : `${selector}<div class="review"><nav class="candidate-list" aria-label="Candidates">${
    candidates.map(({ position, label, content }, index) => `<button type="button" data-label="${label}" aria-pressed="${index === 0}" data-position="${position}">${content}</button>`).join('')
  }</nav><div class="review-main"><div class="stepper"><button type="button" data-step="-1">Previous</button><output class="position">${candidates[0].position}</output><button type="button" data-step="1">Next</button><button type="button" class="pin">Pin for comparison</button><button type="button" class="unpin-other" hidden></button></div>${compare}</div></div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${previewStyles}${embedded ? embeddedStyles : '  .component-checks { font-variant-numeric: tabular-nums; }\n'}${review ? (custom ? reviewStyles.replace(reviewSplitStyles, '') : reviewStyles) : ''}${custom ? templateStyles : ''}</style></head>
<body><main class="${embedded ? (dual ? 'embedded dual' : 'embedded') : 'page'}">
${embedded ? (bareSample ? groupedPanels : views) : `<h1>${title}</h1><p>Same layout and content in every palette.</p>${roleStatus}${views}`}
</main><script>
  for (const button of document.querySelectorAll('[data-open]')) {
    button.addEventListener('click', () => document.getElementById(button.dataset.open).showModal());
  }
  // 同一比較只使用一個文件，所以單主題及雙主題都能共用範例欄位狀態。
  const fields = [...document.querySelectorAll('.sample input')];
  const mode = document.getElementById('preview-mode');
  // 嵌入頁在重繪前回報暫存狀態，離線分享檔維持可重現的預設範例。
  const remember = () => {
    if (window.parent !== window) window.parent.postMessage({
      type: 'palette-preview-state', filter: fields[0]?.value ?? '', mode: mode?.value ?? 'both',
    }, '*');
  };
  for (const field of fields) {
    field.addEventListener('input', () => {
      for (const other of fields) {
        if (other !== field) other.value = field.value;
      }
      remember();
    });
  }
  let update = () => {};
  if (mode) {
    const system = matchMedia('(prefers-color-scheme: dark)');
    const panels = [...document.querySelectorAll('[data-preview-mode]')];
    update = () => {
      const current = mode.value === 'system' ? (system.matches ? 'dark' : 'light') : mode.value;
      for (const panel of panels) {
        panel.hidden = panel.dataset.previewGroup !== undefined && current !== 'both' && panel.dataset.previewMode !== current;
        if (panel.hidden) panel.querySelector('dialog[open]')?.close();
      }
    };
    mode.addEventListener('change', () => { update(); remember(); });
    system.addEventListener('change', update);
    update();
  }
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window.parent || data?.type !== 'palette-restore-preview'
      || typeof data.filter !== 'string' || !['both', 'system', 'dark', 'light'].includes(data.mode)) return;
    for (const field of fields) field.value = data.filter;
    if (mode) { mode.value = data.mode; update(); }
  });${embedded && themes.length > 1 ? `
  const units = document.querySelectorAll('.compare > *');
  const reached = new Set();
  let reported;
  // 露出過就算到達。上緣大幅外擴，跳捲越過的標題也會觸發；rootMargin 在跨來源 iframe 只有指定 root 時才生效。
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) reached.add(entry.target.closest('.compare > *'));
    }
    const hidden = units.length - reached.size;
    if (hidden === reported) return;
    reported = hidden;
    window.parent.postMessage({ type: 'palette-preview-visibility', hidden }, '*');
  }, { root: document, rootMargin: '1000000px 0px 0px' });
  // 配對只看單側時第一個標題會被隱藏，因此觀察組內所有標題，任一露出即可。
  for (const heading of document.querySelectorAll('.compare h2')) observer.observe(heading);` : ''}${review ? `
  const list = document.querySelector('.candidate-list');
  const items = [...list.children];
  const compare = document.querySelector('.review .compare');
  const units = [...compare.children];
  const position = document.querySelector('.position');
  const pin = document.querySelector('.pin');
  const unpinOther = document.querySelector('.unpin-other');
  const wide = matchMedia('(min-width: 64rem)');
  // 只有一個標記節點，跟著唯一的釘選項目移動，讓輔助名稱也帶有狀態。
  const note = document.createElement('span');
  note.className = 'visually-hidden';
  note.textContent = ' (pinned)';
  let current = 0;
  let pinned;
  // 首尾相接，按鈕不需停用而丟失焦點；只捲動清單本身，避免整頁位置跳動。
  const show = (index) => {
    current = (index + units.length) % units.length;
    units.forEach((unit, i) => {
      unit.hidden = i !== current && i !== pinned;
      items[i].setAttribute('aria-pressed', String(i === current));
      if (unit.hidden) unit.querySelector('dialog[open]')?.close();
    });
    const paired = pinned !== undefined && pinned !== current;
    compare.classList.toggle('two-up', paired);
    // 以原始順序為基準放置釘選組：並排時在目前組之前，上下排列時在其之後。
    // 順序與現況相同就不搬節點，避免搬動造成輸入框失焦或對話框離開頂層。
    const order = units.filter((_, i) => !paired || i !== pinned);
    if (paired) order.splice(order.indexOf(units[current]) + (wide.matches ? 0 : 1), 0, units[pinned]);
    if (order.some((unit, i) => compare.children[i] !== unit)) compare.append(...order);
    pin.textContent = pinned === undefined ? 'Pin for comparison' : pinned === current ? 'Unpin' : 'Pin this instead';
    unpinOther.hidden = !paired;
    if (paired) unpinOther.textContent = 'Unpin ' + items[pinned].dataset.label;
    position.textContent = items[current].dataset.position;
    const box = list.getBoundingClientRect();
    const item = items[current].getBoundingClientRect();
    list.scrollBy(Math.min(0, item.left - box.left) + Math.max(0, item.right - box.right),
      Math.min(0, item.top - box.top) + Math.max(0, item.bottom - box.bottom));
  };
  items.forEach((item, i) => item.addEventListener('click', () => show(i)));
  for (const button of document.querySelectorAll('[data-step]')) {
    button.addEventListener('click', () => show(current + Number(button.dataset.step)));
  }
  // 最多釘選一組：未釘選時釘目前組，目前即釘選組時取消，否則改釘目前組；標記節點跟著移動。
  pin.addEventListener('click', () => {
    if (pinned !== undefined) items[pinned].removeAttribute('data-pinned');
    pinned = pinned === current ? undefined : current;
    if (pinned === undefined) note.remove();
    else {
      items[pinned].setAttribute('data-pinned', '');
      items[pinned].append(note);
    }
    show(current);
  });
  // 取消另一組的釘選，目前組不變。
  unpinOther.addEventListener('click', () => {
    items[pinned].removeAttribute('data-pinned');
    note.remove();
    pinned = undefined;
    show(current);
    // 取消後此按鈕被隱藏，焦點移回釘選按鈕，鍵盤使用者不會掉到頁面開頭。
    pin.focus();
  });
  // 搬動含開啟中 modal 對話框的單位會使其離開頂層，故對話框開著時略過重排，待下次 show() 再排。
  wide.addEventListener('change', () => {
    if (!compare.querySelector('dialog[open]')) show(current);
  });
  list.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    show(items.indexOf(event.target) + step);
    items[current].focus({ preventScroll: true });
  });
  show(0);` : ''}${custom ? `
  // iframe 維持設計寬度、高度設成該寬度下的內容高度，框內不需捲動；先歸零再量，內容變矮時才會跟著縮。
  const stretch = (frame, root) => {
    frame.style.blockSize = '0';
    frame.style.blockSize = root.scrollHeight + 'px';
  };
  // 外框寬度即可用寬度，依比例縮小 iframe（不放大），外框高度跟著縮放後的高度，版面不留空白；有縮小才提供原尺寸檢視。
  // 隱藏的組寬度為 0，不量；顯示時寬度改變，由觀察器補量。offsetWidth 不受 transform 影響，即設計寬度。
  const fit = (box) => {
    const frame = box.firstElementChild;
    const root = frame.contentDocument?.documentElement;
    if (!root || box.clientWidth === 0) return;
    const scale = Math.min(1, box.clientWidth / frame.offsetWidth);
    stretch(frame, root);
    frame.style.transform = scale < 1 ? 'scale(' + scale + ')' : '';
    box.style.blockSize = root.scrollHeight * scale + 'px';
    box.closest('article').querySelector('.open-full').hidden = scale === 1;
  };
  // 觀察外框，視窗縮放、切換組別、釘選並排與 Preview mode 切換都會改變其寬度；高度是 fit 自己設的，不據此重量以免循環。
  const widths = new WeakMap();
  const resized = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      if (widths.get(target) === contentRect.width) continue;
      widths.set(target, contentRect.width);
      fit(target);
    }
  });
  // 縮放版與原尺寸版共用：每個範本 iframe 載入後都要攔截連結，再依各自版面調整高度。
  // CSP 只擋資源載入，不管導覽；範本內的連結（含以字元參照寫成的網址）點擊後會讓 iframe 前往外站。
  // srcdoc 的基底網址是外層頁面，連到 #錨點 也會讓 iframe 導覽到外層網址而換掉範本內容，
  // 所以一律擋下預設行為；# 錨點改由這裡捲動到對應元素，維持可用。
  const prepare = (frame, size) => frame.addEventListener('load', () => {
    const doc = frame.contentDocument;
    doc?.addEventListener('click', (event) => {
      // 導覽入口不只 <a href>：影像地圖的 <area> 與 SVG 的 xlink:href（屬性選擇器要用 *| 才比對得到命名空間）也算。
      const link = event.target.closest('a[href], a[*|href], area[href]');
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute('href') ?? link.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (!href.startsWith('#')) return;
      // 片段文字來自不可信範本，含殘缺的 % 時 decodeURIComponent 會丟例外，這時改用原文；找不到 id 再找 name 錨點。
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch {}
      (doc.getElementById(id) ?? doc.querySelector('[name="' + CSS.escape(id) + '"]'))?.scrollIntoView();
    });
    size(doc);
  });
  for (const box of document.querySelectorAll('.template-frame')) {
    const frame = box.firstElementChild;
    prepare(frame, () => fit(box));
    resized.observe(box);
    const article = box.closest('article');
    const dialog = article.querySelector('.full-size');
    // 每次開啟都複製縮放版的 iframe，srcdoc、沙箱與設計寬度必然一致；只清掉縮放用的行內樣式。
    // 關閉後焦點由原生 dialog 還給觸發按鈕；按鈕已看不到（放大到不需縮放、或該組被隱藏）時改移到常駐的釘選按鈕。
    const opener = article.querySelector('.open-full');
    // 關閉時清掉複製的 iframe，釋放它載入的文件；下次開啟會重新複製。
    dialog.addEventListener('close', () => {
      dialog.querySelector('.full-size-scroll').replaceChildren();
      if (!opener.checkVisibility()) pin.focus();
    });
    opener.addEventListener('click', () => {
      const full = frame.cloneNode();
      full.removeAttribute('style');
      prepare(full, (doc) => {
        stretch(full, doc.documentElement);
        // 框內的按鍵不會傳到外層，焦點在範本內時由這裡讓 Escape 關閉對話框。
        doc.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !event.isComposing) dialog.close(); });
      });
      dialog.querySelector('.full-size-scroll').replaceChildren(full);
      dialog.showModal();
    });
  }` : ''}
</script></body></html>`;
}
