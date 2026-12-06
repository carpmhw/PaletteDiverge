import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { buildPalette, canonicalJson, closestAnchor, distance, engineVersion, importPalette as parsePaletteFile, importThemePair, inspectProjectPalette, rejectedFingerprints, restorePalette, summarizeCandidates, updateThemePair, visionModes } from '@palettediverge/color-engine';
import type { VisionMode } from '@palettediverge/color-engine';
import { harmonySchema, parseIntegrationProfile } from '@palettediverge/palette-schema';
import type { History, IntegrationProfile, Mode, Palette, ThemePair, ThemeRequest } from '@palettediverge/palette-schema';
import { previewTemplates, renderPreview } from '@palettediverge/preview-components';
import type { PreviewTemplate } from '@palettediverge/preview-components';
import { Inspector } from './inspector.tsx';
import { accessHistory, HistoryPanel } from './history.tsx';
import { Inspiration } from './inspiration.tsx';
import { ColorDataset } from './color-dataset.tsx';
import type { Attribution } from './color-dataset.tsx';
import type { WorkerResult } from './explore.worker.ts';
import { LocalJson } from './local-json.tsx';
import { ProjectMapping } from './project-mapping.tsx';
import { ExplorerLanguage, explorerText, saveExplorerLocale, storedExplorerLocale } from './locale.ts';
import type { ExplorerLocale } from './locale.ts';

const defaultSettings = { seed: '20261205', candidates: 512, count: 12, harmony: 'any' };
const specimenRoles = ['background', 'surface', 'text', 'accent', 'accentSecondary'] as const;
const modes = ['dark', 'light'] as const;
type Candidate = Palette | ThemePair;
type WorkspaceView = 'palettes' | 'preview' | 'compare' | 'inspect';
type PreviewState = { filter: string; mode: string };
const defaultPreviewState: PreviewState = { filter: '', mode: 'both' };

// 將工作區視為固定中性色樣本桌，候選色只出現在色帶與隔離的預覽文件。
export function App() {
  const [settings, setSettings] = useState(defaultSettings);
  const [locks, setLocks] = useState({ background: '', accent: '' });
  const [{ palettes, inspected }, setCandidates] = useState<{ palettes: Candidate[]; inspected: number }>({ palettes: [], inspected: 0 });
  const [mode, setMode] = useState<ThemeRequest['mode']>('dark');
  const [pairing, setPairing] = useState<ThemePair['strategy']>('paired');
  const [editMode, setEditMode] = useState<Mode>('dark');
  const [compared, setCompared] = useState<number[]>([]);
  const [view, setView] = useState<WorkspaceView>('preview');
  const [runNumber, setRunNumber] = useState(0);
  const [generation, setGeneration] = useState<{ request: ThemeRequest; count: number; warnings: string[] }>();
  const [locale, setLocale] = useState(storedExplorerLocale);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [errorDetails, setErrorDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<History>({ schemaVersion: 1, entries: [] });
  const [excludeRejected, setExcludeRejected] = useState(false);
  const [template, setTemplate] = useState<PreviewTemplate>('dashboard');
  const [vision, setVision] = useState<VisionMode>('original');
  const [integration, setIntegration] = useState<IntegrationProfile>();
  const [{ colors: anchors, attribution }, setInspiration] = useState<{ colors: string[]; attribution?: Attribution }>({ colors: [] });
  const worker = useRef<Worker | null>(null);
  const preview = useRef<HTMLIFrameElement>(null);
  const previewState = useRef(defaultPreviewState);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const specimens = useRef<HTMLDivElement>(null);
  const listOffset = useRef(0);
  const focusPreview = useRef(false);
  const importEpoch = useRef(0);

  // 以當前語言即時呈現，避免切換語言時重新產生色票。
  const text = (message: string) => explorerText(locale, message);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = `${explorerText(locale, 'Palette Explorer')} · PaletteDiverge`;
  }, [locale]);

  useEffect(() => {
    // 窄畫面隱藏色票清單時，把焦點交給新區域；返回時還原清單位置。
    if (view === 'preview' && focusPreview.current) {
      focusPreview.current = false;
      previewHeading.current?.focus();
    }
  }, [view, inspected, palettes.length]);

  useEffect(() => {
    // CSS 隱藏清單後，回到同一批色票再還原原先的位置。
    if (view === 'palettes' && specimens.current) specimens.current.scrollTop = listOffset.current;
  }, [view]);

  // 色票選取只改變操作對象，不改動使用者已勾選的比較集合。
  function openPreview(index: number) {
    focusPreview.current = view !== 'preview' && matchMedia('(max-width: 48rem)').matches;
    setCandidates((current) => ({ ...current, inspected: index }));
    setView('preview');
  }

  // 讀檔可能晚於生成回覆，要和目前清單一起更新索引，不能使用讀檔前的清單。
  function appendCandidate(candidate: Candidate) {
    focusPreview.current = true;
    setCandidates((current) => ({ palettes: [...current.palettes, candidate], inspected: current.palettes.length }));
    setView('preview');
  }

  useEffect(() => {
    // 離開頁面時終止計算，已取消的回覆無法覆蓋新的結果。
    return () => worker.current?.terminate();
  }, []);

  useEffect(() => {
    // 只接受本頁預覽 iframe 的狀態，色覺或模板重繪時可以還原範例欄位。
    const rememberPreview = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (event.source !== preview.current?.contentWindow || !data || typeof data !== 'object'
        || !('type' in data) || data.type !== 'palette-preview-state'
        || !('filter' in data) || typeof data.filter !== 'string'
        || !('mode' in data) || typeof data.mode !== 'string') return;
      previewState.current = { filter: data.filter, mode: preview.current?.dataset.paired === 'true' ? data.mode : previewState.current.mode };
    };
    window.addEventListener('message', rememberPreview);
    return () => window.removeEventListener('message', rememberPreview);
  }, []);

  // 生成時保留上一輪結果，只有目前的 Worker 能替換正在看的候選。
  async function generate(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('Generating palettes…');
    setError('');
    setErrorDetails('');
    worker.current?.terminate();
    const active = new Worker(new URL('./explore.worker.ts', import.meta.url), { type: 'module' });
    worker.current = active;
    active.onmessage = (event: MessageEvent<WorkerResult>) => {
      if (worker.current !== active) return;
      active.terminate();
      worker.current = null;
      setBusy(false);
      if ('error' in event.data) {
        setError('Generation failed. Review the current settings.');
        setErrorDetails(event.data.error);
        setMessage('');
        return;
      }
      const { request: used, result } = event.data;
      const dual = 'pairs' in result;
      const candidates = dual ? result.pairs : result.palettes;
      previewState.current = defaultPreviewState;
      setCandidates({ palettes: candidates, inspected: 0 });
      setCompared([]);
      listOffset.current = 0;
      if (specimens.current) specimens.current.scrollTop = 0;
      setView('preview');
      setRunNumber((number) => number + 1);
      const warnings = dual
        ? modes.flatMap((mode) => result.diagnostics[mode].warnings.map((warning) => `${mode}: ${warning}`))
        : result.diagnostics.warnings;
      for (const [side, findings] of Object.entries(result.integration?.diagnostics ?? {})) {
        if (findings?.status === 'checked' && findings.failures.length) {
          warnings.push(`${side} project rules: ${findings.failures.slice(0, 4).map(({ id, count }) => `${id} (${count})`).join(', ')}.`);
        }
      }
      setGeneration({ request: used, count: candidates.length, warnings });
      setMessage('');
    };
    active.onerror = () => {
      if (worker.current !== active) return;
      active.terminate();
      worker.current = null;
      setBusy(false);
      setMessage('');
      setError('The generation worker could not run. Reload and try again.');
    };
    let excluded;
    if (excludeRejected) {
      try {
        const current = await accessHistory();
        if (worker.current !== active) return;
        setHistory(current);
        excluded = rejectedFingerprints(current);
      } catch {
        if (worker.current !== active) return;
        active.terminate();
        worker.current = null;
        setBusy(false);
        setMessage('');
        setError('Local history could not be read. Try again or turn off history exclusions.');
        return;
      }
    }
    active.postMessage({
      schemaVersion: 1, mode, ...settings, ...(mode === 'both' && { pairing }),
      ...(excluded && { exclude: excluded }),
      ...(anchors.length && (mode !== 'both' || pairing === 'paired') && { anchors }),
      ...(integration && { integration }),
      locks: locks.background || locks.accent
        ? { ...(locks.background && { background: locks.background }), ...(locks.accent && { accent: locks.accent }) }
        : undefined,
    });
  }

  // 終止而非忽略計算，讓大批候選不會在取消後持續佔用 CPU。
  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
    setMessage('Cancelled. Previous palettes are still available.');
  }

  // 還原探索設定和呈現狀態；新結果須由使用者再次生成。
  function reset() {
    if (worker.current) cancel();
    setSettings(defaultSettings);
    setMode('dark');
    setPairing('paired');
    setEditMode('dark');
    setExcludeRejected(false);
    setTemplate('dashboard');
    setVision('original');
    setIntegration(undefined);
    setInspiration({ colors: [] });
    setLocks({ background: '', accent: '' });
    importEpoch.current += 1;
    setCandidates({ palettes: [], inspected: 0 });
    setCompared([]);
    listOffset.current = 0;
    setView('preview');
    setGeneration(undefined);
    previewState.current = defaultPreviewState;
    setMessage('');
    setError('');
    setErrorDetails('');
  }

  // 匯入只讀本機檔，以實際 token 重算驗證，原檔與匯入方案的來源版本仍可辨識。
  async function importPalette(file?: File) {
    if (!file) return;
    const epoch = importEpoch.current;
    try {
      const source = await file.text();
      if (epoch !== importEpoch.current) return;
      const value: unknown = JSON.parse(source);
      const palette = value && typeof value === 'object' && 'pairId' in value ? importThemePair(value) : parsePaletteFile(value);
      appendCandidate(palette);
      setError('');
      setErrorDetails('');
      setMessage('Palette imported.');
    } catch (failure) {
      if (epoch !== importEpoch.current) return;
      setError('Could not read that palette file.');
      setErrorDetails(failure instanceof Error ? failure.message : '');
    }
  }

  const activeCandidate = palettes[inspected];
  const request = generation && inspected < generation.count ? generation.request : undefined;
  const activePair = activeCandidate && 'pairId' in activeCandidate ? activeCandidate : undefined;
  const activePalette = activeCandidate && ('pairId' in activeCandidate ? activeCandidate[editMode] : activeCandidate);
  const anchorMatch = activePalette && request?.seed === activePalette.seed && request.anchors?.length
    ? closestAnchor(activePalette.tokens.accent.hex, request.anchors) : undefined;
  const selectedPalettes = compared.map((index) => palettes[index]);
  const visiblePalettes = view === 'compare' ? selectedPalettes : activeCandidate ? [activeCandidate] : [];
  const previewIncludesPair = visiblePalettes.some((candidate) => 'pairId' in candidate);
  const summaries = useMemo(() => summarizeCandidates(palettes.slice(0, generation?.count ?? 0)
    .flatMap((palette) => 'pairId' in palette ? [palette.dark, palette.light] : [palette]), locale), [palettes, generation?.count, locale]);
  const project = useMemo(() => integration && palettes.flatMap((candidate) => 'pairId' in candidate ? [candidate.dark, candidate.light] : [candidate])
    .map((palette) => inspectProjectPalette(palette, integration)), [integration, palettes]);
  const activeProject = project?.find(({ id, mode }) => id === activePalette?.id && mode === activePalette.mode);
  const previewOptions = { template, vision, project };
  const generatedMessage = generation && (locale === 'zh-TW'
    ? `找到 ${generation.count}／${generation.request.count} 組${generation.request.mode === 'both' ? '主題配對' : '色票'}。`
    : `${generation.count} of ${generation.request.count} ${generation.request.mode === 'both' ? 'theme pairs' : 'palettes'} found.`);
  const status = message ? text(message) : error ? '' : [generatedMessage, locale === 'en' && generation?.warnings.join(' ')].filter(Boolean).join(' ');

  // 分享檔與目前檢視使用相同候選集，避免誤匯出其他已勾選的色票。
  function downloadPreview() {
    const url = URL.createObjectURL(new Blob([renderPreview(visiblePalettes, false, undefined, { ...previewOptions, summaries })], { type: 'text/html' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `palette-${template}.html`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const distances = modes.map((mode) => {
    const samples = selectedPalettes.flatMap((candidate) => 'pairId' in candidate ? [candidate[mode]] : candidate.mode === mode ? [candidate] : []);
    return samples.flatMap((palette, index) => samples.slice(index + 1).map((other) => distance(palette.fingerprint, other.fingerprint)));
  });

  return (
    <ExplorerLanguage.Provider value={locale}><div className="shell">
      <header className="site-header">
        {/* 介面固定淺色，頁首圖示只用淺色版；深淺切換只做在 favicon.svg。 */}
        <strong>
          <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden="true" focusable="false">
            <g stroke="#202022" strokeWidth="2.2" strokeLinecap="round">
              <line x1="8" y1="24" x2="8" y2="8" /><line x1="8" y1="24" x2="19.3" y2="12.7" /><line x1="8" y1="24" x2="24" y2="24" />
            </g>
            <circle cx="8" cy="24" r="2.6" fill="#202022" />
            <circle cx="8" cy="8" r="4.6" fill="#3b6ea5" />
            <circle cx="19.3" cy="12.7" r="4.6" fill="#d9893b" />
            <circle cx="24" cy="24" r="4.6" fill="#3f8f6b" />
          </svg>
          PaletteDiverge
        </strong>
         <div className="header-tools">
           <span>{text('Engine')} {engineVersion}</span>
           <label><span className="sr-only">{text('Language')}</span>
             <select value={locale} onChange={(event) => {
               const next = event.currentTarget.value as ExplorerLocale;
               setLocale(next);
               saveExplorerLocale(next);
             }}>
               <option value="en" lang="en">English</option><option value="zh-TW" lang="zh-TW">繁體中文</option>
             </select>
           </label>
         </div>
      </header>
      <main>
        <div className="title-block">
           <h1>{text('Palette Explorer')}</h1>
           <p>{text('Generate dark or light themes, compare them in the same layout, and inspect every color pair before choosing.')}</p>
        </div>
        <div className="workbench">
          <section className="explore" aria-labelledby="explore-title">
            <h2 id="explore-title">{text('Explore')}</h2>
            <form onSubmit={generate}>
              <div className="generation-fields">
               <label>{text('Theme mode')}<select value={mode} onChange={(event) => setMode(event.currentTarget.value as ThemeRequest['mode'])}>
                 <option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option><option value="both">{text('Both')}</option>
              </select></label>
               {mode === 'both' && <div><label>{text('Pairing')}<select aria-describedby="pairing-help" value={pairing} onChange={(event) => setPairing(event.currentTarget.value as ThemePair['strategy'])}>
                 <option value="paired">{text('Brand paired')}</option><option value="independent">{text('Independent')}</option>
               </select></label><p id="pairing-help" className="field-help">{text('Paired themes share a brand direction. Independent themes are generated separately.')}</p></div>}
               <div>
                 <label htmlFor="seed">{text('Seed')}</label>
                 <div className="seed-row">
                   <input id="seed" aria-describedby="seed-help" value={settings.seed} required onChange={(event) => setSettings({ ...settings, seed: event.currentTarget.value })} />
                   <button type="button" onClick={() => setSettings({ ...settings, seed: crypto.getRandomValues(new Uint32Array(1))[0].toString(16) })}>{text('Randomize')}</button>
                 </div>
                 <p id="seed-help" className="field-help">{text('Reuse a seed with the same settings to reproduce a run.')}</p>
               </div>
               <div>
                 <div className="numeric">
                   <label>{text('Candidates')}<input aria-describedby="budget-help" type="number" min="1" max="4096" value={settings.candidates || ''} required onChange={(event) => setSettings({ ...settings, candidates: event.currentTarget.valueAsNumber })} /></label>
                   <label>{text('Results')}<input aria-describedby="budget-help" type="number" min="1" max="32" value={settings.count || ''} required onChange={(event) => setSettings({ ...settings, count: event.currentTarget.valueAsNumber })} /></label>
                 </div>
                 <p id="budget-help" className="field-help">{text('Candidates are attempts; results are the maximum number of palettes shown.')}</p>
               </div>
               <div><label>{text('Harmony')}<select aria-describedby="harmony-help" value={settings.harmony} onChange={(event) => setSettings({ ...settings, harmony: event.currentTarget.value })}>
                 {harmonySchema.options.map((harmony) => <option key={harmony} value={harmony}>{text(harmony)}</option>)}
               </select></label><p id="harmony-help" className="field-help">{text('Changes the hue relationship between accent colors.')}</p></div>
                <div className="actions generation-actions">
                  <button type="submit" className="primary-button" disabled={busy}>{text('Generate')}</button>
                  {busy && <button type="button" onClick={cancel}>{text('Cancel')}</button>}
                  <button type="button" onClick={reset}>{text('Reset')}</button>
                </div>
              </div>
               <details className="generation-advanced disclosure" onInvalid={(event) => { event.currentTarget.open = true; }}>
                 <summary>{text('Advanced generation')}{(locks.background || locks.accent || excludeRejected) && ` · ${text('Active')}`}</summary>
                 <fieldset>
                   <legend>{text('Lock a color')}</legend>
                   <p>{text('Locked colors stay fixed. Leave them blank to let the generator choose.')}</p>
                   <label>{text('Background HEX')}<input value={locks.background} pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?" placeholder="#181818" onChange={(event) => setLocks({ ...locks, background: event.currentTarget.value })} /></label>
                   <label>{text('Accent HEX')}<input value={locks.accent} pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?" placeholder="#a7b8fa" onChange={(event) => setLocks({ ...locks, accent: event.currentTarget.value })} /></label>
                 </fieldset>
                 <label><input type="checkbox" checked={excludeRejected} onChange={(event) => setExcludeRejected(event.currentTarget.checked)} /> {text('Exclude rejected history')}</label>
               </details>
              {anchors.length > 0 && (mode !== 'both' || pairing === 'paired') && <div className="actions">
                 <span>{anchors.length} {text('inspiration anchors')}</span>
                 <button type="button" onClick={() => setInspiration({ colors: [] })}>{text('Remove anchors')}</button>
              </div>}
               {attribution && <p className="metadata">{text('Applied dataset:')} {text('Source:')} {attribution.source} · {text('License:')} {attribution.license}</p>}
            </form>
             <label className="import">{text('Import palette JSON')}<input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => {
              void importPalette(event.currentTarget.files?.[0]);
              event.currentTarget.value = '';
            }} /></label>
             <details className="disclosure">
             <summary>{text('Project settings')}{integration && ` · ${text('Active')}`}</summary>
             <p className="field-help">{text('A local profile adds project contrast or color rules to generation and validation.')}</p>
             <LocalJson id="project-settings" label={text('Project settings JSON')} disabled={busy} parse={parseIntegrationProfile} onChange={setIntegration} />
             <p className="metadata" role="status">{integration ? (locale === 'zh-TW'
               ? `已載入專案設定：${modes.filter((side) => integration.modes[side]).map((side) => text(side === 'dark' ? 'Dark' : 'Light')).join('、')}。`
               : `Project settings loaded: ${Object.keys(integration.modes).join(', ')}.`) : text('No project settings loaded.')}</p>
             {integration && <button type="button" disabled={busy} onClick={() => setIntegration(undefined)}>{text('Remove project settings')}</button>}
             </details>
          </section>
          <section className="compare-section" aria-labelledby="compare-title">
            <div className="section-heading">
              <h2 id="compare-title">{text('Workspace')}</h2>
              {palettes.length > 0 && <div className="workspace-controls actions" role="group" aria-label={text('Workspace view')}>
                <button className="show-palettes" type="button" aria-pressed={view === 'palettes'} onClick={() => setView('palettes')}>{text('Palettes')}</button>
                <button type="button" aria-pressed={view === 'preview'} onClick={() => setView('preview')}>{text('Preview')}</button>
                <button type="button" aria-pressed={view === 'compare'} onClick={() => setView('compare')}>{text('Compare selected')} ({compared.length})</button>
                <button type="button" aria-pressed={view === 'inspect'} onClick={() => setView('inspect')}>{text('Inspect')}</button>
              </div>}
            </div>
            <p className="message" role="status">{status}</p>
            {error && <p className="error" role="alert">{text(error)} {locale === 'en' && errorDetails}</p>}
            {locale === 'zh-TW' && (errorDetails || (!message && !error && Boolean(generation?.warnings.length))) &&
              <details className="disclosure"><summary>{text('Technical details')}</summary>
                <p lang="en">{errorDetails || generation?.warnings.join(' ')}</p>
              </details>}
            {palettes.length === 0 ? (
              <div className="empty"><h3>{text('No palettes to compare')}</h3><p>{text('Generate a set or import a palette JSON file.')}</p></div>
            ) : (
              <div className="candidate-workspace" data-view={view}>
                <div className="candidate-list">
                  <p className="metadata">{text('Pick a palette to preview it. Check up to four to compare.')}</p>
                  <div className="specimens" ref={specimens} onScroll={(event) => { listOffset.current = event.currentTarget.scrollTop; }}>
                  {palettes.map((candidate, index) => {
                    const pair = 'pairId' in candidate;
                    const samples = pair ? [candidate.dark, candidate.light] : [candidate];
                     const caption = `${text(pair ? 'Theme pair' : 'Palette')} ${index + 1}`;
                    return (
                      <div className="specimen" key={index}>
                        <button type="button" aria-label={locale === 'zh-TW' ? `預覽${caption}` : `Preview ${caption.toLowerCase()}`} aria-pressed={index === inspected} onClick={() => openPreview(index)}>
                          {samples.map((palette) => (
                            <span className="ribbon" key={palette.mode} aria-hidden="true">
                              {specimenRoles.map((role) => (
                                <span key={role} style={{ '--swatch': palette.tokens[role].hex } as CSSProperties} />
                              ))}
                            </span>
                          ))}
                          <span className="specimen-caption">{caption}</span>
                        </button>
                        <span className="specimen-result">{text(samples.every((palette) => palette.contrast.every((pair) => pair.pass)) ? 'Pass' : 'Needs review')}</span>
                        <label className="compare-choice"><input
                          type="checkbox" aria-label={locale === 'zh-TW' ? `比較候選 ${index + 1}` : `Compare candidate ${index + 1}`}
                          checked={compared.includes(index)}
                          disabled={!compared.includes(index) && compared.length === 4}
                          onChange={(event) => setCompared(event.currentTarget.checked
                            ? [...compared, index].sort((a, b) => a - b)
                            : compared.filter((item) => item !== index))}
                        /> {text('Compare')}</label>
                      </div>
                    );
                  })}
                  </div>
                </div>
                <div className="workspace-panel">
                  <div hidden={view === 'inspect'}>
                    <h3 ref={previewHeading} tabIndex={-1}>{text(view === 'compare' ? 'Comparison' : 'Preview')}</h3>
                    {view !== 'compare' && activeCandidate && <p className="metadata">{locale === 'zh-TW' ? '正在預覽' : 'Previewing'} {text(activePair ? 'Theme pair' : 'Palette')} {inspected + 1}</p>}
                    <div className="actions">
                      <label>{text('Preview template')}<select value={template} onChange={(event) => setTemplate(event.currentTarget.value as PreviewTemplate)}>
                        {Object.entries(previewTemplates).map(([id, data]) => <option key={id} value={id}>{locale === 'zh-TW' ? text(id) : data.label}</option>)}
                      </select></label>
                      <label>{text('Color vision')}<select aria-describedby="vision-help" value={vision} onChange={(event) => setVision(event.currentTarget.value as VisionMode)}>
                        {visionModes.map((mode) => <option key={mode} value={mode}>{text(mode === 'original' ? 'Original' : mode)}</option>)}
                      </select></label>
                      <button type="button" onClick={downloadPreview} disabled={visiblePalettes.length === 0}>{text('Download preview HTML')}</button>
                    </div>
                    <p id="vision-help" className="field-help">{text(vision === 'original'
                      ? 'Color vision simulates different ways of seeing colors; contrast reports use the original colors.'
                      : 'Simulation is not diagnostic and does not guarantee that chart colors are distinguishable. Contrast reports use the original colors.')}</p>
                    {view === 'compare' && distances.map((values, index) => values.length > 0 && <p key={modes[index]} className="distance">{text('Minimum selected distance')} ({locale === 'en' ? modes[index] : text(index === 0 ? 'Dark' : 'Light')}): <strong>{Math.min(...values).toFixed(3)}</strong></p>)}
                    {visiblePalettes.flatMap((candidate, index) => {
                      const pair = 'pairId' in candidate;
                      const number = (view === 'compare' ? compared[index] : inspected) + 1;
                      return (pair ? [candidate.dark, candidate.light] : [candidate]).map((palette) => {
                        const summary = summaries.find(({ id, mode }) => id === palette.id && mode === palette.mode);
                        return summary && <p className="metadata preview-summary" key={`${number}:${palette.mode}`}>
                          {text(pair ? 'Theme pair' : 'Palette')} {number}{pair && ` · ${text(palette.mode === 'dark' ? 'Dark' : 'Light')}`}: {summary.label}
                          {summary.nearest && ` · ${text('Nearest distance')} ${summary.nearest.distance.toFixed(3)}`}
                        </p>;
                      });
                    })}
                    {visiblePalettes.length > 0 ? <div className="previews"
                      role={view === 'compare' ? 'region' : undefined}
                      aria-label={view === 'compare' ? text('Fixed comparison preview') : undefined}
                      tabIndex={view === 'compare' ? 0 : undefined}
                      style={view === 'compare' && visiblePalettes.length > 1
                        ? { '--comparison-width': `${visiblePalettes.length * 30 + 1}rem` } as CSSProperties : undefined}>
                      <iframe ref={preview} data-paired={previewIncludesPair} onLoad={() => preview.current?.contentWindow?.postMessage({
                        type: 'palette-restore-preview', ...previewState.current,
                      }, '*')} title={view === 'compare' ? text('Fixed comparison preview')
                        : locale === 'zh-TW' ? `${text(activePair ? 'Theme pair' : 'Palette')} ${inspected + 1} 預覽`
                          : `${activePair ? 'Theme pair' : 'Palette'} ${inspected + 1} fixed preview`}
                      sandbox="allow-scripts allow-forms" srcDoc={renderPreview(visiblePalettes, true, undefined, previewOptions)} />
                    </div> : <p className="empty">{text('Check palettes in the list to add them to the comparison.')}</p>}
                  </div>
                  <div hidden={view !== 'inspect'}>
                    {activePair && <label className="preview-mode">{text('Inspect theme')}
                      <select value={editMode} onChange={(event) => setEditMode(event.currentTarget.value as Mode)}>
                        <option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option>
                      </select>
                    </label>}
                    {anchorMatch && <p className="metadata">{locale === 'zh-TW' ? '主色與參考色的距離' : 'Accent distance to'} <code>{anchorMatch.anchor}</code>: {anchorMatch.distance.toFixed(3)} ΔOK</p>}
                    {activePalette && <Inspector
                      key={`${runNumber}:${inspected}:${activePalette.mode}`}
                      palette={activePalette}
                      pair={activePair}
                      project={activeProject}
                      requestJson={request && (request.seed === activePalette.seed || (activePair?.strategy === 'independent' && `${request.seed}:${editMode}` === activePalette.seed)) ? canonicalJson(request) : undefined}
                      onEdit={(tokens) => {
                        const edited = buildPalette({ ...activePalette, strategy: 'manual' }, tokens);
                        setCandidates((current) => ({
                          ...current,
                          palettes: current.palettes.map((palette, index) => {
                            if (index !== inspected) return palette;
                            if (!('pairId' in palette)) return edited;
                            return updateThemePair(palette, editMode === 'dark' ? edited : palette.dark, editMode === 'light' ? edited : palette.light);
                          }),
                        }));
                      }}
                    />}
                    {activePalette && <ProjectMapping palette={activePalette} integration={integration} />}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
        <details className="disclosure">
          <summary>{text('History tools')}</summary>
          <HistoryPanel active={activeCandidate} history={history} busy={busy} onHistory={setHistory} onOpen={(theme) => {
            const restored = 'pairId' in theme
              ? updateThemePair(theme, restorePalette(theme.dark), restorePalette(theme.light))
              : restorePalette(theme);
            appendCandidate(restored);
          }} />
        </details>
        <details className="disclosure">
          <summary>{text('Image tools')}{anchors.length > 0 && !attribution && ` · ${text('Active')}`}</summary>
          <Inspiration seed={settings.seed} available={mode !== 'both' || pairing === 'paired'}
            onUse={(colors) => setInspiration({ colors })} />
        </details>
        <details className="disclosure">
          <summary>{text('Dataset tools')}{attribution && ` · ${text('Active')}`}</summary>
          <ColorDataset available={mode !== 'both' || pairing === 'paired'}
            onUse={(colors, attribution) => setInspiration({ colors, attribution })} />
        </details>
      </main>
      <footer>{text('Local color exploration. Contrast figures apply to tested color pairs, not the entire site.')}</footer>
    </div></ExplorerLanguage.Provider>
  );
}
