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

const defaultSettings = { seed: '20261205', candidates: 512, count: 12, harmony: 'any' };
const specimenRoles = ['background', 'surface', 'text', 'accent', 'accentSecondary'] as const;
const modes = ['dark', 'light'] as const;
type Candidate = Palette | ThemePair;
type PreviewState = { filter: string; mode: string };
const defaultPreviewState: PreviewState = { filter: '', mode: 'both' };

// 將工作區視為固定中性色樣本桌，候選色只出現在色帶與隔離的預覽文件。
export function App() {
  const [settings, setSettings] = useState(defaultSettings);
  const [locks, setLocks] = useState({ background: '', accent: '' });
  const [palettes, setPalettes] = useState<Candidate[]>([]);
  const [mode, setMode] = useState<ThemeRequest['mode']>('dark');
  const [pairing, setPairing] = useState<ThemePair['strategy']>('paired');
  const [editMode, setEditMode] = useState<Mode>('dark');
  const [compared, setCompared] = useState<number[]>([]);
  const [inspected, setInspected] = useState(0);
  const [runNumber, setRunNumber] = useState(0);
  const [generation, setGeneration] = useState<{ request: ThemeRequest; count: number }>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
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
      previewState.current = { filter: data.filter, mode: data.mode };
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
    worker.current?.terminate();
    const active = new Worker(new URL('./explore.worker.ts', import.meta.url), { type: 'module' });
    worker.current = active;
    active.onmessage = (event: MessageEvent<WorkerResult>) => {
      if (worker.current !== active) return;
      active.terminate();
      worker.current = null;
      setBusy(false);
      if ('error' in event.data) {
        setError(event.data.error);
        setMessage('');
        return;
      }
      const { request: used, result } = event.data;
      const dual = 'pairs' in result;
      const candidates = dual ? result.pairs : result.palettes;
      previewState.current = defaultPreviewState;
      setGeneration({ request: used, count: candidates.length });
      setPalettes(candidates);
      setInspected(0);
      setCompared(candidates.length ? [0] : []);
      setRunNumber((number) => number + 1);
      const warnings = dual
        ? modes.flatMap((mode) => result.diagnostics[mode].warnings.map((warning) => `${mode}: ${warning}`))
        : result.diagnostics.warnings;
      for (const [side, findings] of Object.entries(result.integration?.diagnostics ?? {})) {
        if (findings?.status === 'checked' && findings.failures.length) {
          warnings.push(`${side} project rules: ${findings.failures.slice(0, 4).map(({ id, count }) => `${id} (${count})`).join(', ')}.`);
        }
      }
      setMessage(`${candidates.length} of ${used.count} ${dual ? 'theme pairs' : 'palettes'} found. ${warnings.join(' ')}`.trim());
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
    setPalettes([]);
    setCompared([]);
    setInspected(0);
    setGeneration(undefined);
    previewState.current = defaultPreviewState;
    setMessage('');
    setError('');
  }

  // 匯入只讀本機檔，以實際 token 重算驗證，原檔與匯入方案的來源版本仍可辨識。
  async function importPalette(file?: File) {
    if (!file) return;
    try {
      const value: unknown = JSON.parse(await file.text());
      const palette = value && typeof value === 'object' && 'pairId' in value ? importThemePair(value) : parsePaletteFile(value);
      setPalettes([...palettes, palette]);
      setInspected(palettes.length);
      setCompared([palettes.length]);
      setError('');
      setMessage('Palette imported.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not read that palette file.');
    }
  }

  const activeCandidate = palettes[inspected];
  const request = generation && inspected < generation.count ? generation.request : undefined;
  const activePair = activeCandidate && 'pairId' in activeCandidate ? activeCandidate : undefined;
  const activePalette = activeCandidate && ('pairId' in activeCandidate ? activeCandidate[editMode] : activeCandidate);
  const anchorMatch = activePalette && request?.seed === activePalette.seed && request.anchors?.length
    ? closestAnchor(activePalette.tokens.accent.hex, request.anchors) : undefined;
  const selectedPalettes = compared.map((index) => palettes[index]);
  const summaries = useMemo(() => summarizeCandidates(palettes.slice(0, generation?.count ?? 0)
    .flatMap((palette) => 'pairId' in palette ? [palette.dark, palette.light] : [palette])), [palettes, generation?.count]);
  const project = useMemo(() => integration && palettes.flatMap((candidate) => 'pairId' in candidate ? [candidate.dark, candidate.light] : [candidate])
    .map((palette) => inspectProjectPalette(palette, integration)), [integration, palettes]);
  const activeProject = project?.find(({ id, mode }) => id === activePalette?.id && mode === activePalette.mode);
  const previewOptions = { template, vision, summaries, project };

  // 分享檔固定目前比較項及視覺設定，不把歷史、圖片或引數放進網址。
  function downloadPreview() {
    const url = URL.createObjectURL(new Blob([renderPreview(selectedPalettes, false, undefined, previewOptions)], { type: 'text/html' }));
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
    <div className="shell">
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
        <span>Engine {engineVersion}</span>
      </header>
      <main>
        <div className="title-block">
          <h1>Palette Explorer</h1>
          <p>Generate dark or light themes, compare them in the same layout, and inspect every color pair before choosing.</p>
        </div>
        <div className="workbench">
          <section className="explore" aria-labelledby="explore-title">
            <h2 id="explore-title">Explore</h2>
            <form onSubmit={generate}>
              <label>Theme mode<select value={mode} onChange={(event) => setMode(event.currentTarget.value as ThemeRequest['mode'])}>
                <option value="dark">Dark</option><option value="light">Light</option><option value="both">Both</option>
              </select></label>
              {mode === 'both' && <label>Pairing<select value={pairing} onChange={(event) => setPairing(event.currentTarget.value as ThemePair['strategy'])}>
                <option value="paired">Brand paired</option><option value="independent">Independent</option>
              </select></label>}
              <label htmlFor="seed">Seed</label>
              <div className="seed-row">
                <input id="seed" value={settings.seed} required onChange={(event) => setSettings({ ...settings, seed: event.currentTarget.value })} />
                <button type="button" onClick={() => setSettings({ ...settings, seed: crypto.getRandomValues(new Uint32Array(1))[0].toString(16) })}>Randomize</button>
              </div>
              <div className="numeric">
                <label>Candidates<input type="number" min="1" max="4096" value={settings.candidates || ''} required onChange={(event) => setSettings({ ...settings, candidates: event.currentTarget.valueAsNumber })} /></label>
                <label>Results<input type="number" min="1" max="32" value={settings.count || ''} required onChange={(event) => setSettings({ ...settings, count: event.currentTarget.valueAsNumber })} /></label>
              </div>
              <label>Harmony<select value={settings.harmony} onChange={(event) => setSettings({ ...settings, harmony: event.currentTarget.value })}>
                {harmonySchema.options.map((harmony) => <option key={harmony} value={harmony}>{harmony}</option>)}
              </select></label>
              <fieldset>
                <legend>Lock a color</legend>
                <p>Leave blank to explore freely.</p>
                <label>Background HEX<input value={locks.background} pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?" placeholder="#181818" onChange={(event) => setLocks({ ...locks, background: event.currentTarget.value })} /></label>
                <label>Accent HEX<input value={locks.accent} pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?" placeholder="#a7b8fa" onChange={(event) => setLocks({ ...locks, accent: event.currentTarget.value })} /></label>
              </fieldset>
              <label><input type="checkbox" checked={excludeRejected} onChange={(event) => setExcludeRejected(event.currentTarget.checked)} /> Exclude rejected history</label>
              {anchors.length > 0 && (mode !== 'both' || pairing === 'paired') && <div className="actions">
                <span>{anchors.length} inspiration anchors</span>
                <button type="button" onClick={() => setInspiration({ colors: [] })}>Remove anchors</button>
              </div>}
              {attribution && <p className="metadata">Applied dataset: Source: {attribution.source} · License: {attribution.license}</p>}
              <div className="actions">
                <button type="submit" className="primary-button" disabled={busy}>Generate</button>
                {busy && <button type="button" onClick={cancel}>Cancel</button>}
                <button type="button" onClick={reset}>Reset</button>
              </div>
            </form>
            <label className="import">Import palette JSON<input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => {
              void importPalette(event.currentTarget.files?.[0]);
              event.currentTarget.value = '';
            }} /></label>
            <LocalJson id="project-settings" label="Project settings JSON" disabled={busy} parse={parseIntegrationProfile} onChange={setIntegration} />
            <p className="metadata" role="status">{integration ? `Project settings loaded: ${Object.keys(integration.modes).join(', ')}.` : 'No project settings loaded.'}</p>
            {integration && <button type="button" disabled={busy} onClick={() => setIntegration(undefined)}>Remove project settings</button>}
          </section>
          <section className="compare-section" aria-labelledby="compare-title">
            <div className="section-heading">
              <h2 id="compare-title">Compare</h2><p>Select up to four candidates.</p>
            </div>
            <p className="message" role="status">{message}</p>
            {error && <p className="error" role="alert">{error}</p>}
            {palettes.length === 0 ? (
              <div className="empty"><h3>No palettes to compare</h3><p>Generate a set or import a palette JSON file.</p></div>
            ) : (
              <>
                <div className="actions">
                  <label>Preview template<select value={template} onChange={(event) => setTemplate(event.currentTarget.value as PreviewTemplate)}>
                    {Object.entries(previewTemplates).map(([id, data]) => <option key={id} value={id}>{data.label}</option>)}
                  </select></label>
                  <label>Color vision<select value={vision} onChange={(event) => setVision(event.currentTarget.value as VisionMode)}>
                    {visionModes.map((mode) => <option key={mode} value={mode}>{mode === 'original' ? 'Original' : mode}</option>)}
                  </select></label>
                  <button type="button" onClick={downloadPreview} disabled={selectedPalettes.length === 0}>Download preview HTML</button>
                </div>
                {vision !== 'original' && <p>Simulation is not diagnostic and does not guarantee that chart colors are distinguishable. Contrast reports use the original colors.</p>}
                <div className="specimens">
                  {palettes.map((candidate, index) => {
                    const pair = 'pairId' in candidate;
                    const samples = pair ? [candidate.dark, candidate.light] : [candidate];
                    const caption = `${pair ? 'Theme pair' : 'Palette'} ${index + 1}`;
                    return (
                      <div className="specimen" key={index}>
                        <button type="button" aria-label={`Inspect ${caption.toLowerCase()}`} aria-pressed={index === inspected} onClick={() => setInspected(index)}>
                          {samples.map((palette) => (
                            <span className="ribbon" key={palette.mode} aria-hidden="true">
                              {specimenRoles.map((role) => (
                                <span key={role} style={{ '--swatch': palette.tokens[role].hex } as CSSProperties} />
                              ))}
                            </span>
                          ))}
                          <span className="specimen-caption">{caption}</span>
                        </button>
                        <span className="specimen-result">{samples.every((palette) => palette.contrast.every((pair) => pair.pass)) ? 'Pass' : 'Needs review'}</span>
                        <label className="compare-choice"><input
                          type="checkbox" aria-label={`Compare candidate ${index + 1}`}
                          checked={compared.includes(index)}
                          disabled={!compared.includes(index) && compared.length === 4}
                          onChange={(event) => setCompared(event.currentTarget.checked
                            ? [...compared, index].sort((a, b) => a - b)
                            : compared.filter((item) => item !== index))}
                        /> Compare</label>
                      </div>
                    );
                  })}
                </div>
                {distances.map((values, index) => values.length > 0 && <p key={modes[index]} className="distance">Minimum selected distance ({modes[index]}): <strong>{Math.min(...values).toFixed(3)}</strong></p>)}
                {selectedPalettes.length > 0 && <div className="previews">
                  <iframe ref={preview} onLoad={() => preview.current?.contentWindow?.postMessage({
                    type: 'palette-restore-preview', ...previewState.current,
                  }, '*')} title={selectedPalettes.length === 1
                    ? `${'pairId' in selectedPalettes[0] ? 'Theme pair' : 'Palette'} ${compared[0] + 1} fixed preview`
                    : 'Fixed comparison preview'}
                  sandbox="allow-scripts allow-forms" srcDoc={renderPreview(selectedPalettes, true, undefined, previewOptions)} />
                </div>}
              </>
            )}
          </section>
        </div>
        {activePair && <label className="preview-mode">Inspect theme
          <select value={editMode} onChange={(event) => setEditMode(event.currentTarget.value as Mode)}>
            <option value="dark">Dark</option><option value="light">Light</option>
          </select>
        </label>}
        {anchorMatch && <p>Accent distance to <code>{anchorMatch.anchor}</code>: {anchorMatch.distance.toFixed(3)} ΔOK</p>}
        {activePalette && <Inspector
          key={`${runNumber}:${inspected}:${activePalette.mode}`}
          palette={activePalette}
          pair={activePair}
          project={activeProject}
          requestJson={request && (request.seed === activePalette.seed || (activePair?.strategy === 'independent' && `${request.seed}:${editMode}` === activePalette.seed)) ? canonicalJson(request) : undefined}
          onEdit={(tokens) => {
            const edited = buildPalette({ ...activePalette, strategy: 'manual' }, tokens);
            setPalettes(palettes.map((palette, index) => {
              if (index !== inspected) return palette;
              if (!('pairId' in palette)) return edited;
              return updateThemePair(palette, editMode === 'dark' ? edited : palette.dark, editMode === 'light' ? edited : palette.light);
            }));
          }}
        />}
        {activePalette && <ProjectMapping palette={activePalette} integration={integration} />}
        <HistoryPanel active={activeCandidate} history={history} busy={busy} onHistory={setHistory} onOpen={(theme) => {
          const restored = 'pairId' in theme
            ? updateThemePair(theme, restorePalette(theme.dark), restorePalette(theme.light))
            : restorePalette(theme);
          setPalettes([...palettes, restored]);
          setInspected(palettes.length);
          setCompared([palettes.length]);
        }} />
        <Inspiration seed={settings.seed} available={mode !== 'both' || pairing === 'paired'}
          onUse={(colors) => setInspiration({ colors })} />
        <ColorDataset available={mode !== 'both' || pairing === 'paired'}
          onUse={(colors, attribution) => setInspiration({ colors, attribution })} />
      </main>
      <footer>Local color exploration. Contrast figures apply to tested color pairs, not the entire site.</footer>
    </div>
  );
}
