import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { acceptAccentSuggestion, canonicalJson, formatRatio, preflightCounterpart, rejectedFingerprints } from '@palettediverge/color-engine';
import type { AccentSuggestionOutcome, CounterpartOutcome, VisionMode } from '@palettediverge/color-engine';
import type { IntegrationProfile, Mode, Palette, ProjectPalette, ThemePair } from '@palettediverge/palette-schema';
import { counterpartStrategies, parseCounterpartRequest } from '@palettediverge/palette-schema/counterpart';
import type { CounterpartFeature, CounterpartReport, CounterpartRequest, CounterpartResult, CounterpartStrategy } from '@palettediverge/palette-schema/counterpart';
import type { CounterpartDiagnostics } from '@palettediverge/palette-schema/counterpart-diagnostics';
import { renderPreview } from '@palettediverge/preview-components';
import type { PreviewTemplate } from '@palettediverge/preview-components';
import type { AccentSuggestionWorkerResult } from './accent-suggestion.worker.ts';
import { AdjustedAccents, PreflightPanel, ShortfallDetails } from './counterpart-diagnostics.tsx';
import { accessHistory } from './history.tsx';
import type { CounterpartWorkerResult } from './counterpart.worker.ts';
import { useExplorerLocale } from './locale.ts';

// 建立配對時交給清單的依據：推薦排名，或使用者確認過的主色調整；後者不是嚴格結果，也沒有相似度分數。
export type CounterpartEvidence = { report: CounterpartReport; rank: number } | { adjusted: { pairId: string; original: string; accent: string } };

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
type Run = { draft: Draft; settings: string; request: CounterpartRequest; outcome: CounterpartOutcome; diagnostics: CounterpartDiagnostics };
type Failure = { kind: 'source' | 'run' | 'history'; details: string };

// 推薦工作區：只持有自己的草稿、結果與比較勾選，原批次的選取由呼叫端保存並在返回時復原。
// 結果只屬於產生它的草稿；草稿一改就不能拿舊候選建立配對，避免設定與結果對不上。
export function CounterpartWorkspace({
  source, integration, excludeRejected, template, vision, enhanced, narrow, onBack, onEstablish,
}: {
  source: CounterpartSource;
  integration?: IntegrationProfile;
  excludeRejected: boolean;
  template: PreviewTemplate;
  vision: VisionMode;
  enhanced: boolean;
  narrow: boolean;
  onBack: () => void;
  onEstablish: (pair: ThemePair, evidence: CounterpartEvidence) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const target: Mode = source.keep === 'dark' ? 'light' : 'dark';
  const modeName = (mode: Mode) => text(mode === 'dark' ? 'Dark' : 'Light');
  const [draft, setDraft] = useState<Draft>({ strategy: 'brand', seed: source.palette.seed, count: 6, excludeRejected });
  const [run, setRun] = useState<Run>();
  const [failure, setFailure] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  // 由嚴格結果改試品牌一致的請求進行中；成功前畫面仍屬於嚴格結果，草稿也不改。
  const [retrying, setRetrying] = useState(false);
  const [message, setMessage] = useState('');
  const [compared, setCompared] = useState<number[]>([]);
  const [segment, setSegment] = useState(0);
  // 替代主色搜尋只屬於目前這次嚴格結果；重新推薦或設定變更時一併撤下。
  const [suggestions, setSuggestions] = useState<AccentSuggestionOutcome>();
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState('');
  const [searchFailed, setSearchFailed] = useState(false);
  const worker = useRef<Worker | null>(null);
  const searchWorker = useRef<Worker | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const cancelRetryButton = useRef<HTMLButtonElement>(null);
  // 重試的回覆到達時要和當下的草稿比對，不能用送出時閉包裡的舊值。
  const latestDraft = useRef(draft);
  // 以內容而非檔案或物件身分比較：同內容換檔名、調換鍵序或讀檔失敗但設定未變，都不影響既有結果。
  const settings = canonicalJson(integration ?? null);
  const appliedSettings = useRef(settings);
  // 設定不符的結果在清除前也不顯示，避免短暫露出舊的專案檢查結論或建立按鈕。
  const current = run?.settings === settings ? run : undefined;
  const stale = Boolean(current) && canonicalJson(current!.draft) !== canonicalJson(draft);
  // 預檢只看固定側、目標模式與專案規則，與 seed、組數無關，選定嚴格策略就能立即顯示，不必送出請求。
  const strict = draft.strategy === 'strict';
  const preflight = useMemo(() => strict ? preflightCounterpart(parseCounterpartRequest({
    schemaVersion: 1, source: source.palette, keep: source.keep, strategy: 'strict', ...(integration && { integration }),
  })) : undefined, [strict, source, settings]);

  useEffect(() => {
    // 進入即以預設設定推薦一次（只在掛載時執行）並把焦點交給工作區標題；離開時終止仍在計算的 Worker。
    heading.current?.focus();
    void recommend(draft);
    return () => {
      worker.current?.terminate();
      searchWorker.current?.terminate();
    };
  }, []);

  useEffect(() => {
    latestDraft.current = draft;
  }, [draft]);

  useEffect(() => {
    // 生效設定改變時撤下舊結果並取消進行中的請求，但保留來源與草稿；不自動重跑，以免覆蓋使用者正在調整的草稿。
    // 舊設定改回原內容也不讓已撤下的結果復活，必須重新推薦。
    if (appliedSettings.current === settings) return;
    appliedSettings.current = settings;
    if (worker.current) stop(worker.current);
    clearSuggestions();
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
    setRetrying(false);
  }

  // 終止搜尋並清空替代主色；晚到的回覆因 Worker 已被取代而忽略。
  function clearSuggestions() {
    searchWorker.current?.terminate();
    searchWorker.current = null;
    setSearching(false);
    setSuggestions(undefined);
    setSearchMessage('');
    setSearchFailed(false);
  }

  // 使用者明確要求才搜尋，沿用產生目前嚴格結果的同一份請求；不改草稿、策略或既有結果。
  function searchAccents(request: CounterpartRequest) {
    clearSuggestions();
    const active = new Worker(new URL('./accent-suggestion.worker.ts', import.meta.url), { type: 'module' });
    searchWorker.current = active;
    setSearching(true);
    setSearchMessage('Searching nearby accents…');
    const finish = () => {
      // 取消按鈕會隨搜尋結束移除；焦點還在上面時先交回搜尋按鈕。
      if (document.activeElement === cancelButton.current) searchButton.current?.focus();
      active.terminate();
      searchWorker.current = null;
      setSearching(false);
      setSearchMessage('');
    };
    active.onmessage = (event: MessageEvent<AccentSuggestionWorkerResult>) => {
      if (searchWorker.current !== active) return;
      finish();
      if ('error' in event.data) setSearchFailed(true);
      else {
        setSuggestions(event.data.suggestions);
        setSearchMessage('Search finished.');
      }
    };
    active.onerror = () => {
      if (searchWorker.current !== active) return;
      finish();
      setSearchFailed(true);
    };
    active.postMessage(request);
  }

  // 只停止搜尋；策略、推薦結果與清單都維持原樣。取消按鈕會隨之移除，焦點交回搜尋按鈕。
  function cancelSearch() {
    clearSuggestions();
    searchButton.current?.focus();
    setSearchMessage('Search cancelled. The strategy and results are unchanged.');
  }

  // 建立前以目前草稿與設定重組請求，由引擎比對輸入識別；按鈕已在草稿變更時停用，這裡是不依賴畫面狀態的最後核對。
  function establishAdjusted(outcome: AccentSuggestionOutcome, rank: number, used: CounterpartRequest) {
    const pair = acceptAccentSuggestion(outcome, rank, parseCounterpartRequest(payload(draft, draft.excludeRejected ? used.exclude : undefined)));
    onEstablish(pair, { adjusted: { pairId: pair.pairId, original: outcome.report.original, accent: pair[target].tokens.accent.hex } });
  }

  // 推薦與確認建議共用同一種請求組法，兩邊的輸入識別才能對上。
  function payload(used: Draft, exclude: CounterpartRequest['exclude']) {
    return {
      schemaVersion: 1, source: source.palette, keep: source.keep, strategy: used.strategy, seed: used.seed, count: used.count,
      ...(integration && { integration }), ...(exclude && { exclude }),
    };
  }

  // 每次推薦都開新的 Worker；被取代或取消的 Worker 已終止，其回覆不會套到新的草稿上。
  // 請求時的專案設定隨結果保存；之後設定一變，這次結果就不再被視為有效。
  // 帶入 retriedFrom（原本的嚴格草稿）代表改試品牌一致：成功且輸入未變才取代嚴格結果，取消或失敗時原狀都還在。
  async function recommend(used: Draft, retriedFrom?: Draft) {
    const sent = settings;
    worker.current?.terminate();
    const active = new Worker(new URL('./counterpart.worker.ts', import.meta.url), { type: 'module' });
    worker.current = active;
    if (!retriedFrom) clearSuggestions();
    setBusy(true);
    setRetrying(Boolean(retriedFrom));
    setFailure(undefined);
    setMessage(retriedFrom ? 'Trying brand consistent…' : 'Recommending…');
    // 取消按鈕會隨請求結束移除；焦點還在上面時先交回重試按鈕。
    const release = () => {
      if (retriedFrom && document.activeElement === cancelRetryButton.current) focusRetry();
      stop(active);
    };
    let exclude;
    if (used.excludeRejected) {
      try {
        const history = await accessHistory();
        if (worker.current !== active) return;
        exclude = rejectedFingerprints(history);
      } catch {
        if (worker.current !== active) return;
        release();
        setMessage('');
        setFailure({ kind: 'history', details: '' });
        return;
      }
    }
    active.onmessage = (event: MessageEvent<CounterpartWorkerResult>) => {
      if (worker.current !== active) return;
      release();
      setMessage('');
      if ('error' in event.data) {
        setFailure({ kind: event.data.code === 'VALIDATION_FAILED' ? 'source' : 'run', details: event.data.error });
        return;
      }
      if (retriedFrom) {
        // 使用者在等待時改過輸入，這份結果就不符目前草稿；保留編輯與嚴格結果，不拿它覆寫。
        const now = canonicalJson(latestDraft.current);
        if (now !== canonicalJson(retriedFrom) && now !== canonicalJson(used)) {
          setMessage('Settings changed during the retry, so its results were not used.');
          return;
        }
        // 重試按鈕會隨嚴格結果一起移除，先把焦點交回工作區標題；使用者已移到別處時不搶焦點。
        if (document.activeElement === retryButton.current) heading.current?.focus();
        setDraft(used);
        clearSuggestions();
      }
      setRun({ draft: used, settings: sent, ...event.data });
      setCompared([]);
      setSegment(0);
    };
    active.onerror = () => {
      if (worker.current !== active) return;
      release();
      setMessage('');
      setFailure({ kind: 'run', details: '' });
    };
    active.postMessage(payload(used, exclude));
  }

  // 草稿已改時重試按鈕是停用的，無法接收焦點，改交給工作區標題。
  function focusRetry() {
    retryButton.current?.focus();
    if (document.activeElement !== retryButton.current) heading.current?.focus();
  }

  // 取消保留上一次仍有效的結果，使用者可以繼續比較或調整後重試；沒有有效結果時不宣稱仍可使用。
  function cancel() {
    if (retrying) {
      focusRetry();
      stop(worker.current!);
      setMessage('Brand consistent retry cancelled. The strict result is unchanged.');
      return;
    }
    if (worker.current) stop(worker.current);
    setMessage(current ? 'Cancelled. Previous recommendations are still available.' : 'Cancelled.');
  }

  const outcome = current?.outcome;
  const project: readonly ProjectPalette[] | undefined = outcome?.integration?.palettes;
  const results = outcome ? outcome.report.results.map((result, index) => ({ result, pair: outcome.pairs[index] })) : [];
  // 設定剛變更、勾選尚未清除的那次繪製裡，結果已撤下，勾選也不能再指向舊候選。
  const sourceTitle = `${text('Kept')} · ${modeName(source.keep)}`;
  const recommendationTitle = (index: number) => `${text('Recommendation')} ${index + 1}`;
  // 桌面固定來源在最前並列勾選的目標；窄畫面一次一組，以分段按鈕切換。
  const panels = useMemo(() => [{ palette: source.palette, title: sourceTitle },
    ...(outcome ? compared.map(index => ({ palette: outcome.pairs[index][target], title: recommendationTitle(index) })) : [])],
  [source.palette, sourceTitle, outcome, compared, target, locale]);
  const previewDocument = useMemo(() => {
    const shown = narrow ? [panels[Math.min(segment, panels.length - 1)]] : panels;
    return renderPreview(shown.map(({ palette }) => palette), true, undefined, { template, vision, enhanced, project, titles: shown.map(({ title }) => title) });
  }, [panels, narrow, segment, template, vision, enhanced, project]);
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
      {preflight && <PreflightPanel preflight={preflight} />}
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
        {busy && <button type="button" ref={cancelRetryButton} onClick={cancel}>{text('Cancel')}</button>}
      </div>
    </form>
    <p className="message" role="status">{message ? text(message) : summary}</p>
    {failure && <p className="error" role="alert">{text(failure.kind === 'source'
      ? 'The kept palette fails required checks with its current colors. It was not changed; choose or edit another palette.'
      : failure.kind === 'history' ? 'Local history could not be read. Try again or turn off history exclusions.'
        : 'Recommendation failed. Review the settings and try again.')}{failure.details && <> <span lang="en">{failure.details}</span></>}</p>}
    {stale && <p className="field-help counterpart-stale" role="status">{text('Settings changed. Recommend again before creating a theme pair.')}</p>}
    {outcome && returned < requested && <div className="counterpart-shortfall" role="group" aria-label={text('Why there are fewer results')}>
      <p>{text(returned === 0
        ? 'No recommendation passed. Adjust the settings and try again; the strategy is not changed automatically.'
        : 'Fewer recommendations than requested. The passing ones are kept.')}</p>
      <ShortfallDetails sampling={current!.diagnostics.sampling} />
      {current!.draft.strategy === 'strict' && <>
        <p className="field-help">{text('To get more results, let the accent change. The strict result above is replaced only if a retry succeeds, and nothing is created until you confirm.')}</p>
        <div className="actions">
          {/* 重試中以 aria-disabled 停用而不移除焦點，取消後才能原地再試。 */}
          <button type="button" ref={retryButton} aria-disabled={retrying} disabled={(busy && !retrying) || searching || stale} onClick={() => {
            if (!retrying) void recommend({ ...draft, strategy: 'brand' }, draft);
          }}>{text('Try brand consistent')}</button>
          <button type="button" ref={searchButton} aria-disabled={searching} disabled={busy || stale} onClick={() => { if (!searching) searchAccents(current!.request); }}>{text('Search nearby accent lightness')}</button>
          {searching && <button type="button" ref={cancelButton} onClick={cancelSearch}>{text('Cancel search')}</button>}
        </div>
      </>}
      <details className="disclosure"><summary>{text('Technical details')}</summary>
        <ul lang="en">{outcome.report.diagnostics.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      </details>
    </div>}
    <p className="message" role="status">{text(searchMessage)}</p>
    {searchFailed && <p className="error" role="alert">{text('Accent search failed. Try again.')}</p>}
    {current && suggestions && <AdjustedAccents outcome={suggestions} disabled={busy || stale}
      onEstablish={(rank) => establishAdjusted(suggestions, rank, current.request)} />}
    {results.length > 0 && <div className="counterpart-results">
      <ol className="counterpart-list" aria-label={text('Ranked recommendations')}>
        {results.map(({ result, pair }, index) => {
          const recommended = pair[target];
          const title = recommendationTitle(index);
          return <li key={pair.pairId} className="specimen">
            <span className="ribbon" aria-hidden="true">{ribbonRoles.map((role) => <span key={role} style={{ '--swatch': recommended.tokens[role].hex } as CSSProperties} />)}</span>
            <p className="specimen-caption"><strong>{title}</strong> · {text('Similarity')} {result.score === null ? text('Not scored') : result.score.toFixed(1)}
              {' · '}{text('Accent')} <code translate="no">{recommended.tokens.accent.hex}</code></p>
            {current!.draft.strategy !== 'strict' && <p className="metadata">{text('Accent change from')} <code translate="no">{source.palette.tokens.accent.hex}</code>{locale === 'zh-TW' ? '：' : ': '}
              {text('OKLab difference')} {current!.diagnostics.results[index].colorDifference.toFixed(3)}</p>}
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
            <button type="button" disabled={busy || stale} onClick={() => onEstablish(pair, { report: outcome!.report, rank: index + 1 })}>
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
