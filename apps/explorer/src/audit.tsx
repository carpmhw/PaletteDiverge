import { useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { canonicalJson, formatRatio, inventoryProjectCss } from '@palettediverge/color-engine';
import type { ProjectCssInventory } from '@palettediverge/color-engine';
import { modeSchema, projectSurfaces, tokenRoles } from '@palettediverge/palette-schema';
import type { Mode, ProjectSurface, TokenRole } from '@palettediverge/palette-schema';
import type { AuditReport, AuditReview, AuditSide } from '@palettediverge/palette-schema/project-audit';
import { ProjectCssError, projectCssLimit } from '@palettediverge/palette-schema/project-css';
import type { ProjectCssEntry, ProjectCssSkip, ProjectCssSkipReason } from '@palettediverge/palette-schema/project-css';
import type { AuditWorkerRequest, AuditWorkerResult } from './audit.worker.ts';
import { useExplorerLocale } from './locale.ts';
import { FileReadScope } from './file-read.ts';
import { canFocusTool } from './tools.tsx';

type Choice = AuditReview['entries'][number]['mode'];
type Row = Omit<ProjectCssEntry, 'mode' | 'role'> & { key: string; mode?: Choice; role?: TokenRole; over?: ProjectSurface };
type Draft = { id: number; fileName: string; css: Uint8Array; inventory: ProjectCssInventory; rows: Row[]; canvas: Record<Mode, string>; origin: string; license: string };
type Reference = Pick<ProjectCssEntry, 'line' | 'name'>;

const fileInput = 'audit-css-input';
const modes = modeSchema.options;
const pageSize = 100;
const listLimit = 100;
export const skipLabels: Record<ProjectCssSkipReason, string> = {
  selector: 'Selector not supported',
  'at-rule': 'Inside an at-rule such as @media or @layer',
  property: 'HEX in an ordinary property, not a variable',
  format: 'Not a single 6 or 8 digit HEX value',
  function: 'Color function, calculation or var() with a fallback',
  external: 'External resource, not loaded',
  value: 'Not a supported color value',
  syntax: 'Invalid or unclosed syntax. An invalid selector drops its whole rule',
  undefined: 'Refers to a variable that is not defined',
  'cross-scope': 'Refers to a variable defined only in another scope',
  ambiguous: 'Refers to a name with several different values',
  cycle: 'Circular reference',
  unresolved: 'Refers to a value that is not supported',
};

// 只在使用者按下時才交給瀏覽器下載，沒有寫入其他位置的路徑。
export function downloadFile(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 格式與 CLI 標準輸出一致，兩邊的報告可直接比對。
export function downloadJson(name: string, value: unknown) {
  downloadFile(name, 'application/json', `${canonicalJson(value)}\n`);
}

// 大型專案可能有上千項，畫面只列前一批並說明其餘在下載的報告中，避免渲染卡住。
export function Findings<Item>({ title, items, children }: { title: string; items: readonly Item[]; children: (item: Item, index: number) => ReactNode }) {
  const { text } = useExplorerLocale();
  if (items.length === 0) return null;
  return <details className="disclosure">
    <summary>{title} ({items.length})</summary>
    <ul className="design-skipped">
      {items.slice(0, listLimit).map((item, index) => <li key={index}>{children(item, index)}</li>)}
      {items.length > listLimit && <li>{text('{count} more in the downloaded report').replace('{count}', String(items.length - listLimit))}</li>}
    </ul>
  </details>;
}

// 單一模式的證據。原色、缺漏與建議分列；未驗證的色對不混進通過或失敗的表格。
function SideResults({ mode, side }: { mode: Mode; side: AuditSide }) {
  const { locale, text } = useExplorerLocale();
  const colon = locale === 'zh-TW' ? '：' : ': ';
  const place = ({ line, name }: Reference) => <>{text('line {line}').replace('{line}', String(line))} <code translate="no">{name}</code></>;
  const title = `audit-side-${mode}`;
  return <section className="design-check" aria-labelledby={title}>
    <h3 id={title}>{text(mode === 'dark' ? 'Dark' : 'Light')}</h3>
    {side.checks.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-labelledby={`${title}-pairs`}><table>
      <caption id={`${title}-pairs`}>{text('Checked pairs')}</caption>
      <thead><tr>{['Pair', 'State', 'Used as', 'Colors', 'Background layers', 'Ratio', 'Needs', 'Result', 'Enhanced text'].map((label) => <th key={label} scope="col">{text(label)}</th>)}</tr></thead>
      <tbody>{side.checks.map((check) => <tr key={`${check.foreground}/${check.background}/${check.state}`}>
        <th scope="row"><code translate="no">{check.foreground} / {check.background}</code></th>
        <td>{text(check.state)}</td><td>{text(check.usage)}</td>
        <td><code translate="no">{check.foregroundHex} / {check.backgroundHex}</code></td>
        <td><code translate="no">{check.layers.join(' → ')}</code></td>
        <td>{formatRatio(check.ratio)}</td><td>{check.required}:1</td><td className={check.pass ? 'pass' : 'error'}>{text(check.pass ? 'Pass' : 'Fail')}</td>
        <td>{!check.enhanced ? '—' : text(check.enhanced.normal ? 'Meets 7:1' : check.enhanced.large ? 'Large text only (4.5:1)' : 'Below 4.5:1')}</td>
      </tr>)}</tbody>
    </table></div>}
    <Findings title={text('Unverified pairs')} items={side.unverified}>{({ foreground, background, state, missing }) => <>
      <code translate="no">{foreground} / {background}</code> ({text(state)}){colon}{text('missing')} <code translate="no">{missing.join(', ')}</code></>}</Findings>
    <Findings title={text('Suggestions')} items={side.suggestions}>{({ foreground, background, state }) => <>
      <code translate="no">{foreground} / {background}</code> ({text(state)}){colon}{text('Increase the lightness difference between these two colors.')}</>}</Findings>
    <Findings title={text('Repeated values')} items={side.duplicates}>{({ hex, shared, members }) => <>
      <span className="style-chip" aria-hidden="true" style={{ backgroundColor: hex }} /> <code translate="no">{hex}</code>{colon}
      {members.slice(0, 8).map((member, index) => <span key={index}>{index > 0 && ' · '}{place(member)}</span>)}{members.length > 8 && ` · +${members.length - 8}`}
      {shared && <span className="field-help"> · {text('These names share one definition through var().')}</span>}</>}</Findings>
    <Findings title={text('Similar colors')} items={side.similar}>{({ left, right, over, distance }) => <>
      {place(left)} <code translate="no">{left.hex}</code> · {place(right)} <code translate="no">{right.hex}</code>{colon}ΔOK {distance.toFixed(4)}
      {over && <> · {text('shown over')} <code translate="no">{over}</code></>}</>}</Findings>
    {side.similarOmitted > 0 && <p className="field-help">{text('Only the closest similar colors are kept. Omitted: {count}').replace('{count}', String(side.similarOmitted))}</p>}
    <Findings title={text('Similarity not compared')} items={side.withoutBackdrop}>{(color) => <>{place(color)}{colon}{text('the layer beneath this translucent color is unknown')}</>}</Findings>
    <Findings title={text('Variables without a role')} items={side.unmapped}>{place}</Findings>
  </section>;
}

// 執行後的報告。結論只描述已檢查的色對，並固定說明涵蓋範圍，不給整站合格的說法。
function AuditResults({ report, review }: { report: AuditReport; review: unknown }) {
  const { locale, text } = useExplorerLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  const { summary } = report;
  useEffect(() => heading.current?.focus(), [report]);
  return <section className="audit-results" aria-labelledby="audit-results-title">
    <h2 id="audit-results-title" ref={heading} tabIndex={-1}>{text('Audit results')}</h2>
    <p className={summary.failed ? 'error' : undefined}>{(summary.checked ? text('{failed} of {checked} checked pairs fail. {unverified} pairs are unverified.')
      : text('No color pair could be checked. {unverified} pairs are unverified.'))
      .replace('{failed}', String(summary.failed)).replace('{checked}', String(summary.checked)).replace('{unverified}', String(summary.unverified))}</p>
    <p className="field-help">{text(summary.complete ? 'Every reviewed variable was covered.' : 'Some variables, pairs or sources were not covered.')} {text('This covers only the mapped variables and listed states. It is not a result for the whole site.')}</p>
    <div className="actions">
      <button type="button" onClick={() => downloadJson('color-audit.json', report)}>{text('Download report')}</button>
      <button type="button" onClick={() => downloadJson('color-audit-review.json', review)}>{text('Download review')}</button>
    </div>
    {modes.map((mode) => report.sides[mode] && <SideResults key={mode} mode={mode} side={report.sides[mode]} />)}
    <Findings title={text('Missing in the other theme')} items={report.missingCounterparts}>{({ line, name, role, missing }) => <>
      {text('line {line}').replace('{line}', String(line))} <code translate="no">{name}{role && ` (${role})`}</code>{locale === 'zh-TW' ? '：' : ': '}
      {text(missing === 'dark' ? 'no dark counterpart' : 'no light counterpart')}</>}</Findings>
  </section>;
}

// 健檢只使用自己的草稿，不改動生成設定、候選或歷史。關閉對話框保留草稿，讀檔失敗也不影響既有草稿；
// CSS 內容只留在這個分頁的記憶體，捨棄或重新整理後即消失。
export function ProjectAudit() {
  const signal = useContext(FileReadScope);
  const readOrigin = useRef<Element | null>(null);
  const { locale, text } = useExplorerLocale();
  const colon = locale === 'zh-TW' ? '：' : ': ';
  const dialog = useRef<HTMLDialogElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const worker = useRef<Worker | null>(null);
  const epoch = useRef(0);
  const focusRow = useRef('');
  const [draft, setDraft] = useState<Draft>();
  const [page, setPage] = useState(0);
  const [error, setError] = useState<ProjectCssError | true>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState<string>();
  const [report, setReport] = useState<AuditReport>();
  // 已完成的健檢可獨立於生成設定繼續編輯，只有未完成的讀取失效。
  useEffect(() => setError(undefined), [signal]);

  useEffect(() => {
    // 新草稿渲染完成後才開啟，原生對話框才能把焦點放進已存在的內容；關閉時由瀏覽器交還焦點。
    if (draft && !signal.aborted && canFocusTool('audit', readOrigin.current)) dialog.current?.showModal();
  }, [draft?.id]);

  useEffect(() => () => worker.current?.terminate(), []);

  useEffect(() => {
    // 跳到其他分頁的列後，等該列出現才能聚焦。
    if (!focusRow.current) return;
    document.getElementById(focusRow.current)?.focus();
    focusRow.current = '';
  }, [page]);

  // 終止計算；晚到的回覆因 ref 已清空而忽略。
  function stop() {
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
  }

  // 讀檔與不受信任內容的解析都在這個選檔邊界處理；晚完成的舊讀取不得覆蓋較新的選擇。
  async function read(file: File) {
    readOrigin.current = document.activeElement;
    epoch.current += 1;
    const current = epoch.current;
    setError(undefined);
    let css: Uint8Array;
    let inventory: ProjectCssInventory;
    try {
      // 多讀一個位元組即可判定超限，不必載入整個大檔。
      css = new Uint8Array(await file.slice(0, projectCssLimit + 1).arrayBuffer());
      if (signal.aborted || current !== epoch.current) return;
      inventory = inventoryProjectCss(css);
    } catch (failure) {
      if (!signal.aborted && current === epoch.current) setError(failure instanceof ProjectCssError ? failure : true);
      return;
    }
    clearResult();
    setMessage('');
    setPage(0);
    setDraft({
      id: current, fileName: file.name.slice(0, 120), css, inventory, canvas: { dark: '', light: '' }, origin: '', license: '',
      rows: inventory.entries.map((entry) => ({ ...entry, key: `${entry.line}:${entry.column}:${entry.scope}` })),
    });
  }

  // 任何修改都讓進行中的計算與舊結果失效，畫面上的報告永遠對應目前的審閱內容。
  function clearResult() {
    stop();
    setReport(undefined);
    setFailure(undefined);
  }
  const change = (update: (draft: Draft) => Partial<Draft>) => {
    clearResult();
    setMessage('');
    setDraft((value) => value && { ...value, ...update(value) });
  };
  const updateRow = (key: string, values: Partial<Row>) => change(({ rows }) => ({ rows: rows.map((row) => (row.key === key ? { ...row, ...values } : row)) }));

  const rows = draft?.rows ?? [];
  const unknown = rows.filter(({ mode }) => !mode).length;
  // 找出第一個待處理的列：模式未確認，或同模式同角色有不同色值。規則與引擎一致，這裡先提示才不必執行後才知道。
  let issue: { index: number; other?: Row } | undefined;
  const taken = new Map<string, Row>();
  for (const [index, row] of rows.entries()) {
    if (!row.mode) issue = { index };
    if (row.role && row.mode && row.mode !== 'ignore') {
      for (const mode of row.mode === 'both' ? modes : [row.mode]) {
        const other = taken.get(`${mode}/${row.role}`);
        if (other && (other.hex !== row.hex || other.over !== row.over)) issue ??= { index, other };
        taken.set(`${mode}/${row.role}`, other ?? row);
      }
    }
    if (issue) break;
  }
  const canvasInvalid = draft && modes.some((mode) => draft.canvas[mode] && !/^#[\da-f]{6}$/i.test(draft.canvas[mode]));
  const at = issue && rows[issue.index];
  const blocked = at ? `${text('Line {line}').replace('{line}', String(at.line))} ${at.name}${colon}${issue!.other
    ? text('conflicts with line {line} {name}.').replace('{line}', () => String(issue!.other!.line)).replace('{name}', () => issue!.other!.name) : text('choose a mode.')}`
    : canvasInvalid ? text('Enter each canvas as an opaque #RRGGBB color, or leave it blank.')
    : rows.length && rows.every(({ mode }) => mode === 'ignore') ? text('Use at least one variable.') : '';
  const canvas = draft && Object.fromEntries(modes.flatMap((mode) => draft.canvas[mode] ? [[mode, draft.canvas[mode]]] : []));
  const review = draft && {
    schemaVersion: 1,
    source: { ...draft.inventory.source, ...(draft.origin.trim() && { origin: draft.origin.trim() }), ...(draft.license.trim() && { license: draft.license.trim() }) },
    ...(canvas && Object.keys(canvas).length > 0 && { canvas }),
    entries: rows.map(({ line, column, scope, name, mode, role, over }) => ({ line, column, scope, name, mode, ...(role && { role }), ...(over && { over }) })),
  };

  // 每次執行都用新的 Worker；失敗只顯示原因，審閱內容保留。
  function run() {
    clearResult();
    const active = new Worker(new URL('./audit.worker.ts', import.meta.url), { type: 'module' });
    worker.current = active;
    setBusy(true);
    setMessage('Auditing…');
    const fail = (details: string) => {
      if (worker.current !== active) return;
      stop();
      setMessage('');
      setFailure(details);
      runButton.current?.focus();
    };
    active.onmessage = (event: MessageEvent<AuditWorkerResult>) => {
      if (worker.current !== active) return;
      if ('error' in event.data) {
        fail(event.data.error);
        return;
      }
      stop();
      setMessage('Audit finished.');
      setReport(event.data.report);
    };
    // 檔案載入失敗時事件沒有訊息，不能拿來判斷是否出錯。
    active.onerror = () => fail('');
    active.postMessage({ css: draft!.css, review } satisfies AuditWorkerRequest);
  }

  // 跳到待處理的列並聚焦其模式欄；同一頁時直接聚焦。
  function goTo(index: number) {
    const id = `audit-mode-${index}`;
    const target = Math.floor(index / pageSize);
    if (target === page) document.getElementById(id)?.focus();
    else {
      focusRow.current = id;
      setPage(target);
    }
  }

  // 捨棄後「繼續審閱」按鈕會消失，焦點交回選檔欄位。
  function discard() {
    epoch.current += 1;
    clearResult();
    setDraft(undefined);
    document.getElementById(fileInput)?.focus();
  }

  // 底層是否循環只有引擎知道完整疊層；這裡只把該錯誤換成目前語言，其餘附原文。
  const layered = failure?.match(/^(dark|light) (\w+) is layered over itself/);
  const modeName = (mode: Choice) => text(mode === 'dark' ? 'Dark' : mode === 'light' ? 'Light' : mode === 'both' ? 'Both' : 'Ignore');
  const skipLine = ({ line, name, reason }: ProjectCssSkip) => `${text('Line {line}').replace('{line}', String(line))}${name ? ` ${name}` : ''}${colon}${text(skipLabels[reason])}`;
  const skipped = draft?.inventory.skipped ?? [];
  const shown = rows.slice(page * pageSize, (page + 1) * pageSize);
  const pages = Math.ceil(rows.length / pageSize);

  return <div className="design-entry">
    <label className="import">{text('Audit project CSS')}<input id={fileInput} type="file" accept=".css,text/css" aria-invalid={Boolean(error)}
      aria-describedby={error ? 'audit-css-error' : 'audit-css-help'} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void read(file);
      }} /></label>
    <p id="audit-css-help" className="field-help">{text('Lists color variables in a local CSS file, then checks the modes and roles you confirm. The file is not uploaded, stored or changed.')}</p>
    <p id="audit-css-error" role="alert" className="error" hidden={!error}>{error && (error === true ? text('The CSS file could not be read.')
      : [text(error.message), ...error.skipped.slice(0, 3).map(skipLine)].join(' '))}</p>
    {draft && <div className="actions">
      <span className="metadata" translate="no">{draft.fileName}</span>
      <button type="button" onClick={() => dialog.current?.showModal()}>{text('Continue review')}</button>
      <button type="button" onClick={discard}>{text('Discard review')}</button>
    </div>}
    {draft && createPortal(<dialog ref={dialog} className="style-picker design-import" aria-labelledby="audit-title" aria-describedby="audit-intro" onClose={() => {
      if (!worker.current) return;
      stop();
      setMessage('Audit cancelled. Your review is unchanged.');
    }}>
      <div className="section-heading">
        <h2 id="audit-title">{text('Review project colors')}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{text('Close')}</button>
      </div>
      <p id="audit-intro" className="field-help">{text('Confirm the mode and role of each variable, or ignore it. CSS alone does not say which theme uses :root. Closing keeps this review until you discard it or reload the page.')}</p>
      <p className="metadata"><span translate="no">{draft.fileName}</span> · {text('{count} color variables').replace('{count}', String(rows.length))} · {text('{count} skipped').replace('{count}', String(skipped.length))}</p>
      {unknown > 0 && <div className="actions" role="group" aria-label={text('Set unknown modes')}>
        <span>{text('Set unknown modes to')}</span>
        {(['dark', 'light', 'both', 'ignore'] as const).map((mode) => <button key={mode} type="button"
          onClick={() => change(({ rows }) => ({ rows: rows.map((row) => (row.mode ? row : { ...row, mode })) }))}>{modeName(mode)}</button>)}
      </div>}
      <div className="table-scroll" tabIndex={0} role="region" aria-labelledby="audit-variables-caption">
        <table className="design-colors">
          <caption id="audit-variables-caption">{text('Color variables')}</caption>
          <thead><tr>{['Line', 'Variable', 'Scope', 'HEX', 'Mode', 'Role', 'Layer beneath'].map((label) => <th key={label} scope="col">{text(label)}</th>)}</tr></thead>
          <tbody>{shown.map((row, index) => {
            const label = (template: string) => text(template).replace('{line}', String(row.line)).replace('{name}', () => row.name).replace('{scope}', () => row.scope);
            const ignored = row.mode === 'ignore';
            return <tr key={row.key} data-status={ignored ? 'ignored' : 'ok'}>
              <th scope="row">{row.line}</th>
              <td><code translate="no">{row.name}</code>
                {row.ambiguous && <span className="error"> {text('Same name, different values')}</span>}</td>
              <td><code translate="no">{row.scope}</code></td>
              <td><span className="style-chip" aria-hidden="true" style={{ backgroundColor: row.hex }} /> <code translate="no">{row.hex}</code>
                {row.value !== row.hex && <span className="field-help"> {text('Source value')}{colon}<code translate="no">{row.value}</code></span>}</td>
              <td><select id={`audit-mode-${page * pageSize + index}`} aria-label={label('Mode for line {line} {name} in {scope}')} value={row.mode ?? ''}
                onChange={(event) => updateRow(row.key, { mode: (event.currentTarget.value || undefined) as Choice | undefined })}>
                <option value="">{text('Unknown')}</option>{(['dark', 'light', 'both', 'ignore'] as const).map((mode) => <option key={mode} value={mode}>{modeName(mode)}</option>)}
              </select></td>
              <td><select aria-label={label('Role for line {line} {name} in {scope}')} value={row.role ?? ''} disabled={ignored}
                onChange={(event) => updateRow(row.key, { role: (event.currentTarget.value || undefined) as TokenRole | undefined })}>
                <option value="">{text('No role')}</option>{tokenRoles.map((role) => <option key={role} value={role}>{role}</option>)}
              </select></td>
              <td>{row.hex.length === 7 ? text('Opaque') : <select aria-label={label('Layer beneath line {line} {name} in {scope}')} value={row.over ?? ''} disabled={ignored}
                onChange={(event) => updateRow(row.key, { over: (event.currentTarget.value || undefined) as ProjectSurface | undefined })}>
                <option value="">{text('Default layer')}</option>{projectSurfaces.map((role) => <option key={role} value={role}>{role}</option>)}
              </select>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {pages > 1 && <div className="actions" role="group" aria-label={text('Variable pages')}>
        <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>{text('Previous page')}</button>
        <span role="status">{text('Rows {from}–{to} of {total}').replace('{from}', String(page * pageSize + 1))
          .replace('{to}', String(page * pageSize + shown.length)).replace('{total}', String(rows.length))}</span>
        <button type="button" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>{text('Next page')}</button>
      </div>}
      <Findings title={text('Skipped sources')} items={skipped}>{(skip) => <>
        {skipLine(skip)} — <code lang="und">{skip.excerpt}</code></>}</Findings>
      <div className="audit-fields">
        {rows.some(({ hex }) => hex.length === 9) && modes.map((mode) => <label key={mode}>{text(mode === 'dark' ? 'Dark page canvas' : 'Light page canvas')}
          <input value={draft.canvas[mode]} placeholder="#RRGGBB" aria-describedby="audit-canvas-help" aria-invalid={Boolean(draft.canvas[mode]) && !/^#[\da-f]{6}$/i.test(draft.canvas[mode])}
            onChange={(event) => { const value = event.currentTarget.value.trim(); change(({ canvas }) => ({ canvas: { ...canvas, [mode]: value } })); }} /></label>)}
        <label>{text('Source (optional)')}<input value={draft.origin} maxLength={200} onChange={(event) => { const origin = event.currentTarget.value; change(() => ({ origin })); }} /></label>
        <label>{text('License (optional)')}<input value={draft.license} maxLength={200} onChange={(event) => { const license = event.currentTarget.value; change(() => ({ license })); }} /></label>
      </div>
      {rows.some(({ hex }) => hex.length === 9) && <p id="audit-canvas-help" className="field-help">{text('The canvas is the opaque page color beneath a translucent background. Leave it blank if unknown; affected pairs stay unverified.')}</p>}
      <p id="audit-blocked" className="field-help" hidden={!blocked}>{blocked}</p>
      <div className="actions">
        {issue && <button type="button" onClick={() => goTo(issue.index)}>{text('Go to line {line}').replace('{line}', String(at!.line))}</button>}
        <button type="button" ref={runButton} className="primary-button" disabled={Boolean(blocked)} aria-describedby={blocked ? 'audit-blocked' : undefined} onClick={run}>{text('Run audit')}</button>
        {busy && <button type="button" onClick={() => {
          runButton.current?.focus();
          stop();
          setMessage('Audit cancelled. Your review is unchanged.');
        }}>{text('Cancel audit')}</button>}
      </div>
      <p role="status">{text(message)}</p>
      <p role="alert" className="error" hidden={failure === undefined}>{layered ? `${modeName(layered[1] as Mode)}${colon}${text('{role} is layered over itself. Change the layer beneath it.').replace('{role}', layered[2])}`
        : failure !== undefined && <>{text('The audit could not run.')} <span lang="en">{failure}</span></>}</p>
      {report && <AuditResults report={report} review={review} />}
    </dialog>, document.body)}
  </div>;
}
