import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { canonicalJson, formatRatio, rejectedFingerprints } from '@palettediverge/color-engine';
import type { CounterpartOutcome, VisionMode } from '@palettediverge/color-engine';
import type { IntegrationProfile, Mode, Palette, ProjectPalette, ThemePair } from '@palettediverge/palette-schema';
import { counterpartStrategies } from '@palettediverge/palette-schema/counterpart';
import type { CounterpartFeature, CounterpartReport, CounterpartRequest, CounterpartResult, CounterpartStrategy } from '@palettediverge/palette-schema/counterpart';
import { renderPreview } from '@palettediverge/preview-components';
import type { PreviewTemplate } from '@palettediverge/preview-components';
import { accessHistory } from './history.tsx';
import type { CounterpartWorkerResult } from './counterpart.worker.ts';
import { useExplorerLocale } from './locale.ts';

// 固定側的快照：進入推薦時的實際色值，之後清單中的編輯或新批次都不影響這次推薦。
export type CounterpartSource = { palette: Palette; keep: Mode; label: string };

const ribbonRoles = ['background', 'surface', 'text', 'accent', 'accentSecondary'] as const;
export const counterpartFeatureLabels: Record<CounterpartFeature, string> = {
  accentHue: 'Accent hue', backgroundTemperature: 'Background temperature', surfaceLayering: 'Surface layering',
  accentRelation: 'Accent relation', textContrast: 'Text contrast', borderStrength: 'Border strength',
};
const strategyLabels: Record<CounterpartStrategy, string> = { brand: 'Brand consistent', strict: 'Keep accent exactly', similar: 'Similar style extension' };
const strategyHelp: Record<CounterpartStrategy, string> = {
  brand: 'Follows the kept accent hue and chroma; lightness adapts to the other mode.',
  strict: 'Keeps the accent HEX unchanged. Often returns few or no results.',
  similar: 'Lets the accent change and keeps temperature, layering and accent relation close.',
};

// 依報告的單位呈現量測值；角度與比值以外的數值保留三位，與引擎輸出的精度相符。
export function formatCounterpartValue(unit: NonNullable<CounterpartResult['features'][CounterpartFeature]>['unit'], value: number) {
  return unit === 'degrees' ? `${value.toFixed(0)}°` : unit === 'ratio' ? `${formatRatio(value)}:1` : unit === 'chroma' ? `C ${value.toFixed(3)}` : `ΔL ${value.toFixed(3)}`;
}

type Draft = { strategy: CounterpartStrategy; seed: string; count: number; excludeRejected: boolean };
// settings 是送出請求時專案設定的正規化內容（未載入為 null），用來判斷結果是否仍符合目前設定。
type Run = { draft: Draft; settings: string; request: CounterpartRequest; outcome: CounterpartOutcome };
type Failure = { kind: 'source' | 'run' | 'history'; details: string };

// 推薦工作區：只持有自己的草稿、結果與比較勾選，原批次的選取由呼叫端保存並在返回時復原。
// 結果只屬於產生它的草稿；草稿一改就不能拿舊候選建立配對，避免設定與結果對不上。
export function CounterpartWorkspace({
  source, integration, excludeRejected, template, vision, narrow, onBack, onEstablish,
}: {
  source: CounterpartSource;
  integration?: IntegrationProfile;
  excludeRejected: boolean;
  template: PreviewTemplate;
  vision: VisionMode;
  narrow: boolean;
  onBack: () => void;
  onEstablish: (pair: ThemePair, report: CounterpartReport, rank: number) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const target: Mode = source.keep === 'dark' ? 'light' : 'dark';
  const modeName = (mode: Mode) => text(mode === 'dark' ? 'Dark' : 'Light');
  const [draft, setDraft] = useState<Draft>({ strategy: 'brand', seed: source.palette.seed, count: 6, excludeRejected });
  const [run, setRun] = useState<Run>();
  const [failure, setFailure] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [compared, setCompared] = useState<number[]>([]);
  const [segment, setSegment] = useState(0);
  const worker = useRef<Worker | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // 以內容而非檔案或物件身分比較：同內容換檔名、調換鍵序或讀檔失敗但設定未變，都不影響既有結果。
  const settings = canonicalJson(integration ?? null);
  const appliedSettings = useRef(settings);
  // 設定不符的結果在清除前也不顯示，避免短暫露出舊的專案檢查結論或建立按鈕。
  const current = run?.settings === settings ? run : undefined;
  const stale = Boolean(current) && canonicalJson(current!.draft) !== canonicalJson(draft);

  useEffect(() => {
    // 進入即以預設設定推薦一次（只在掛載時執行）並把焦點交給工作區標題；離開時終止仍在計算的 Worker。
    heading.current?.focus();
    void recommend(draft);
    return () => worker.current?.terminate();
  }, []);

  useEffect(() => {
    // 生效設定改變時撤下舊結果並取消進行中的請求，但保留來源與草稿；不自動重跑，以免覆蓋使用者正在調整的草稿。
    // 舊設定改回原內容也不讓已撤下的結果復活，必須重新推薦。
    if (appliedSettings.current === settings) return;
    appliedSettings.current = settings;
    if (worker.current) stop(worker.current);
    setRun(undefined);
    setFailure(undefined);
    setCompared([]);
    setSegment(0);
    setMessage('Project settings changed. Recommend again to check candidates against them.');
  }, [settings]);

  // 停止目前的 Worker；只有仍是目前請求者才更新畫面，晚到的舊回覆一律忽略。
  function stop(active: Worker) {
    active.terminate();
    if (worker.current === active) worker.current = null;
    setBusy(false);
  }

  // 每次推薦都開新的 Worker；被取代或取消的 Worker 已終止，其回覆不會套到新的草稿上。
  // 請求時的專案設定隨結果保存；之後設定一變，這次結果就不再被視為有效。
  async function recommend(used: Draft) {
    const sent = settings;
    worker.current?.terminate();
    const active = new Worker(new URL('./counterpart.worker.ts', import.meta.url), { type: 'module' });
    worker.current = active;
    setBusy(true);
    setFailure(undefined);
    setMessage('Recommending…');
    let exclude;
    if (used.excludeRejected) {
      try {
        const history = await accessHistory();
        if (worker.current !== active) return;
        exclude = rejectedFingerprints(history);
      } catch {
        if (worker.current !== active) return;
        stop(active);
        setMessage('');
        setFailure({ kind: 'history', details: '' });
        return;
      }
    }
    active.onmessage = (event: MessageEvent<CounterpartWorkerResult>) => {
      if (worker.current !== active) return;
      stop(active);
      setMessage('');
      if ('error' in event.data) {
        setFailure({ kind: event.data.code === 'VALIDATION_FAILED' ? 'source' : 'run', details: event.data.error });
        return;
      }
      setRun({ draft: used, settings: sent, ...event.data });
      setCompared([]);
      setSegment(0);
    };
    active.onerror = () => {
      if (worker.current !== active) return;
      stop(active);
      setMessage('');
      setFailure({ kind: 'run', details: '' });
    };
    active.postMessage({
      schemaVersion: 1, source: source.palette, keep: source.keep, strategy: used.strategy, seed: used.seed, count: used.count,
      ...(integration && { integration }), ...(exclude && { exclude }),
    });
  }

  // 取消保留上一次仍有效的結果，使用者可以繼續比較或調整後重試；沒有有效結果時不宣稱仍可使用。
  function cancel() {
    if (worker.current) stop(worker.current);
    setMessage(current ? 'Cancelled. Previous recommendations are still available.' : 'Cancelled.');
  }

  const outcome = current?.outcome;
  const project: readonly ProjectPalette[] | undefined = outcome?.integration?.palettes;
  const results = outcome ? outcome.report.results.map((result, index) => ({ result, pair: outcome.pairs[index] })) : [];
  // 設定剛變更、勾選尚未清除的那次繪製裡，結果已撤下，勾選也不能再指向舊候選。
  const targetsShown = (current ? compared : []).map((index) => ({ index, palette: results[index].pair[target] }));
  const sourceTitle = `${text('Kept')} · ${modeName(source.keep)}`;
  const recommendationTitle = (index: number) => `${text('Recommendation')} ${index + 1}`;
  // 桌面固定來源在最前並列勾選的目標；窄畫面一次一組，以分段按鈕切換。
  const panels = [{ palette: source.palette, title: sourceTitle }, ...targetsShown.map(({ index, palette }) => ({ palette, title: recommendationTitle(index) }))];
  const shown = narrow ? [panels[Math.min(segment, panels.length - 1)]] : panels;
  const previewDocument = renderPreview(shown.map(({ palette }) => palette), true, undefined, { template, vision, project, titles: shown.map(({ title }) => title) });
  const returned = outcome?.pairs.length ?? 0;
  const requested = current?.request.count ?? draft.count;
  const summary = !outcome ? '' : locale === 'zh-TW'
    ? `找到 ${returned}／${requested} 組${modeName(target)}推薦。`
    : `${returned} of ${requested} ${target} recommendations found.`;

  // 分側證據：必要對比依實際色值，專案規則只有載入且涵蓋該模式時才算檢查過；缺證據不寫成通過。
  const sideChecks = (palette: Palette) => {
    const contrast = text(palette.contrast.every(({ pass }) => pass) ? 'Required contrast passed' : 'Required contrast failed');
    const outcome = project?.find(({ id, mode }) => id === palette.id && mode === palette.mode);
    const rules = !integration ? 'No project settings loaded.' : !outcome ? 'Project checks unverified'
      : outcome.status === 'not-applicable' ? 'Project checks not applicable'
        : outcome.checks.every(({ pass }) => pass) ? 'Project checks passed' : 'Project checks failed';
    return `${modeName(palette.mode)}${locale === 'zh-TW' ? '：' : ': '}${contrast} · ${text(rules)}`;
  };

  return <section className="counterpart-workspace" aria-labelledby="counterpart-title">
    <div className="section-heading">
      <h3 id="counterpart-title" ref={heading} tabIndex={-1}>{text(target === 'light' ? 'Recommend a light theme' : 'Recommend a dark theme')}</h3>
      <button type="button" onClick={onBack}>{text('Back to batch')}</button>
    </div>
    <div className="counterpart-source" role="group" aria-label={text('Kept side')}>
      <span className="ribbon" aria-hidden="true">{ribbonRoles.map((role) => <span key={role} style={{ '--swatch': source.palette.tokens[role].hex } as CSSProperties} />)}</span>
      <p><strong>{text('Kept side')}</strong>{locale === 'zh-TW' ? '：' : ': '}{source.label} · {modeName(source.keep)} → {modeName(target)}</p>
      <p className="metadata">{text('Accent')} <code translate="no">{source.palette.tokens.accent.hex}</code> · ID <code translate="no">{source.palette.id}</code></p>
      <p className="field-help">{text('Its current colors are revalidated and never changed. Only the other mode is generated.')}</p>
    </div>
    <form className="counterpart-settings" onSubmit={(event) => {
      event.preventDefault();
      void recommend(draft);
    }}>
      <fieldset>
        <legend>{text('Strategy')}</legend>
        {counterpartStrategies.map((strategy) => <label key={strategy}>
          <input type="radio" name="counterpart-strategy" value={strategy} checked={draft.strategy === strategy}
            aria-describedby={`counterpart-${strategy}-help`} onChange={() => setDraft({ ...draft, strategy })} /> {text(strategyLabels[strategy])}
          <span id={`counterpart-${strategy}-help`} className="field-help">{text(strategyHelp[strategy])}</span>
        </label>)}
      </fieldset>
      <div className="counterpart-fields">
        <div>
          <label htmlFor="counterpart-seed">{text('Seed')}</label>
          <div className="seed-row">
            <input id="counterpart-seed" value={draft.seed} required onChange={(event) => setDraft({ ...draft, seed: event.currentTarget.value })} />
            <button type="button" onClick={() => setDraft({ ...draft, seed: crypto.getRandomValues(new Uint32Array(1))[0].toString(16) })}>{text('Randomize')}</button>
          </div>
        </div>
        <label>{text('Results')}<input type="number" min="1" max="32" required value={draft.count || ''}
          onChange={(event) => setDraft({ ...draft, count: event.currentTarget.valueAsNumber })} /></label>
        <label className="counterpart-exclude"><input type="checkbox" checked={draft.excludeRejected}
          onChange={(event) => setDraft({ ...draft, excludeRejected: event.currentTarget.checked })} /> {text('Exclude rejected history')} ({modeName(target)})</label>
      </div>
      <p className="metadata">{integration ? (locale === 'zh-TW'
        ? `套用專案設定：${(['dark', 'light'] as const).filter((side) => integration.modes[side]).map(modeName).join('、')}；未涵蓋的模式標為不適用。`
        : `Project settings applied: ${Object.keys(integration.modes).join(', ')}. Uncovered modes are not applicable.`) : text('No project settings loaded.')}</p>
      <div className="actions">
        <button type="submit" className="primary-button" disabled={busy}>{text('Recommend')}</button>
        {busy && <button type="button" onClick={cancel}>{text('Cancel')}</button>}
      </div>
    </form>
    <p className="message" role="status">{message ? text(message) : summary}</p>
    {failure && <p className="error" role="alert">{text(failure.kind === 'source'
      ? 'The kept palette fails required checks with its current colors. It was not changed; choose or edit another palette.'
      : failure.kind === 'history' ? 'Local history could not be read. Try again or turn off history exclusions.'
        : 'Recommendation failed. Review the settings and try again.')}{failure.details && <> <span lang="en">{failure.details}</span></>}</p>}
    {stale && <p className="field-help counterpart-stale" role="status">{text('Settings changed. Recommend again before creating a theme pair.')}</p>}
    {outcome && returned < requested && <div className="counterpart-shortfall">
      <p>{text(returned === 0
        ? 'No recommendation passed. Adjust the settings and try again; the strategy is not changed automatically.'
        : 'Fewer recommendations than requested. The passing ones are kept.')}</p>
      <details className="disclosure"><summary>{text('Technical details')}</summary>
        <ul lang="en">{outcome.report.diagnostics.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      </details>
    </div>}
    {results.length > 0 && <div className="counterpart-results">
      <ol className="counterpart-list" aria-label={text('Ranked recommendations')}>
        {results.map(({ result, pair }, index) => {
          const recommended = pair[target];
          const title = recommendationTitle(index);
          return <li key={pair.pairId} className="specimen">
            <span className="ribbon" aria-hidden="true">{ribbonRoles.map((role) => <span key={role} style={{ '--swatch': recommended.tokens[role].hex } as CSSProperties} />)}</span>
            <p className="specimen-caption"><strong>{title}</strong> · {text('Similarity')} {result.score === null ? text('Not scored') : result.score.toFixed(1)}
              {' · '}{text('Accent')} <code translate="no">{recommended.tokens.accent.hex}</code></p>
            <label className="compare-choice"><input type="checkbox" checked={compared.includes(index)}
              aria-label={locale === 'zh-TW' ? `比較推薦 ${index + 1}` : `Compare recommendation ${index + 1}`}
              disabled={!compared.includes(index) && compared.length === 4}
              onChange={(event) => {
                setCompared(event.currentTarget.checked ? [...compared, index].sort((a, b) => a - b) : compared.filter((item) => item !== index));
                setSegment(0);
              }} /> {text('Compare')}</label>
            <details className="disclosure">
              <summary>{text('Why this rank')}</summary>
              <p className="field-help">{text('Similarity to the kept side, not a pass rate. Required checks are listed separately.')}</p>
              <div className="table-scroll" role="region" tabIndex={0} aria-label={`${title} · ${text('Why this rank')}`}><table>
                <thead><tr>{['Feature', 'Kept', 'Recommended', 'Deviation', 'Weight'].map((column) => <th key={column} scope="col">{text(column)}</th>)}</tr></thead>
                <tbody>
                  {Object.entries(result.features).map(([feature, entry]) => <tr key={feature}>
                    <th scope="row">{text(counterpartFeatureLabels[feature as CounterpartFeature])}{entry.unit === 'chroma' && ` (${text('near-neutral: chroma compared')})`}</th>
                    <td>{formatCounterpartValue(entry.unit, entry.source)}</td><td>{formatCounterpartValue(entry.unit, entry.target)}</td>
                    <td>{entry.deviation.toFixed(3)}</td><td>{entry.weight}</td>
                  </tr>)}
                  {Object.entries(result.skipped).map(([feature, reason]) => <tr key={feature}>
                    <th scope="row">{text(counterpartFeatureLabels[feature as CounterpartFeature])}</th>
                    <td colSpan={4}>{text(reason === 'neutral' ? 'Not compared: near-neutral color has no hue' : 'Not compared: value unavailable')}</td>
                  </tr>)}
                </tbody>
              </table></div>
              <ul className="counterpart-checks">{[pair.dark, pair.light].map((palette) => <li key={palette.mode}>{sideChecks(palette)}
                {palette.mode === source.keep && ` · ${text('revalidated, not regenerated')}`}</li>)}</ul>
            </details>
            <button type="button" disabled={busy || stale} onClick={() => onEstablish(pair, outcome!.report, index + 1)}>
              {locale === 'zh-TW' ? `以推薦 ${index + 1} 建立雙主題` : `Create theme pair from recommendation ${index + 1}`}</button>
          </li>;
        })}
      </ol>
      <div className="counterpart-preview">
        {narrow && panels.length > 1 && <div className="segments actions" role="group" aria-label={text('Recommendation preview')}>
          {panels.map(({ title }, index) => <button type="button" key={title} aria-pressed={index === Math.min(segment, panels.length - 1)} onClick={() => setSegment(index)}>{title}</button>)}
        </div>}
        {!narrow && compared.length === 0 && <p className="field-help">{text('Check recommendations to compare them beside the kept side.')}</p>}
        <div className="previews">
          <iframe title={text('Recommendation preview')} sandbox="allow-scripts allow-forms" srcDoc={previewDocument} />
        </div>
      </div>
    </div>}
  </section>;
}
