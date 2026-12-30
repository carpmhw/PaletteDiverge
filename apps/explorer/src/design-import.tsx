import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { checkDesignColors, formatRatio, styleProfileFromColors } from '@palettediverge/color-engine';
import { DesignMarkdownError, designMarkdownLimit, readDesignMarkdown } from '@palettediverge/palette-schema/design-markdown';
import type { DesignColor, DesignDocument, DesignSkipReason } from '@palettediverge/palette-schema/design-markdown';
import { modeSchema, styleFeatures, tokenRoles } from '@palettediverge/palette-schema';
import type { Locks, Mode, StyleProfile, ThemePair, ThemeRequest, TokenRole } from '@palettediverge/palette-schema';
import type { Attribution } from './color-dataset.tsx';
import { useExplorerLocale } from './locale.ts';
import { useFileRead } from './file-read.ts';
import { canFocusTool } from './tools.tsx';
import { formatStyleValue, styleFeatureLabels } from './style-picker.tsx';

export type DesignStrategy = 'keep' | 'adjust' | 'similar' | 'extend';
export type DesignOriginals = Partial<Record<Mode, Partial<Record<TokenRole, string>>>>;
// 只帶已核准的結構化設定；原文、行內容與略過的片段都不會離開對話框。
export type DesignPlan = {
  fileName: string;
  strategy: DesignStrategy;
  mode: ThemeRequest['mode'];
  pairing?: ThemePair['strategy'];
  locks: Locks;
  anchors: string[];
  attribution: Attribution;
  styleProfile?: StyleProfile;
  originals: DesignOriginals;
};
type Row = DesignColor & { use: boolean; reference: boolean };
type Draft = { fileName: string; document: DesignDocument; rows: Row[] };
type Current = { mode: ThemeRequest['mode']; pairing: ThemePair['strategy']; locks: Locks; anchors: string[] };

export const designImportInput = 'design-import-input';
export const designStrategyLabels: Record<DesignStrategy, string> = {
  keep: 'Keep document colors', adjust: 'Allow adjustments', similar: 'Similar style', extend: 'Extend to both themes',
};
const skipLabels: Record<DesignSkipReason, string> = {
  format: 'Not an opaque #RRGGBB color',
  several: 'Several colors on one line',
  context: 'Outside the colors field, a color table or a color section list',
  diagnostic: 'Export diagnostics, already listed in the color table',
  code: 'Inside a code block',
  html: 'HTML or script, not read',
};
const anchorLimit = 32;
const modes = modeSchema.options;

// 選檔後讀成位元組交給共用解析器；確認前只在獨立草稿中修改，取消、關閉或讀取失敗都不改動任何生成設定。
export function DesignImport({ current, busy, onApply }: { current: Current; busy: boolean; onApply: (plan: DesignPlan) => void }) {
  const { locale, text } = useExplorerLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const readOrigin = useRef<Element | null>(null);
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState<{ message: string; line?: number }>();
  const { signal, reading, start, finish } = useFileRead();
  useEffect(() => {
    setError(undefined);
    setDraft(undefined);
  }, [signal]);
  const [strategy, setStrategy] = useState<DesignStrategy>('keep');
  const [target, setTarget] = useState<Mode>();
  const [switchConfirmed, setSwitchConfirmed] = useState(false);
  const colon = locale === 'zh-TW' ? '：' : ': ';

  useEffect(() => {
    // 只在新文件就緒時自動開窗；暫離後由使用者決定何時接續。
    if (draft && !signal.aborted && canFocusTool('import', readOrigin.current)) dialog.current?.showModal();
  }, [draft?.document]);

  // 檔案 I/O 與不受信任內容的解析都在這個選檔邊界處理；超過上限時不讀內容。
  // 讀取中不停用選檔欄位（停用會讓它失去焦點，關閉對話框後焦點就回不來），改為忽略讀取期間的再次選檔。
  async function read(file: File) {
    if (reading) return;
    setError(undefined);
    if (file.size > designMarkdownLimit) {
      setError({ message: 'The document exceeds 256 KiB.' });
      return;
    }
    start();
    readOrigin.current = document.activeElement;
    let parsed: DesignDocument;
    try {
      const bytes = await file.arrayBuffer();
      if (signal.aborted) return;
      parsed = readDesignMarkdown(new Uint8Array(bytes));
    } catch (failure) {
      if (signal.aborted) return;
      setError(failure instanceof DesignMarkdownError ? failure : { message: 'The document could not be read.' });
      return;
    } finally {
      finish();
    }
    setStrategy('keep');
    setTarget(undefined);
    setSwitchConfirmed(false);
    setDraft({ fileName: file.name.slice(0, 120), document: parsed, rows: parsed.colors.map((color) => ({ ...color, use: true, reference: false })) });
  }

  const choose = (update: () => void) => {
    update();
    setSwitchConfirmed(false);
  };
  const update = (line: number, change: Partial<Row>) => choose(() => setDraft((value) => value
    && { ...value, rows: value.rows.map((row) => (row.line === line ? { ...row, ...change } : row)) }));
  const updateAll = (change: (row: Row) => Partial<Row>) => choose(() => setDraft((value) => value
    && { ...value, rows: value.rows.map((row) => ({ ...row, ...change(row) })) }));

  const rows = draft?.rows ?? [];
  const used = rows.filter(({ use }) => use);
  const unknown = used.filter(({ mode }) => !mode);
  // 同模式同角色只能有一個值；不同值的每一列都標出第一個衝突來源，不靜默取用其中一個。
  const conflicts = new Map<number, number>();
  for (const row of used) {
    const other = row.mode && row.role && used.find((entry) => entry !== row && entry.mode === row.mode && entry.role === row.role && entry.hex !== row.hex);
    if (other) conflicts.set(row.line, other.line);
  }
  const references = [...new Set(used.filter(({ reference }) => reference).map(({ hex }) => hex))];
  const documentModes = modes.filter((mode) => used.some((row) => row.mode === mode));
  const mapped: DesignOriginals = Object.fromEntries(documentModes.map((mode) => [mode,
    Object.fromEntries(used.filter((row) => row.mode === mode && row.role).map((row) => [row.role, row.hex]))]));
  const targetMode: Mode = target && documentModes.includes(target) ? target : documentModes[0] ?? (current.mode === 'light' ? 'light' : 'dark');
  const targetColors = mapped[targetMode] ?? {};
  const profile = styleProfileFromColors(targetMode, targetColors);
  const extend = strategy === 'extend';
  const plan: DesignPlan | undefined = draft && {
    fileName: draft.fileName,
    strategy,
    mode: extend ? 'both' : targetMode,
    ...(extend && { pairing: 'paired' as const }),
    locks: strategy === 'keep' ? targetColors : {},
    anchors: strategy === 'similar' ? [] : references,
    attribution: { source: draft.document.source ?? 'Missing', license: draft.document.license ?? 'Missing' },
    ...(strategy === 'similar' && { styleProfile: { schemaVersion: 1 as const, modes: { [targetMode]: profile } } }),
    originals: extend ? mapped : { [targetMode]: targetColors },
  };
  const modeChange = plan && (plan.mode !== current.mode || (extend && current.pairing !== 'paired'));
  const missingTargets = styleFeatures.filter((feature) => profile[feature] === undefined);
  const blocked = !draft ? ''
    : used.length === 0 ? 'Use at least one color, or cancel.'
    : unknown.length ? 'Choose a mode for every used color, or ignore it.'
    : conflicts.size ? 'Resolve conflicting roles: each role takes one value per mode.'
    : references.length > anchorLimit ? 'Choose at most 32 reference colors.'
    : strategy === 'keep' && Object.keys(targetColors).length === 0 ? 'Map at least one color to a role in this mode to keep it.'
    : (strategy === 'adjust' || extend) && references.length === 0 ? 'Choose at least one reference color.'
    : strategy === 'similar' && missingTargets.length === styleFeatures.length ? 'These colors describe no style target. Map the background together with surfaces, text, borders or accents.'
    : modeChange && !switchConfirmed ? 'Confirm the theme mode switch to apply these settings.'
    : '';
  const modeName = (mode: ThemeRequest['mode']) => text(mode === 'dark' ? 'Dark' : mode === 'light' ? 'Light' : 'Both');
  const status = (row: Row) => !row.use ? text('Ignored')
    : !row.mode ? text('Choose a mode')
    : conflicts.has(row.line) ? text('Conflicts with line {line}').replace('{line}', String(conflicts.get(row.line)))
    : row.role ? text('Mapped') : text('Not mapped');
  const lockList = (locks: Locks) => Object.entries(locks).map(([role, hex]) => `${role} ${hex}`).join(', ') || text('None');

  return <div className="design-entry">
    <label className="import">{text('Import DESIGN.md')}<input id={designImportInput} type="file" accept=".md,.markdown,text/markdown,text/plain" disabled={busy} aria-busy={reading}
      aria-invalid={Boolean(error)} aria-describedby={error ? 'design-import-help design-import-error' : 'design-import-help'} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void read(file);
      }} /></label>
    <p id="design-import-help" className="field-help">{text('Review and confirm the mapping to change settings. Select Generate to create a new batch.')}</p>
    <p id="design-import-error" role="alert" className="error" hidden={!error}>{error && text(error.message)}
      {error?.line && ` ${text('Line {line}').replace('{line}', String(error.line))}`}</p>
    {draft && <div className="actions">
      <span className="metadata" translate="no">{draft.fileName}</span>
      <button type="button" disabled={busy || reading} onClick={() => dialog.current?.showModal()}>{text('Continue review')}</button>
    </div>}
    {draft && plan && createPortal(<dialog ref={dialog} className="style-picker design-import" aria-labelledby="design-import-title"
      aria-describedby="design-import-intro" onClose={() => {
        setDraft(undefined);
        document.getElementById(designImportInput)?.focus();
      }}>
      <div className="section-heading">
        <h2 id="design-import-title">{text('Review design colors')}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{text('Close')}</button>
      </div>
      <p id="design-import-intro" className="field-help">{text('Check each color\'s mode and role. Nothing changes until you choose Apply design settings, and generation still needs Generate.')}</p>
      <p className="metadata"><span translate="no">{draft.fileName}</span> · {text('Source:')} {draft.document.source ?? text('Missing')} · {text('License:')} {draft.document.license ?? text('Missing')}
        <br />{text('{count} colors found').replace('{count}', String(rows.length))} · {text('{count} lines not read').replace('{count}', String(draft.document.skipped.length))}</p>
      {unknown.length > 0 && <div className="actions" role="group" aria-label={text('Set unknown modes')}>
        <span>{text('Set unknown modes to')}</span>
        {modes.map((mode) => <button key={mode} type="button" onClick={() => updateAll((row) => (row.mode ? {} : { mode }))}>{modeName(mode)}</button>)}
      </div>}
      <div className="actions">
        <button type="button" onClick={() => updateAll((row) => ({ reference: row.use }))}>{text('Use every color as a reference')}</button>
        <button type="button" onClick={() => updateAll(() => ({ reference: false }))}>{text('Clear references')}</button>
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-labelledby="design-colors-caption">
        <table className="design-colors">
          <caption id="design-colors-caption">{text('Document colors')} · {text('{count} reference colors selected').replace('{count}', String(references.length))}</caption>
          <thead><tr>{['Line', 'Source name', 'HEX', 'Mode', 'Role', 'Use', 'Reference', 'Status'].map((label) => <th key={label} scope="col">{text(label)}</th>)}</tr></thead>
          <tbody>{rows.map((row) => {
            const line = String(row.line);
            const label = (template: string) => text(template).replace('{line}', line);
            return <tr key={row.line} data-status={!row.use ? 'ignored' : !row.mode || conflicts.has(row.line) ? 'issue' : 'ok'}>
              <th scope="row">{row.line}</th>
              <td><span lang="und">{row.name}</span> <span className="field-help">{text(row.source === 'front-matter' ? 'Front matter' : row.source === 'table' ? 'Table' : 'List')}</span></td>
              <td><span className="style-chip" aria-hidden="true" style={{ backgroundColor: row.hex }} /> <code translate="no">{row.hex}</code></td>
              <td><select aria-label={label('Mode for line {line}')} value={row.mode ?? ''} disabled={!row.use}
                onChange={(event) => update(row.line, { mode: (event.currentTarget.value || undefined) as Mode | undefined })}>
                <option value="">{text('Unknown')}</option>{modes.map((mode) => <option key={mode} value={mode}>{modeName(mode)}</option>)}
              </select></td>
              <td><select aria-label={label('Role for line {line}')} value={row.role ?? ''} disabled={!row.use}
                onChange={(event) => update(row.line, { role: (event.currentTarget.value || undefined) as TokenRole | undefined })}>
                <option value="">{text('No role')}</option>{tokenRoles.map((role) => <option key={role} value={role}>{role}</option>)}
              </select></td>
              <td><input type="checkbox" aria-label={label('Use line {line}')} checked={row.use} onChange={(event) => update(row.line, { use: event.currentTarget.checked })} /></td>
              <td><input type="checkbox" aria-label={label('Reference color, line {line}')} checked={row.reference} disabled={!row.use}
                onChange={(event) => update(row.line, { reference: event.currentTarget.checked })} /></td>
              <td>{status(row)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {draft.document.skipped.length > 0 && <details className="disclosure">
        <summary>{text('{count} lines not read').replace('{count}', String(draft.document.skipped.length))}</summary>
        <ul className="design-skipped">{draft.document.skipped.map((skip) => <li key={skip.line}>
          {text('Line {line}').replace('{line}', String(skip.line))}{colon}{text(skipLabels[skip.reason])} — <code lang="und">{skip.excerpt}</code>
        </li>)}</ul>
      </details>}
      {documentModes.filter((mode) => Object.keys(mapped[mode] ?? {}).length > 0).map((mode) => {
        const check = checkDesignColors(mapped[mode]!);
        const failed = check.checked.filter(({ pass }) => !pass).length;
        return <section key={mode} className="design-check" aria-labelledby={`design-check-${mode}`}>
          <h3 id={`design-check-${mode}`}>{text('Original color check')}{colon}{modeName(mode)}</h3>
          <p role="status">{check.status === 'pass' ? text('Every required pair passes with the mapped colors.')
            : [failed > 0 && text('{failed} of {checked} checked pairs fail.').replace('{failed}', String(failed)).replace('{checked}', String(check.checked.length)),
              check.unverified.length > 0 && text('{count} pairs need colors that are not mapped, so this is not a full-set pass.').replace('{count}', String(check.unverified.length)),
              failed === 0 && check.unverified.length === 0 && text('No required pair can be checked yet.')].filter(Boolean).join(' ')}</p>
          {check.checked.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-labelledby={`design-pairs-${mode}`}><table>
            <caption id={`design-pairs-${mode}`}>{text('Checked pairs')}</caption>
            <thead><tr><th scope="col">{text('Pair')}</th><th scope="col">{text('Ratio')}</th><th scope="col">{text('Needs')}</th><th scope="col">{text('Result')}</th></tr></thead>
            <tbody>{check.checked.map((pair) => <tr key={`${pair.foreground}/${pair.background}`}>
              <th scope="row"><code translate="no">{pair.foreground}</code> / <code translate="no">{pair.background}</code></th>
              <td>{formatRatio(pair.ratio)}</td><td>{pair.required}:1</td><td className={pair.pass ? 'pass' : 'error'}>{text(pair.pass ? 'Pass' : 'Fail')}</td>
            </tr>)}</tbody>
          </table></div>}
          {check.unverified.length > 0 && <details className="disclosure">
            <summary>{text('Unverified pairs')} ({check.unverified.length})</summary>
            <ul>{check.unverified.map((gap) => <li key={`${gap.foreground}/${gap.background}`}>
              <code translate="no">{gap.foreground}</code> / <code translate="no">{gap.background}</code>{colon}{text('missing')} {gap.missing.join(', ')}
            </li>)}</ul>
          </details>}
        </section>;
      })}
      <fieldset className="style-approach">
        <legend>{text('How to apply')}</legend>
        {(['keep', 'adjust', 'similar', 'extend'] as const).map((value) => <div key={value}>
          <label><input type="radio" name="design-strategy" checked={strategy === value} onChange={() => choose(() => setStrategy(value))} /> {text(designStrategyLabels[value])}</label>
          <p className="field-help">{text({
            keep: 'Locks every mapped role in the chosen mode; other roles are generated.',
            adjust: 'Locks nothing and guides generation with the reference colors you choose.',
            similar: 'Uses the mapped background, surfaces, text and accents as style targets without locking them.',
            extend: 'Generates paired dark and light themes from the reference colors; nothing is locked across modes.',
          }[value])}</p>
        </div>)}
        {!extend && documentModes.length > 1 && <label>{text('Document mode to use')}<select value={targetMode} onChange={(event) => choose(() => setTarget(event.currentTarget.value as Mode))}>
          {documentModes.map((mode) => <option key={mode} value={mode}>{modeName(mode)}</option>)}
        </select></label>}
      </fieldset>
      <h3>{text('Changes on apply')}</h3>
      <ul className="style-changes">
        <li><strong>{text('Theme mode')}</strong>{colon}{modeName(current.mode)}{plan.mode === current.mode ? <> <span className="field-help">{text('(unchanged)')}</span></> : <> → {modeName(plan.mode)}</>}
          {extend && <> · {text('Brand paired')}</>}</li>
        <li><strong>{text('Locked colors')}</strong>{colon}{lockList(plan.locks)}
          {Object.keys(current.locks).length > 0 && <span className="field-help"> · {text('Replaces {count} current locks').replace('{count}', String(Object.keys(current.locks).length))}</span>}</li>
        <li><strong>{text('Reference colors')}</strong>{colon}{plan.anchors.join(', ') || text('None')}
          {current.anchors.length > 0 && <span className="field-help"> · {text('Replaces {count} current reference colors').replace('{count}', String(current.anchors.length))}</span>}</li>
        {plan.styleProfile && <li><strong>{text('Style targets')}</strong>{colon}
          {styleFeatures.filter((feature) => profile[feature] !== undefined).map((feature) => `${text(styleFeatureLabels[feature])} ${formatStyleValue(feature, profile[feature]!)}`).join(', ') || text('None')}
          {missingTargets.length > 0 && missingTargets.length < styleFeatures.length && <span className="field-help"> · {text('Not compared')}{colon}{missingTargets.map((feature) => text(styleFeatureLabels[feature])).join(', ')}</span>}</li>}
        <li>{extend
          ? modes.filter((mode) => !Object.keys(mapped[mode] ?? {}).length).map((mode) => text('The {mode} theme is derived: the document has no mapped colors for it.').replace('{mode}', modeName(mode))).join(' ')
            || text('Both themes are derived from the reference colors; document colors are compared after generation.')
          : strategy === 'keep' ? text('Locked roles keep the document color; every other role is generated and marked as derived.')
          : text('Every role is generated and marked as derived; document colors are compared after generation.')}</li>
        <li>{text('The document itself is not stored. Only these settings are applied.')}</li>
      </ul>
      {modeChange && <label className="style-switch"><input type="checkbox" checked={switchConfirmed} aria-describedby="design-blocked"
        onChange={(event) => setSwitchConfirmed(event.currentTarget.checked)} /> {text('Switch the theme mode to {mode}').replace('{mode}', modeName(plan.mode))}</label>}
      <p id="design-blocked" className="field-help" hidden={!blocked}>{text(blocked)}</p>
      <div className="actions">
        <button type="button" className="primary-button" disabled={Boolean(blocked)} onClick={() => {
          onApply(plan);
          dialog.current?.close();
        }}>{text('Apply design settings')}</button>
        <button type="button" onClick={() => dialog.current?.close()}>{text('Cancel')}</button>
      </div>
    </dialog>, document.body)}
  </div>;
}
