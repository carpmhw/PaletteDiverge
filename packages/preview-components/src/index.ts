import { cssVariables } from '@palettediverge/palette-export';
import { lightPreviewCanvas, previewCanvas } from '@palettediverge/palette-schema';
import type { Palette, ThemePair } from '@palettediverge/palette-schema';

const previewStyles = `
  :root { color-scheme: dark; font: 15px/1.45 system-ui, sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #18181b; color: #f3f3f5; }
  body:has(.embedded) { background: ${previewCanvas}; }
  .page { padding: clamp(.75rem, 3vw, 2.5rem); }
  .compare { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr)); gap: 1.25rem; }
  .compare.dual { grid-template-columns: minmax(0, 1fr); }
  .pair-views { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr)); gap: 1.25rem; }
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
`;

// 種子、版本等自由文字只進入 HTML 文字節點，避免被解析為標記。
function escapeText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// 每組候選共用同一固定內容；動態部份僅為經 schema 驗證的 token 及安全識別碼。
function sample(palette: Palette, index: number): string {
  return `<div class="sample" data-theme="${palette.mode}" style="${cssVariables(palette.tokens)}">
    <header><strong>Fieldwork</strong><span class="muted">Workspace / Atlas</span></header>
    <div class="workspace">
      <nav aria-label="Sample navigation"><span class="selected">Overview</span><a href="#work-${index}">Activity</a></nav>
      <div class="card" id="work-${index}">
        <h3>Sprint overview</h3><p class="muted">15 changes across four workstreams.</p>
        <figure class="raised"><figcaption>Changes by workstream</figcaption>
          <div class="bars" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
          <ul class="chart-key"><li>Build 5</li><li>Design 4</li><li>Review 2</li><li>Ship 4</li></ul>
        </figure>
        <div class="toolbar"><label>Filter tasks <input type="text" size="11"></label>
          <button type="button" class="primary" data-open="detail-${index}">Review</button>
          <button type="button" disabled>Archive</button>
        </div>
        <div class="table-scroll" tabindex="0" role="region" aria-label="Example task table">
          <table><caption>Recent work</caption><thead><tr><th scope="col">Task</th><th scope="col">Status</th></tr></thead>
            <tbody><tr><th scope="row">Interface</th><td><span class="badge success">✓ Ready</span></td></tr>
            <tr><th scope="row">API review</th><td><span class="badge warning">! Pending</span></td></tr>
            <tr><th scope="row">Release</th><td><span class="badge danger">× Blocked</span></td></tr></tbody>
          </table>
        </div>
        <div class="toolbar"><p class="badge info">ⓘ Sample data</p>
          <div class="help"><button type="button" aria-describedby="tip-${index}">Help</button>
            <span id="tip-${index}" role="tooltip">These rows are the same in every preview.</span></div>
        </div>
      </div>
    </div>
    <dialog id="detail-${index}" aria-labelledby="title-${index}">
      <h1 id="title-${index}">Review sprint</h1><p>Preview of the dialog surface and text.</p>
      <form method="dialog"><button autofocus>Close</button></form>
    </dialog>
  </div>`;
}

// 檔案可離線開啟；Explorer 嵌入版沿用固定內容並隔離色彩與 DOM。
export function renderPreview(themes: readonly (Palette | ThemePair)[], embedded = false, emptyMode?: Palette['mode'] | 'both'): string {
  const dual = emptyMode === 'both' || themes.some((theme) => 'pairId' in theme);
  const palettes = themes.flatMap<{ palette: Palette; title: string; group?: number }>((theme, index) => 'pairId' in theme
    ? [{ palette: theme.dark, title: 'Dark', group: index }, { palette: theme.light, title: 'Light', group: index }]
    : [{ palette: theme, title: `Palette ${index + 1}`, group: undefined }]);
  const title = dual ? 'Theme Pair Preview' : (palettes[0]?.palette.mode ?? emptyMode) === 'light' ? 'Light Palette Preview' : 'Dark Palette Preview';
  const panels = palettes.map(({ palette, title, group }, index) => {
    if (embedded && !dual) return sample(palette, index);
    const groupAttr = group === undefined ? '' : ` data-preview-group="${group}"`;
    const heading = !embedded && group !== undefined ? `Theme pair ${group + 1} · ${title}` : title;
    const article = `<article data-preview-mode="${palette.mode}"${groupAttr}><h2>${heading}</h2>`;
    if (embedded) return `${article}${sample(palette, index)}</article>`;
    const rows = palette.contrast.map(({ foreground, background, ratio, required, pass }) =>
      `<tr><th scope="row">${foreground} / ${background}</th><td>${ratio.toFixed(2)}</td><td>${required}</td><td>${required === 0 ? 'Decorative' : pass ? 'Pass' : 'Fail'}</td></tr>`,
    ).join('');
    return `${article}
      <p class="meta">Seed: ${escapeText(palette.seed)} · Engine: ${escapeText(palette.engineVersion)}</p>
      ${sample(palette, index)}
      <details class="report"><summary>Contrast report</summary><div class="table-scroll" tabindex="0" role="region" aria-label="Contrast report">
        <table><caption>Color pairs</caption><thead><tr><th scope="col">Pair</th><th scope="col">Ratio</th><th scope="col">Required</th><th scope="col">Result</th></tr></thead><tbody>${rows}</tbody></table>
      </div></details></article>`;
  });
  let panelIndex = 0;
  const groupedPanels = themes.map((theme) => {
    if (!('pairId' in theme)) return panels[panelIndex++];
    const members = panels.slice(panelIndex, panelIndex + 2).join('');
    panelIndex += 2;
    return `<div class="pair-views">${members}</div>`;
  }).join('');
  const selector = dual ? '<label class="preview-layout">Preview mode <select id="preview-mode"><option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option><option value="both" selected>Side by side</option></select></label>' : '';
  const views = `${selector}<div class="${dual ? 'compare dual' : 'compare'}">${groupedPanels || '<p>No qualifying palettes.</p>'}</div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${previewStyles}</style></head>
<body><main class="${embedded ? (dual ? 'embedded dual' : 'embedded') : 'page'}">
${embedded ? (dual ? views : groupedPanels) : `<h1>${title}</h1><p>Same layout and content in every palette.</p>${views}`}
</main><script>
  for (const button of document.querySelectorAll('[data-open]')) {
    button.addEventListener('click', () => document.getElementById(button.dataset.open).showModal());
  }
  const mode = document.getElementById('preview-mode');
  if (mode) {
    const system = matchMedia('(prefers-color-scheme: dark)');
    const panels = [...document.querySelectorAll('[data-preview-mode]')];
    // 共用示範欄位的值；即使只顯示其中一個模式，切換後仍保留同樣的內容。
    const fields = new Map();
    for (const panel of panels) {
      const group = panel.dataset.previewGroup;
      if (group === undefined) continue;
      const field = panel.querySelector('input');
      if (!fields.has(group)) fields.set(group, []);
      fields.get(group).push(field);
      field.addEventListener('input', () => {
        for (const other of fields.get(group)) {
          if (other !== field) other.value = field.value;
        }
      });
    }
    const update = () => {
      const current = mode.value === 'system' ? (system.matches ? 'dark' : 'light') : mode.value;
      for (const panel of panels) {
        panel.hidden = current !== 'both' && panel.dataset.previewMode !== current;
        if (panel.hidden) panel.querySelector('dialog[open]')?.close();
      }
    };
    mode.addEventListener('change', update);
    system.addEventListener('change', update);
    update();
  }
</script></body></html>`;
}
