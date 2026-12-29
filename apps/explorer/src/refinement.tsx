import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { acceptRefinement, canonicalJson, compareThemes, formatRatio, inspectProjectPalette } from '@palettediverge/color-engine';
import type { ComparedSide, RefinementOutcome, VisionMode } from '@palettediverge/color-engine';
import type { IntegrationProfile, Mode, Palette, ThemePair, TokenRole } from '@palettediverge/palette-schema';
import { parseRefinementRequest, refinementGroups, refinementTextRoles } from '@palettediverge/palette-schema/refinement';
import type { RefinementAction, RefinementReport } from '@palettediverge/palette-schema/refinement';
import { renderPreview } from '@palettediverge/preview-components';
import type { PreviewTemplate } from '@palettediverge/preview-components';
import { SideDifference } from './comparison.tsx';
import { FailedChecks } from './counterpart-diagnostics.tsx';
import { useExplorerLocale } from './locale.ts';
import type { RefinementWorkerResult } from './refinement.worker.ts';

// 進入精修時的候選快照；之後清單的變動不影響這次精修。locks 為該候選生成時使用者鎖定的角色，預設沿用。
export type RefinementSource = { theme: Palette | ThemePair; side: Mode; label: string; locks: TokenRole[] };

const actionLabels: Record<RefinementAction['kind'], string> = {
  regenerate: 'Regenerate selected roles', adjust: 'Adjust lightness, chroma or warmth', 'repair-text': 'Fix text contrast',
};
const actionHelp: Record<RefinementAction['kind'], string> = {
  regenerate: 'Samples new colors for the selected roles only.',
  adjust: 'Shifts the current colors. Near-neutral colors keep their hue.',
  'repair-text': 'Finds the closest passing lightness for text. Backgrounds are never changed.',
};
const groupLabels = {
  surfaces: 'Backgrounds and surfaces', text: 'Text and borders', charts: 'Chart colors', status: 'Status colors', accents: 'Accent colors',
} as const;
const sliders = [
  { key: 'lightness', label: 'Lightness', limit: 0.2, step: 0.01 },
  { key: 'chroma', label: 'Chroma', limit: 0.1, step: 0.005 },
  { key: 'temperature', label: 'Cooler to warmer', limit: 60, step: 1 },
] as const;
const emptyResults: Record<Exclude<RefinementReport['outcome'], 'ready'>, string> = {
  unchanged: 'The checks pass, but nothing changes enough to make a draft.',
  blocked: 'No draft passed. The colors you kept limit this change; select more roles to widen it. The scope is not widened automatically.',
  limit: 'The attempts ran out before a passing color was found. A solution may still exist; raise the number of attempts.',
};

type Draft = {
  side: Mode; kind: RefinementAction['kind']; roles: readonly TokenRole[]; textRoles: readonly TokenRole[]; locks: readonly TokenRole[];
  lightness: number; chroma: number; temperature: number; seed: string; candidates: number; count: number;
};
// sent 是送出時的請求內容，與目前草稿不同就不能確認；settings 另記專案設定，設定一變即撤下。
type Run = { sent: string; settings: string; outcome: RefinementOutcome };

// 局部精修工作區：自行持有請求、Worker 與草稿，確認後才把完整候選交給呼叫端；原批次與歷史都不由這裡更動。
export function RefinementWorkspace({ source, integration, template, vision, enhanced, narrow, onBack, onConfirm }: {
  source: RefinementSource;
  integration?: IntegrationProfile;
  template: PreviewTemplate;
  vision: VisionMode;
  enhanced: boolean;
  narrow: boolean;
  onBack: () => void;
  onConfirm: (theme: Palette | ThemePair) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const colon = locale === 'zh-TW' ? '：' : ': ';
  const pair = 'pairId' in source.theme ? source.theme : undefined;
  const sideOf = (theme: Palette | ThemePair, side: Mode): Palette => 'pairId' in theme ? theme[side] : theme;
  const modeName = (mode: Mode) => text(mode === 'dark' ? 'Dark' : 'Light');
  const [draft, setDraft] = useState<Draft>({
    side: source.side, kind: 'regenerate', roles: refinementGroups.surfaces, textRoles: refinementTextRoles, locks: source.locks,
    lightness: 0, chroma: 0, temperature: 0, seed: sideOf(source.theme, source.side).seed, candidates: 512, count: 6,
  });
  const [run, setRun] = useState<Run>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState(0);
  // 窄畫面一次只看一組；桌面固定並列，不使用這個值。
  const [showCurrent, setShowCurrent] = useState(false);
  const worker = useRef<Worker | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const settings = canonicalJson(integration ?? null);
  const appliedSettings = useRef(settings);

  const repairing = draft.kind === 'repair-text';
  const roles = repairing ? draft.textRoles : draft.roles;
  const groups: [string, readonly TokenRole[]][] = repairing ? [['Text roles', refinementTextRoles]]
    : Object.entries(refinementGroups).map(([group, members]) => [groupLabels[group as keyof typeof groupLabels], members]);
  const problem = roles.length === 0 ? 'Select at least one role.'
    : roles.every((role) => draft.locks.includes(role)) ? 'Every selected role is locked. Unlock one or select more.'
      : draft.kind === 'adjust' && !draft.lightness && !draft.chroma && !draft.temperature ? 'Move at least one slider.' : '';
  // 只放入該動作用得到的欄位，調整無關的控制項不會讓草稿過期。
  const { lightness, chroma, temperature } = draft;
  const payload = {
    schemaVersion: 1, source: source.theme, target: draft.side, roles, locks: draft.locks,
    action: draft.kind === 'adjust' ? { kind: draft.kind, lightness, chroma, temperature } : { kind: draft.kind },
    ...(draft.kind !== 'adjust' && { candidates: draft.candidates }),
    ...(draft.kind === 'regenerate' && { seed: draft.seed, count: draft.count }),
    ...(integration && { integration }),
  };
  // 角色順序不影響結果，先排序再比對，取消後重新勾選不算變更。
  const sent = canonicalJson({ ...payload, roles: [...roles].sort(), locks: draft.locks.filter((role) => roles.includes(role)).sort() });
  const current = run?.settings === settings ? run : undefined;
  const stale = Boolean(current) && current!.sent !== sent;

  useEffect(() => {
    // 進入時只交付焦點，不自動計算：要改哪些角色由使用者決定。離開時終止仍在計算的 Worker。
    heading.current?.focus();
    return () => worker.current?.terminate();
  }, []);

  useEffect(() => {
    // 專案設定改變時撤下草稿並取消計算；來源、範圍與參數保留，由使用者重新預覽。
    if (appliedSettings.current === settings) return;
    appliedSettings.current = settings;
    stop();
    setRun(undefined);
    setFailure(undefined);
    setMessage('Project settings changed. Preview the changes again to check them.');
  }, [settings]);

  // 終止目前的 Worker；之後晚到的回覆因 ref 已清空而忽略。
  // 取消按鈕會隨之移除，焦點還在上面時先交回預覽按鈕；該按鈕若因選取不完整而停用，就交給標題。
  function stop() {
    if (document.activeElement === cancelButton.current) (submitButton.current?.disabled ? heading : submitButton).current?.focus();
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
  }

  // 每次預覽都用新的 Worker；失敗時撤下舊草稿，取消則保留仍有效的草稿。
  function submit() {
    stop();
    const active = new Worker(new URL('./refinement.worker.ts', import.meta.url), { type: 'module' });
    worker.current = active;
    setBusy(true);
    setFailure(undefined);
    setMessage('Previewing changes…');
    const fail = (details: string) => {
      setRun(undefined);
      setFailure(details);
    };
    active.onmessage = (event: MessageEvent<RefinementWorkerResult>) => {
      if (worker.current !== active) return;
      stop();
      setMessage('');
      if ('error' in event.data) return fail(event.data.error);
      setRun({ sent, settings, outcome: event.data.outcome });
      setSelected(0);
      setShowCurrent(false);
    };
    active.onerror = () => {
      if (worker.current !== active) return;
      stop();
      setMessage('');
      fail('');
    };
    active.postMessage(payload);
  }

  // 只更新目前動作的選取；文字修正與其他動作的範圍分開保存，切換動作不會互相覆蓋。
  function select(members: readonly TokenRole[], included: boolean) {
    const next = [...roles.filter((role) => !members.includes(role)), ...(included ? members : [])];
    setDraft({ ...draft, ...(repairing ? { textRoles: next } : { roles: next }) });
  }

  const outcome = current?.outcome;
  const report = outcome?.report;
  // 草稿改了目標側後，畫面仍顯示產生當時的那一側，直到重新預覽。
  const side = report?.input.target ?? draft.side;
  const original = sideOf(source.theme, side);
  const changes = useMemo(() => outcome?.drafts.map((theme) => compareThemes(original, sideOf(theme, side))[0] as ComparedSide) ?? [], [outcome]);
  // 精修表單尚未產生新草稿時，不為每次輸入重建預覽。
  const panels = useMemo(() => [{ palette: original, title: text('Current') },
    ...(outcome?.drafts[selected] ? [{ palette: sideOf(outcome.drafts[selected], side), title: `${text('Draft')} ${selected + 1}` }] : [])],
  [original, outcome, selected, side, locale]);
  const previewDocument = useMemo(() => {
    const shown = narrow ? [panels[showCurrent ? 0 : panels.length - 1]] : panels;
    return renderPreview(shown.map(({ palette }) => palette), true, undefined, {
      template, vision, enhanced, project: integration && shown.map(({ palette }) => inspectProjectPalette(palette, integration)), titles: shown.map(({ title }) => title),
    });
  }, [panels, narrow, showCurrent, template, vision, enhanced, integration]);
  const returned = outcome?.drafts.length ?? 0;
  const requested = report?.input.action.kind === 'regenerate' ? report.input.settings.count : 1;
  const summary = !report ? '' : report.outcome !== 'ready' ? text(emptyResults[report.outcome])
    : locale === 'zh-TW' ? `找到 ${returned}／${requested} 組草稿。` : `${returned} of ${requested} drafts found.`;
  const swatch = (role: TokenRole, palette: Palette) => <span key={role} style={{ '--swatch': palette.tokens[role].hex } as CSSProperties} />;
  const editing = sideOf(source.theme, draft.side);
  // 窄畫面放在草稿清單之前，切換草稿時不必捲過整份清單才看得到預覽。
  const previewPanel = <div className="counterpart-preview">
    {narrow && panels.length > 1 && <div className="segments actions" role="group" aria-label={text('Draft preview')}>
      {panels.map(({ title }, index) => <button type="button" key={title} aria-pressed={showCurrent === (index === 0)} onClick={() => setShowCurrent(index === 0)}>{title}</button>)}
    </div>}
    <div className="previews"><iframe title={text('Draft preview')} sandbox="allow-scripts allow-forms" srcDoc={previewDocument} /></div>
  </div>;

  return <section className="counterpart-workspace" aria-labelledby="refinement-title">
    <div className="section-heading">
      <h3 id="refinement-title" ref={heading} tabIndex={-1}>{text('Refine colors')}</h3>
      <button type="button" onClick={onBack}>{text('Back to batch')}</button>
    </div>
    <div className="counterpart-source" role="group" aria-label={text('Source')}>
      <span className="ribbon" aria-hidden="true">{(['background', 'surface', 'text', 'accent', 'accentSecondary'] as const).map((role) => swatch(role, editing))}</span>
      <p><strong>{text('Source')}</strong>{colon}{source.label} · {modeName(draft.side)}</p>
      <p className="field-help">{text(pair ? 'Only the selected roles in this theme change. The other theme and the original stay as they are.'
        : 'Only the selected roles change. The original stays as it is.')}</p>
    </div>
    <form className="counterpart-settings" onSubmit={(event) => {
      event.preventDefault();
      if (!busy) submit();
    }}>
      {pair && <label className="preview-mode">{text('Theme to change')}<select value={draft.side} onChange={(event) => {
        const next = event.currentTarget.value as Mode;
        // 只替換沿用自來源的種子，使用者自訂的保留。
        setDraft({ ...draft, side: next, seed: draft.seed === pair[draft.side].seed ? pair[next].seed : draft.seed });
      }}><option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option></select></label>}
      <fieldset>
        <legend>{text('Action')}</legend>
        {(Object.keys(actionLabels) as RefinementAction['kind'][]).map((kind) => <label key={kind}>
          <input type="radio" name="refinement-action" value={kind} checked={draft.kind === kind} aria-describedby={`refinement-${kind}-help`}
            onChange={() => setDraft({ ...draft, kind })} /> {text(actionLabels[kind])}
          <span id={`refinement-${kind}-help`} className="field-help">{text(actionHelp[kind])}</span>
        </label>)}
      </fieldset>
      <fieldset className="refinement-roles">
        <legend>{text('Roles to change')}</legend>
        {groups.map(([label, members]) => {
          const included = members.filter((role) => roles.includes(role));
          return <div key={label}>
            <label><input type="checkbox" checked={included.length === members.length}
              ref={(input) => { if (input) input.indeterminate = included.length > 0 && included.length < members.length; }}
              onChange={(event) => select(members, event.currentTarget.checked)} /> {text(label)}</label>
            <details className="disclosure" open={repairing || undefined}><summary>{text(label)}{colon}{text('choose roles')} ({included.length}/{members.length})</summary>
              <ul>{members.map((role) => <li key={role}>
                <label><input type="checkbox" aria-label={role} checked={roles.includes(role)} onChange={(event) => select([role], event.currentTarget.checked)} />
                  {' '}<span className="refinement-swatch" aria-hidden="true" style={{ backgroundColor: editing.tokens[role].hex }} /> <code translate="no">{role} {editing.tokens[role].hex}</code></label>
                <label><input type="checkbox" aria-label={`${text('Lock role')} ${role}`} checked={draft.locks.includes(role)}
                  onChange={(event) => setDraft({ ...draft, locks: event.currentTarget.checked ? [...draft.locks, role] : draft.locks.filter((locked) => locked !== role) })} /> {text('Lock role')}</label>
              </li>)}</ul>
            </details>
          </div>;
        })}
      </fieldset>
      {draft.kind === 'adjust' && <div className="sliders">
        {sliders.map(({ key, label, limit, step }) => <label key={key}>{text(label)}
          <input type="range" min={-limit} max={limit} step={step} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.currentTarget.valueAsNumber })} />
          <output>{draft[key] > 0 && '+'}{key === 'temperature' ? `${draft[key]}°` : draft[key].toFixed(3)}</output>
        </label>)}
      </div>}
      {draft.kind !== 'adjust' && <div className="counterpart-fields">
        {draft.kind === 'regenerate' && <>
          <div>
            <label htmlFor="refinement-seed">{text('Seed')}</label>
            <div className="seed-row">
              <input id="refinement-seed" value={draft.seed} required onChange={(event) => setDraft({ ...draft, seed: event.currentTarget.value })} />
              <button type="button" onClick={() => setDraft({ ...draft, seed: crypto.getRandomValues(new Uint32Array(1))[0].toString(16) })}>{text('Randomize')}</button>
            </div>
          </div>
          <label>{text('Results')}<input type="number" min="1" max="32" required value={draft.count || ''}
            onChange={(event) => setDraft({ ...draft, count: event.currentTarget.valueAsNumber })} /></label>
        </>}
        <label>{text('Attempts')}<input type="number" min="1" max="4096" required value={draft.candidates || ''}
          onChange={(event) => setDraft({ ...draft, candidates: event.currentTarget.valueAsNumber })} /></label>
      </div>}
      <p id="refinement-problem" className="field-help counterpart-stale" role="status">{text(problem)}</p>
      <div className="actions">
        {/* 計算中用 aria-disabled 而非 disabled，鍵盤焦點才不會掉到頁首。 */}
        <button type="submit" ref={submitButton} className="primary-button" disabled={Boolean(problem)} aria-disabled={busy} aria-describedby="refinement-problem">{text('Preview changes')}</button>
        {busy && <button type="button" ref={cancelButton} onClick={() => {
          stop();
          setMessage(current ? 'Cancelled. The previous drafts are still shown.' : 'Cancelled.');
        }}>{text('Cancel')}</button>}
      </div>
    </form>
    <p className="message" role="status">{message ? text(message) : summary}</p>
    {failure !== undefined && <p className="error" role="alert">{text('Changes could not be previewed. Review the settings and try again.')}{failure && <> <span lang="en">{failure}</span></>}</p>}
    {stale && <p className="field-help counterpart-stale" role="status">{text('Selection or settings changed. Preview the changes again before adding a draft.')}</p>}
    {report && returned < requested && report.blocked.contrast.length + report.blocked.rules.length > 0
      && <div className="counterpart-shortfall"><FailedChecks contrast={report.blocked.contrast} rules={report.blocked.rules} /></div>}
    {report && report.neutral.length > 0 && <p className="field-help">{text('Near-neutral roles kept their hue and gained no chroma')}{colon}<code translate="no">{report.neutral.join(', ')}</code></p>}
    {report && report.unresolved.length > 0 && <div className="counterpart-shortfall" role="group" aria-label={text('Still failing outside this change')}>
      <p><strong>{text('Still failing outside this change')}</strong></p>
      <p className="field-help">{text('These checks already failed in the source and are not affected by the selected roles.')}</p>
      <ul>{report.unresolved.map(({ mode, rule, foreground, background, state, ratio, required }, index) => <li key={index}>{modeName(mode)} · {rule !== 'contrast' && <><code translate="no">{rule}</code> · </>}
        <code translate="no">{[foreground, background].filter(Boolean).join(' / ')}</code>{state && state !== 'default' && ` (${text(state)})`}
        {ratio !== undefined && ` · ${formatRatio(ratio)}:1${required ? ` < ${required}:1` : ''}`}</li>)}</ul>
    </div>}
    <div className={returned > 0 ? 'counterpart-results' : undefined}>
      {narrow && previewPanel}
      {outcome && returned > 0 && <ol className="counterpart-list" aria-label={text('Drafts')}>
        {outcome.drafts.map((theme, index) => <li key={report!.drafts[index].tokenHash} className="specimen">
          <div className="refinement-changes" aria-hidden="true">{[original, sideOf(theme, side)].map((palette, row) =>
            <span key={row}>{report!.drafts[index].changed.map((role) => swatch(role, palette))}</span>)}</div>
          <label className="compare-choice"><input type="radio" name="refinement-draft" checked={selected === index}
            aria-label={locale === 'zh-TW' ? `預覽草稿 ${index + 1}` : `Preview draft ${index + 1}`}
            onChange={() => { setSelected(index); setShowCurrent(false); }} /> {text('Draft')} {index + 1}</label>
          <SideDifference side={changes[index]} sides={['Before', 'After']} />
          <button type="button" disabled={busy || stale} onClick={() => onConfirm(acceptRefinement(outcome, index + 1, parseRefinementRequest(payload)))}>
            {locale === 'zh-TW' ? `將草稿 ${index + 1} 加入為新候選` : `Add draft ${index + 1} as a new candidate`}</button>
        </li>)}
      </ol>}
      {!narrow && previewPanel}
    </div>
  </section>;
}
