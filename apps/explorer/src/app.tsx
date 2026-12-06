import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { buildPalette, canonicalJson, distance, engineVersion, importPalette as parsePaletteFile, importThemePair, updateThemePair } from '@palettediverge/color-engine';
import { harmonySchema } from '@palettediverge/palette-schema';
import type { Mode, Palette, ThemePair, ThemeRequest } from '@palettediverge/palette-schema';
import { renderPreview } from '@palettediverge/preview-components';
import { Inspector } from './inspector.tsx';
import type { WorkerResult } from './explore.worker.ts';

const defaultSettings = { seed: '20261205', candidates: 512, count: 12, harmony: 'any' };
const specimenRoles = ['background', 'surface', 'text', 'accent', 'accentSecondary'] as const;
const modes = ['dark', 'light'] as const;
type Candidate = Palette | ThemePair;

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
  const [request, setRequest] = useState<ThemeRequest>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const worker = useRef<Worker | null>(null);

  useEffect(() => {
    // 離開頁面時終止計算，已取消的回覆無法覆蓋新的結果。
    return () => worker.current?.terminate();
  }, []);

  // 生成時保留上一輪結果，只有目前的 Worker 能替換正在看的候選。
  function generate(event: FormEvent) {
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
      setRequest(used);
      const dual = 'pairs' in result;
      const candidates = dual ? result.pairs : result.palettes;
      setPalettes(candidates);
      setInspected(0);
      setCompared(candidates.length ? [0] : []);
      setRunNumber((number) => number + 1);
      const warnings = dual
        ? modes.flatMap((mode) => result.diagnostics[mode].warnings.map((warning) => `${mode}: ${warning}`))
        : result.diagnostics.warnings;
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
    active.postMessage({
      schemaVersion: 1, mode, ...settings, ...(mode === 'both' && { pairing }),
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
    setLocks({ background: '', accent: '' });
    setPalettes([]);
    setCompared([]);
    setInspected(0);
    setRequest(undefined);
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
  const activePair = activeCandidate && 'pairId' in activeCandidate ? activeCandidate : undefined;
  const activePalette = activeCandidate && ('pairId' in activeCandidate ? activeCandidate[editMode] : activeCandidate);
  const selectedPalettes = compared.map((index) => palettes[index]);
  const distances = modes.map((mode) => {
    const samples = selectedPalettes.flatMap((candidate) => 'pairId' in candidate ? [candidate[mode]] : candidate.mode === mode ? [candidate] : []);
    return samples.flatMap((palette, index) => samples.slice(index + 1).map((other) => distance(palette.fingerprint, other.fingerprint)));
  });

  return (
    <div className="shell">
      <header className="site-header"><strong>PaletteDiverge</strong><span>Engine {engineVersion}</span></header>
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
                <div className="previews">
                  {selectedPalettes.map((candidate, index) => 'pairId' in candidate ? (
                    <section key={compared[index]}>
                      <h3>Theme pair {compared[index] + 1}</h3>
                      <iframe title={`Theme pair ${compared[index] + 1} fixed preview`} sandbox="allow-scripts allow-forms" srcDoc={renderPreview([candidate], true)} />
                    </section>
                  ) : (
                    <section key={compared[index]}>
                      <h3>Palette {compared[index] + 1}</h3>
                      <iframe title={`Palette ${compared[index] + 1} fixed preview`} sandbox="allow-scripts allow-forms" srcDoc={renderPreview([candidate], true)} />
                    </section>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
        {activePair && <label className="preview-mode">Inspect theme
          <select value={editMode} onChange={(event) => setEditMode(event.currentTarget.value as Mode)}>
            <option value="dark">Dark</option><option value="light">Light</option>
          </select>
        </label>}
        {activePalette && <Inspector
          key={`${runNumber}:${inspected}:${activePalette.mode}`}
          palette={activePalette}
          pair={activePair}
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
      </main>
      <footer>Local color exploration. Contrast figures apply to tested color pairs, not the entire site.</footer>
    </div>
  );
}
