import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatRatio } from '@palettediverge/color-engine';
import { compareFrameworkCss, exportFrameworkCss, specialAlias } from '@palettediverge/palette-export';
import type { FrameworkComparison, FrameworkExport, FrameworkReview, UnresolvedReason } from '@palettediverge/palette-export';
import { ContractError } from '@palettediverge/palette-schema';
import type { IntegrationProfile, Mode, Palette, ThemePair } from '@palettediverge/palette-schema';
import { frameworkMappingDraft, frameworks, parseFrameworkMapping } from '@palettediverge/palette-schema/framework-mapping';
import type { Framework, FrameworkMapping } from '@palettediverge/palette-schema/framework-mapping';
import { ProjectCssError, projectCssLimit, scanProjectCss } from '@palettediverge/palette-schema/project-css';
import { Findings, downloadFile, downloadJson, skipLabels } from './audit.tsx';
import { LocalJson } from './local-json.tsx';
import { useExplorerLocale } from './locale.ts';

const frameworkNames: Record<Framework, string> = { 'tailwind-v4': 'Tailwind CSS v4', shadcn: 'shadcn/ui' };
const reasonLabels: Record<UnresolvedReason, string> = {
  ...skipLabels,
  ambiguous: 'Declared more than once with different values',
  channels: 'Used as color channels, such as hsl(var(--name)); not compatible with HEX',
  overridden: 'A later :root declaration replaces this value',
  'other-scope': 'Also declared in a scope this format does not use',
};
const modeLabel = (mode: Mode) => mode === 'dark' ? 'Dark' : 'Light';

// 單一模式的提案：作用域、來源、固定值與缺漏都在下載前列出。
function SideReview({ review }: { review: FrameworkReview }) {
  const { locale, text } = useExplorerLocale();
  const { mode, scopes, variables, unmapped, absentTargets, checks, unverified, unpaired } = review;
  const title = `framework-side-${mode}`;
  const names = (items: readonly string[]) => <code translate="no">{items.join(', ')}</code>;
  const colon = locale === 'zh-TW' ? '：' : ': ';
  return <section className="design-check" aria-labelledby={title}>
    <h3 id={title}>{text(modeLabel(mode))} <code translate="no">{scopes.join(', ')}</code></h3>
    <div className="table-scroll" tabIndex={0} role="region" aria-labelledby={`${title}-variables`}><table>
      <caption id={`${title}-variables`}>{text('Proposed variables')}</caption>
      <thead><tr>{['Variable', 'Source role', 'HEX'].map((label) => <th key={label} scope="col">{text(label)}</th>)}</tr></thead>
      <tbody>{variables.map(({ variable, role, hex }) => <tr key={variable}>
        <th scope="row"><code translate="no">{variable}</code></th>
        <td>{role ? <code translate="no">{role}</code> : text('fixed')}</td>
        <td><span className="style-chip" aria-hidden="true" style={{ backgroundColor: hex }} /> <code translate="no">{hex}</code></td>
      </tr>)}</tbody>
    </table></div>
    <Findings title={text('Checked pairs')} items={checks}>{({ foreground, background, ratio, required }) => <>
      <code translate="no">{foreground} / {background}</code>{colon}{formatRatio(ratio)} ({text('Needs')} {required}:1)</>}</Findings>
    <Findings title={text('Unverified pairs')} items={unverified}>{({ foreground, background }) => <code translate="no">{foreground} / {background}</code>}</Findings>
    {unpaired.length > 0 && <p className="field-help">{text('Contrast not checked:')} {names(unpaired)}</p>}
    {absentTargets.length > 0 && <p className="field-help">{text('Optional variables without a source:')} {names(absentTargets)}</p>}
    <p className="field-help">{text('Unmapped roles:')} {unmapped.length ? names(unmapped) : text('None')}</p>
  </section>;
}

// 與所選 CSS 檔的差異。相同者只計數；無法確認的項目獨立列出，不歸入相同或缺少。
function Differences({ comparison }: { comparison: FrameworkComparison }) {
  const { locale, text } = useExplorerLocale();
  const colon = locale === 'zh-TW' ? '：' : ': ';
  const { summary, aliases, elsewhere, syntax, notCompared } = comparison;
  const at = (line: number, scope: string | undefined, name: string) => <>{text('line {line}').replace('{line}', String(line))} <code translate="no">{scope} {name}</code>{colon}</>;
  return <section className="design-check" aria-labelledby="framework-differences">
    <h3 id="framework-differences">{text('Differences from this file')}</h3>
    <p role="status" className={summary.failed ? 'error' : undefined}>{text(summary.matched ? 'Every proposed variable matches this file.' : 'This file does not fully match the proposal.')}
      {' '}{text('{same} same, {changed} changed, {missing} not in this file, {unresolved} unresolved, {extra} only in this file.').replace('{same}', String(summary.same))
        .replace('{changed}', String(summary.changed)).replace('{missing}', String(summary.missing)).replace('{unresolved}', String(summary.unresolved)).replace('{extra}', String(summary.extra))}</p>
    {summary.channels && <p className="error">{text('This file uses color channels, such as hsl(var(--name)). Full HEX values will not work until those usages change.')}</p>}
    {Object.entries(comparison.sides).map(([mode, side]) => {
      const title = (label: string) => `${text(modeLabel(mode as Mode))}${locale === 'zh-TW' ? '・' : ' · '}${text(label)}`;
      return <div key={mode}>
        <Findings title={title('Changed values')} items={side.changed}>{({ line, scope, name, actual, expected }) => <>{at(line, scope, name)}
          <code translate="no">{actual} → {expected}</code></>}</Findings>
        <Findings title={title('Not in this file')} items={side.missing}>{({ scope, name, expected }) => <code translate="no">{scope} {name}: {expected}</code>}</Findings>
        <Findings title={title('Unresolved values')} items={side.unresolved}>{({ line, scope, name, reason }) => <>{at(line, scope, name)}{text(reasonLabels[reason])}</>}</Findings>
        <Findings title={title('Only in this file, kept')} items={side.extra}>{({ line, scope, name, value }) => <>{at(line, scope, name)}<code translate="no">{value}</code></>}</Findings>
        <Findings title={title('Pairs below the requirement in this file')} items={side.checks.filter(({ pass }) => !pass)}>{({ foreground, background, ratio, required }) => <>
          <code translate="no">{foreground} / {background}</code>{colon}{formatRatio(ratio)} ({text('Needs')} {required}:1)</>}</Findings>
        <Findings title={title('Pairs not verified in this file')} items={side.unverified}>{({ foreground, background }) => <code translate="no">{foreground} / {background}</code>}</Findings>
      </div>;
    })}
    <Findings title={text('Changed aliases')} items={aliases.changed}>{({ line, name, actual, expected, inline }) => <>{at(line, inline ? '@theme inline' : '@theme', name)}
      <code translate="no">{actual} → {expected}</code></>}</Findings>
    <Findings title={text('Aliases not in this file')} items={aliases.missing}>{({ name, expected }) => <code translate="no">{name}: {expected}</code>}</Findings>
    <Findings title={text('Also declared elsewhere')} items={elsewhere}>{({ line, scope, name, reason }) => <>{at(line, scope, name)}{text(reasonLabels[reason])}
      {specialAlias.test(name) && <> {text('This replaces the shared color alias and needs @theme inline with the same variable.')}</>}</>}</Findings>
    {syntax.length > 0 && <p className="field-help">{text('Syntax problems at line:')} {syntax.slice(0, 20).map(({ line }) => line).join(', ')}</p>}
    {notCompared.map((mode) => <p key={mode} className="field-help">{text(mode === 'dark' ? 'Dark values in this file were not compared.' : 'Light values in this file were not compared.')}</p>)}
    <div className="actions"><button type="button" onClick={() => downloadJson('framework-differences.json', comparison)}>{text('Download differences')}</button></div>
  </section>;
}

// 審閱對話框自成一份草稿：關閉即捨棄，不改候選、設定或本機檔案；確認後才能下載，任何變更都要重新確認。
function FrameworkDialog({ theme, integration, onClose }: { theme: Palette | ThemePair; integration?: IntegrationProfile; onClose: () => void }) {
  const { locale, text } = useExplorerLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const reading = useRef(0);
  const frameworkField = useRef<HTMLSelectElement>(null);
  const modes: Mode[] = 'pairId' in theme ? ['dark', 'light'] : [theme.mode];
  const [framework, setFramework] = useState<Framework>('tailwind-v4');
  const [mapping, setMapping] = useState<FrameworkMapping | undefined>(() => frameworkMappingDraft('tailwind-v4', modes));
  const [custom, setCustom] = useState(false);
  const [suggestions, setSuggestions] = useState(0);
  const [baseline, setBaseline] = useState<{ name: string; css: Uint8Array }>();
  const [baselineError, setBaselineError] = useState('');

  useEffect(() => dialog.current?.showModal(), []);

  // 換框架或放棄自訂檔案時回到建議對應；建議只是起點，仍須確認。選檔欄位一併重建，舊檔案的錯誤不會留在畫面上。
  function suggest(next: Framework) {
    setSuggestions((count) => count + 1);
    setFramework(next);
    setCustom(false);
    setMapping(frameworkMappingDraft(next, modes));
  }

  // 多讀一個位元組即可判定超限；較慢的舊讀取不得蓋過後選的檔案。先掃描一次，無法解析的檔案不會成為基準。
  async function readBaseline(file: File) {
    reading.current += 1;
    const current = reading.current;
    setBaseline(undefined);
    setBaselineError('');
    try {
      const css = new Uint8Array(await file.slice(0, projectCssLimit + 1).arrayBuffer());
      if (current !== reading.current) return;
      scanProjectCss(css);
      setBaseline({ name: file.name.slice(0, 120), css });
    } catch (failure) {
      if (current === reading.current) setBaselineError(failure instanceof ProjectCssError ? failure.message : 'The CSS file could not be read.');
    }
  }

  // 失敗時沒有部分結果，畫面也就沒有可下載的內容。
  const { result, error } = useMemo((): { result?: FrameworkExport; error?: string } => {
    if (!mapping) return {};
    try {
      return { result: exportFrameworkCss(theme, mapping, integration) };
    } catch (failure) {
      if (!(failure instanceof ContractError)) throw failure;
      return { error: failure.message };
    }
  }, [theme, mapping, integration]);
  const comparison = useMemo(() => result && baseline && compareFrameworkCss(result, baseline.css), [result, baseline]);
  // 確認只屬於當時畫面上的提案與差異；背景生成換掉色票，或任何設定改變，都會自動失效。
  const [reviewed, setReviewed] = useState<{ result: FrameworkExport; baseline?: object }>();
  const confirmed = Boolean(result) && reviewed?.result === result && reviewed?.baseline === baseline;

  return createPortal(<dialog ref={dialog} className="style-picker" aria-labelledby="framework-title" aria-describedby="framework-intro" onClose={onClose}>
    <div className="section-heading">
      <h2 id="framework-title">{text('Review framework theme')}</h2>
      <button type="button" onClick={() => dialog.current?.close()}>{text('Close')}</button>
    </div>
    <p id="framework-intro" className="field-help">{text('Check which variables receive each color before downloading. The suggested mapping is a starting point; your site may use names differently. Nothing is uploaded, and no site file is changed.')}</p>
    <div className="audit-fields">
      <label>{text('Framework')}<select ref={frameworkField} value={framework} onChange={(event) => suggest(event.currentTarget.value as Framework)}>
        {frameworks.map((name) => <option key={name} value={name}>{frameworkNames[name]}</option>)}
      </select></label>
      {framework === 'tailwind-v4' && mapping && <label>{text('Shown when the site sets no theme')}<select value={mapping.defaultMode} onChange={(event) => {
        const defaultMode = event.currentTarget.value as Mode;
        setMapping({ ...mapping, defaultMode });
      }}><option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option></select></label>}
      <div><LocalJson key={suggestions} id="framework-mapping" label={text('Framework mapping JSON (optional)')} parse={parseFrameworkMapping} onChange={(next) => {
        setCustom(true);
        setMapping(next);
        if (next) setFramework(next.framework);
      }} /></div>
      <div><label>{text('CSS file to compare (optional)')}<input type="file" accept=".css,text/css" aria-invalid={Boolean(baselineError)} aria-describedby={baselineError ? 'framework-baseline-error' : 'framework-baseline-help'}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void readBaseline(file);
        }} /></label>
        <p id="framework-baseline-help" className="field-help">{baseline ? <span translate="no">{baseline.name}</span> : text('Without a file, differences from your site are not checked.')}</p>
        <p id="framework-baseline-error" role="alert" className="error" hidden={!baselineError}>{text(baselineError)}</p></div>
    </div>
    <div className="actions">
      {custom && <button type="button" onClick={() => {
        suggest(framework);
        // 按鈕隨即消失，焦點先移到相關欄位。
        frameworkField.current?.focus();
      }}>{text('Use suggested mapping')}</button>}
      {mapping && <button type="button" onClick={() => downloadJson(`${mapping.framework}-mapping.json`, mapping)}>{text('Download mapping JSON')}</button>}
    </div>
    <p className="field-help">{text(framework === 'shadcn' ? 'Writes full HEX values to :root and .dark. Older templates that wrap variables in hsl() are not compatible.'
      : 'Requires Tailwind CSS v4. Values switch with the data-theme attribute through @theme inline aliases.')}</p>
    {error && <p className="error" role="alert">{locale === 'zh-TW' && `${text('The framework theme could not be prepared.')} `}<span lang="en">{error}</span></p>}
    {result && <>
      {result.uncoveredModes.map((mode) => <p key={mode}>{text(mode === 'dark' ? 'Dark is not included, so it is not checked or filled in.' : 'Light is not included, so it is not checked or filled in.')}</p>)}
      {result.reviews.map((review) => <SideReview key={review.mode} review={review} />)}
      <details className="disclosure"><summary>{text('CSS to download')}</summary><pre className="table-scroll" tabIndex={0} role="region" aria-label={text('CSS to download')} translate="no">{result.css}</pre></details>
      {comparison && <Differences comparison={comparison} />}
      <label><input type="checkbox" checked={confirmed} onChange={(event) => setReviewed(event.currentTarget.checked ? { result, baseline } : undefined)} /> {text('I reviewed the variables, scopes and gaps above')}</label>
      <p id="framework-confirm-help" className="field-help" hidden={confirmed}>{text('Confirm the review to enable the download.')}</p>
      <div className="actions"><button type="button" className="primary-button" disabled={!confirmed} aria-describedby={confirmed ? undefined : 'framework-confirm-help'}
        onClick={() => downloadFile(`${result.framework}-theme.css`, 'text/css', result.css)}>{text('Download framework CSS')}</button></div>
    </>}
  </dialog>, document.body);
}

// 對話框只在開啟時掛載，關閉後由瀏覽器把焦點交還這個按鈕。
export function FrameworkTheme({ theme, integration }: { theme: Palette | ThemePair; integration?: IntegrationProfile }) {
  const { text } = useExplorerLocale();
  const [open, setOpen] = useState(false);
  return <div className="inspector">
    <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>{text('Prepare framework theme')}</button>
    <p className="field-help">{text('Color variables for Tailwind CSS v4 or shadcn/ui, with a comparison against a local CSS file.')}</p>
    {open && <FrameworkDialog theme={theme} integration={integration} onClose={() => setOpen(false)} />}
  </div>;
}
