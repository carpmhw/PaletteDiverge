import { ColorValues, RoleColors } from './color-values.tsx';
import { canFocusTool, ExplorerTools, ListToggle, type ToolAccess } from './tools.tsx';
import { FileReadScope } from './file-read.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { buildPalette, canonicalHash, canonicalJson, closestAnchor, matchStyle, contrastRatio, distance, engineVersion, findCounterpartEvidence, importPalette as parsePaletteFile, importThemePair, inspectProjectPalette, rejectedFingerprints, summarizeCandidates, updateThemePair, visionModes } from '@palettediverge/color-engine';
import type { VisionMode } from '@palettediverge/color-engine';
import { harmonySchema, hexSchema, locksSchema, parseIntegrationProfile } from '@palettediverge/palette-schema';
import type { ExternalLimits, Project } from '@palettediverge/palette-schema/workspace';
import type { History, HistoryStatus, IntegrationProfile, Locks, Mode, Palette, ThemePair, ThemeRequest, TokenRole } from '@palettediverge/palette-schema';
import { adminThemeSummary, previewTemplates, renderPreview } from '@palettediverge/preview-components';
import type { PreviewTemplate } from '@palettediverge/preview-components';
import { CounterpartWorkspace } from './counterparts.tsx';
import type { CounterpartEvidence, CounterpartSource } from './counterparts.tsx';
import { BaselineDifferences } from './comparison.tsx';
import { RefinementWorkspace } from './refinement.tsx';
import type { RefinementSource } from './refinement.tsx';
import { Inspector } from './inspector.tsx';
import { accessHistory, createEntryId, HistoryPanel } from './history.tsx';
import { Inspiration } from './inspiration.tsx';
import { ColorDataset } from './color-dataset.tsx';
import { ProjectAudit } from './audit.tsx';
import type { Attribution } from './color-dataset.tsx';
import type { WorkerResult } from './explore.worker.ts';
import { LocalJson } from './local-json.tsx';
import { FrameworkTheme } from './framework-theme.tsx';
import { ProjectMapping } from './project-mapping.tsx';
import { StyleFeatureTable, StylePicker, styleBrowserButton } from './style-picker.tsx';
import type { StylePlan } from './style-picker.tsx';
import { DesignImport, designImportInput, designStrategyLabels } from './design-import.tsx';
import type { DesignPlan } from './design-import.tsx';
import { ActiveLimits } from './active-limits.tsx';
import { ProjectPanel, SnapshotDialog, SnapshotOffer, useProjects, VersionDialog } from './projects.tsx';
import type { VersionDraft } from './projects.tsx';
import { captureSnapshot, restoreTheme } from './snapshot.ts';
import type { AppliedStyle, Generation, RestoredSnapshot } from './snapshot.ts';
import { ExplorerLanguage, explorerText, saveExplorerLocale, storedExplorerLocale } from './locale.ts';
import type { ExplorerLocale } from './locale.ts';

const defaultSettings = { seed: '20261205', candidates: 512, count: 12, harmony: 'any' };
const specimenRoles = ['background', 'surface', 'text', 'accent', 'accentSecondary'] as const;
const modes = ['dark', 'light'] as const;
type Candidate = Palette | ThemePair;
type WorkspaceView = 'preview' | 'compare' | 'inspect';
type PreviewState = { filter: string; mode: string };
const defaultPreviewState: PreviewState = { filter: '', mode: 'both' };

// 決策狀態的對應鍵：相同 seed 與設定重生時 id 與 tokenHash 不變；編輯後 tokenHash 改變，刻意視為另一組。
function candidateKey(theme: Candidate) {
  return 'pairId' in theme ? `${theme.pairId}:${theme.dark.tokenHash}:${theme.light.tokenHash}` : `${theme.id}:${theme.tokenHash}`;
}

// 工具切換由子元件管理，生成表單、候選與任務只因實際操作更新。
export function App() {
  const [settings, setSettings] = useState(defaultSettings);
  const [locks, setLocks] = useState<Locks>({});
  // 錯誤只描述最近一次匯入；之後任何手動修改都會清除，避免殘留誤導。
  const [lockError, setLockError] = useState('');
  // 手動欄位清空後會留下空字串；只有非空的值才送出並算作已啟用。
  const activeLocks = Object.entries(locks).filter((entry): entry is [string, string] => Boolean(entry[1]));
  const otherLocks = activeLocks.filter(([role]) => role !== 'background' && role !== 'accent');
  const [{ palettes, inspected }, setCandidates] = useState<{ palettes: Candidate[]; inspected: number }>({ palettes: [], inspected: 0 });
  const [mode, setMode] = useState<ThemeRequest['mode']>('dark');
  const [pairing, setPairing] = useState<ThemePair['strategy']>('paired');
  const [editMode, setEditMode] = useState<Mode>('dark');
  const [compared, setCompared] = useState<number[]>([]);
  const [segment, setSegment] = useState(0);
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 48rem)').matches);
  const [overflowing, setOverflowing] = useState(false);
  const [hiddenBelow, setHiddenBelow] = useState(0);
  const [view, setView] = useState<WorkspaceView>('preview');
  const [runNumber, setRunNumber] = useState(0);
  // originals 記下該批請求套用的文件原色，檢查頁據此標出原色與衍生色；之後再匯入其他文件不影響已生成的結果。
  const [generation, setGeneration] = useState<Generation & { warnings: string[] }>();
  const [locale, setLocale] = useState(storedExplorerLocale);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [errorDetails, setErrorDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<History>({ schemaVersion: 1, entries: [] });
  // 記下結果屬於哪一批的哪一組，換色票後不再顯示舊的記錄訊息。
  const [decision, setDecision] = useState<{ key: string; status?: HistoryStatus; undone?: boolean }>();
  const [excludeRejected, setExcludeRejected] = useState(false);
  const [template, setTemplate] = useState<PreviewTemplate>('dashboard');
  const [vision, setVision] = useState<VisionMode>('original');
  const [enhanced, setEnhanced] = useState(false);
  const [integration, setIntegration] = useState<IntegrationProfile>();
  const [{ colors: anchors, attribution }, setInspiration] = useState<{ colors: string[]; attribution?: Attribution }>({ colors: [] });
  // 套用風格或 DESIGN.md 時記下被取代前的模式、配對與設定，重設才能回到套用前的狀態。
  const [appliedStyle, setAppliedStyle] = useState<{
    plan: AppliedStyle | DesignPlan;
    previous: { mode: ThemeRequest['mode']; pairing: ThemePair['strategy']; settings: typeof defaultSettings };
  }>();
  // 重設後要交回焦點的入口 id；空字串表示不需移動焦點。
  const tools = useRef<ToolAccess>(null);
  const focusStyleEntry = useRef('');
  // 快照需要、但內容沒有保存的外部限制。補上同一份檔案或由使用者明確放棄之前，不以缺少限制的條件生成。
  const [requirements, setRequirements] = useState<ExternalLimits>({});
  const limitsMissing = Boolean(requirements.project || requirements.design);
  const projects = useProjects();
  const [versionDraft, setVersionDraft] = useState<VersionDraft>();
  const [snapshotReview, setSnapshotReview] = useState<Project>();
  // 由專案版本帶入的候選記下版本名稱；以物件身分對應，編輯後產生新物件，自然不再冠上原版本的名稱。
  const versionNames = useRef(new WeakMap<Candidate, string>());
  // 比較基準：第一個勾選的候選，之後只由使用者切換；被取消勾選時由剩下的第一組接手。
  const [baseline, setBaseline] = useState<number>();
  // 被取消勾選的舊基準，用來在清單旁說明基準改成哪一組；下一次勾選或換批即清除。
  const [removedBaseline, setRemovedBaseline] = useState<number>();
  // 推薦另一模式與局部精修共用同一個位置，因此不會同時開啟。source 是進入時的快照；
  // origin 記下原批次的選取、比較勾選、檢視、捲動與入口，返回時原樣復原。
  const [task, setTask] = useState<({ kind: 'counterpart'; source: CounterpartSource } | { kind: 'refinement'; source: RefinementSource }) & {
    origin: { inspected: number; compared: number[]; view: WorkspaceView; scroll: { wide: number; narrow: number }; entry: string };
  }>();
  // 由父層保存，從推薦或局部調整返回時，入口按鈕才仍然可見、可接回焦點。
  const [moreOpen, setMoreOpen] = useState(false);
  // 只保留最近一次精修的復原點；換批或重設時清除。
  const [refined, setRefined] = useState<{ index: number; inspected: number; compared: number[]; baseline?: number }>();
  // 由推薦或主色調整建立的配對與其依據；index 指向清單位置，換批或重設時清空。編輯後 pairId 改變，依據即不再引用。
  const [recommended, setRecommended] = useState<{ index: number; evidence: CounterpartEvidence }[]>([]);
  // 返回原批次後要交回焦點的入口 id。
  const focusTaskEntry = useRef('');
  const worker = useRef<Worker | null>(null);
  const preview = useRef<HTMLIFrameElement>(null);
  const previewState = useRef(defaultPreviewState);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const specimens = useRef<HTMLDivElement>(null);
  const previewsArea = useRef<HTMLDivElement>(null);
  const listOffset = useRef({ wide: 0, narrow: 0 });
  const focusPreview = useRef(false);
  const revealResults = useRef(false);
  const focusExport = useRef(false);
  const focusGenerate = useRef(false);
  const workspace = useRef<HTMLElement>(null);
  const [importEpoch, setImportEpoch] = useState(() => new AbortController());
  const [paletteFeedback, setPaletteFeedback] = useState('');
  const paletteError = paletteFeedback !== '' && paletteFeedback !== 'Palette imported.';
  // 帶入結果的次數；批次未變但換了比較內容時，也要捲動並聚焦工作區。
  const [revealed, setRevealed] = useState(0);
  // 讀取本機版本是非同步的，完成時以最新清單判斷是否已有相同色票。
  const latestPalettes = useRef(palettes);
  latestPalettes.current = palettes;

  // 以當前語言即時呈現，避免切換語言時重新產生色票。
  const text = (message: string) => explorerText(locale, message);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = `${explorerText(locale, 'Palette Explorer')} · PaletteDiverge`;
  }, [locale]);

  useEffect(() => {
    // 新增候選或復原後，把焦點交給預覽。
    if (view === 'preview' && focusPreview.current) {
      focusPreview.current = false;
      previewHeading.current?.focus();
    }
  }, [view, inspected, palettes.length]);

  useEffect(() => {
    // 新一批結果渲染後才捲動，讓工作區頂端對齊視窗；不收合表單，反覆調整 seed 時仍可直接回去修改。
    if (!revealResults.current) return;
    revealResults.current = false;
    (narrow && previewHeading.current ? previewHeading.current : workspace.current)?.scrollIntoView({ block: 'start' });
    (previewHeading.current ?? document.getElementById('compare-title'))?.focus({ preventScroll: true });
  }, [runNumber, revealed]);

  useEffect(() => {
    // 匯出區在檢查檢視才渲染為可見，切換完成後再移交焦點。
    if (view === 'inspect' && focusExport.current) {
      focusExport.current = false;
      document.getElementById('export-format')?.focus();
    }
  }, [view]);

  // 桌面左欄和手機面板的清單寬度不同，各自保留垂直位置；清單隱藏時捲動無效，由左欄在顯示當下再呼叫。
  function restoreList() {
    specimens.current?.scrollTo({ top: listOffset.current[narrow ? 'narrow' : 'wide'] });
  }

  // 任務結束或換批後在繪製前復位。
  useLayoutEffect(restoreList, [task, runNumber, revealed]);

  // 色票選取只改變操作對象，不改動使用者已勾選的比較集合。
  function openPreview(index: number) {
    setCandidates((current) => ({ ...current, inspected: index }));
    switchView('preview');
    tools.current?.finishMobile('preview');
  }

  // 換檢視的唯一入口。窄畫面的清單浮在工作區上，換檢視時一併收起才看得到內容；
  // 桌面也清除開啟狀態，縮窄後才不會又蓋住剛選的預覽。
  function switchView(next: WorkspaceView) {
    setView(next);
    tools.current?.closeList();
  }

  // 讀檔可能晚於生成回覆，要和目前清單一起更新索引，不能使用讀檔前的清單。
  function appendCandidate(candidate: Candidate, focus = true) {
    focusPreview.current = focus;
    setCandidates((current) => ({ palettes: [...current.palettes, candidate], inspected: current.palettes.length }));
    switchView('preview');
  }

  const listFocus = useRef(false);
  useEffect(() => {
    // 由同一個斷點狀態決定顯隱，讓瀏覽器隱藏原入口前能先記下焦點。
    const query = matchMedia('(max-width: 48rem)');
    const update = () => {
      const focused = document.activeElement;
      listFocus.current = Boolean(query.matches
        ? focused?.closest('.tool-sidebar[data-open="false"] .candidate-list')
        : focused?.matches('.show-palettes, .tool-sidebar:has(#panel-list:not([hidden])) .close-panel'));
      setNarrow(query.matches);
    };
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // 跨尺寸時只替換即將消失的焦點，不改使用者正在看的候選或檢視。
  useLayoutEffect(() => {
    if (!listFocus.current) return;
    listFocus.current = false;
    // 桌面若仍開著工具，清單不可見，焦點改交給該工具的入口。
    document.querySelector<HTMLElement>(narrow ? '.show-palettes'
      : '.tool-bar [aria-expanded="true"], #panel-list:not([hidden]) .specimens button[aria-pressed="true"]')?.focus();
  }, [narrow]);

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
  // 推薦或精修工作區開啟時不生成（含鍵盤送出），否則新批次會取代返回時要復原的原批次。
  async function generate(event: FormEvent) {
    event.preventDefault();
    if (task || limitsMissing) return;
    setBusy(true);
    setMessage('');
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
      setRemovedBaseline(undefined);
      setRecommended([]);
      setRefined(undefined);
      listOffset.current = { wide: 0, narrow: 0 };
      switchView('preview');
      revealResults.current = candidates.length > 0;
      if (candidates.length > 0) tools.current?.showBatch();
      setRunNumber((number) => number + 1);
      const warnings = dual
        ? modes.flatMap((mode) => result.diagnostics[mode].warnings.map((warning) => `${mode}: ${warning}`))
        : result.diagnostics.warnings;
      for (const [side, findings] of Object.entries(result.integration?.diagnostics ?? {})) {
        if (findings?.status === 'checked' && findings.failures.length) {
          warnings.push(`${side} project rules: ${findings.failures.slice(0, 4).map(({ id, count }) => `${id} (${count})`).join(', ')}.`);
        }
      }
      setGeneration({ request: used, count: candidates.length, warnings, ...(originals && { originals }), ...(style && { style }) });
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
    const originals = appliedStyle && 'fileName' in appliedStyle.plan ? appliedStyle.plan.originals : undefined;
    const style = appliedStyle && 'style' in appliedStyle.plan ? appliedStyle.plan.style : undefined;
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
    active.postMessage({ schemaVersion: 1, ...currentRequest, ...(excluded && { exclude: excluded }) });
  }

  // 終止而非忽略計算，讓大批候選不會在取消後持續佔用 CPU。
  function cancel() {
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
    setMessage('Cancelled. Previous palettes are still available.');
  }

  // 同步作廢尚未回覆的讀取，避免新工作接收舊候選或錯誤。
  function invalidateImports() {
    importEpoch.abort();
    setImportEpoch(new AbortController());
    setPaletteFeedback('');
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
    setEnhanced(false);
    setIntegration(undefined);
    setRequirements({});
    setInspiration({ colors: [] });
    setLocks({});
    setLockError('');
    setAppliedStyle(undefined);
    invalidateImports();
    setCandidates({ palettes: [], inspected: 0 });
    setCompared([]);
    setRemovedBaseline(undefined);
    setRecommended([]);
    setRefined(undefined);
    setTask(undefined);
    setMoreOpen(false);
    listOffset.current = { wide: 0, narrow: 0 };
    switchView('preview');
    setGeneration(undefined);
    previewState.current = defaultPreviewState;
    setMessage('');
    setError('');
    setErrorDetails('');
  }

  // 風格整批取代模式、生成參數、鎖色、參考色與出處；專案設定、歷史排除與既有結果維持不動，生成仍需另行觸發。
  function applyStyle(plan: StylePlan) {
    setRequirements(({ project }) => project ? { project } : {});
    setAppliedStyle({ plan, previous: { mode, pairing, settings } });
    setMode(plan.mode);
    setSettings(plan.settings);
    setLocks(plan.locks);
    setLockError('');
    setInspiration({ colors: plan.anchors, attribution: plan.attribution });
    setMessage('Style settings applied. Generate to see palettes.');
  }

  // DESIGN.md 只帶入已核准的模式、鎖色、參考色與風格目標；seed 等生成參數不變，生成仍需另行觸發。
  // 快照等待的文件目標只在核對相同後解除。
  function applyDesign(plan: DesignPlan) {
    if (plan.styleProfile && canonicalHash(plan.styleProfile) === requirements.design?.hash) setRequirements(({ project }) => project ? { project } : {});
    setAppliedStyle({ plan, previous: { mode, pairing, settings } });
    setMode(plan.mode);
    if (plan.pairing) setPairing(plan.pairing);
    setLocks(plan.locks);
    setLockError('');
    setInspiration({ colors: plan.anchors, attribution: plan.attribution });
    setMessage('Design settings applied. Generate to see palettes.');
  }

  // 清除風格或文件帶入的鎖色與參考色，並還原套用前的模式與配對；只有風格改過生成參數，才一併還原。
  function resetStyle() {
    if (!appliedStyle) return;
    setMode(appliedStyle.previous.mode);
    setPairing(appliedStyle.previous.pairing);
    if (!('fileName' in appliedStyle.plan)) setSettings(appliedStyle.previous.settings);
    setLocks({});
    setLockError('');
    setInspiration({ colors: [] });
    setAppliedStyle(undefined);
    setMessage('fileName' in appliedStyle.plan ? 'Design settings cleared.' : 'Style settings cleared.');
    focusStyleEntry.current = 'fileName' in appliedStyle.plan ? designImportInput : styleBrowserButton;
  }

  useEffect(() => {
    // 重設風格後按鈕會消失，焦點交回風格入口，鍵盤使用者不會掉到頁首。
    if (!appliedStyle && focusStyleEntry.current) {
      if (focusStyleEntry.current === designImportInput) tools.current?.focusInput('import', designImportInput);
      else document.getElementById(focusStyleEntry.current)?.focus();
      focusStyleEntry.current = '';
    }
  }, [appliedStyle]);

  // 快照要求的專案設定只在載入同一份內容時解除，內容不同則維持暫停。解除後再移除設定屬於使用者的選擇，由限制摘要列出差異。
  function loadIntegration(profile?: IntegrationProfile) {
    setIntegration(profile);
    if (profile && canonicalHash(profile) === requirements.project?.hash) setRequirements(({ design }) => design ? { design } : {});
  }

  // 放棄要求的按鈕隨即消失，焦點交給生成按鈕；仍有其他要求時生成按鈕停用，改聚焦下一項的按鈕。
  function dropRequirement(key: keyof ExternalLimits) {
    setRequirements({ ...requirements, [key]: undefined });
    focusGenerate.current = true;
  }

  useEffect(() => {
    if (!focusGenerate.current) return;
    focusGenerate.current = false;
    (document.querySelector<HTMLElement>('#generate-button:not(:disabled)') ?? document.querySelector<HTMLElement>('#limit-requirements button'))?.focus();
  }, [requirements]);

  // 只在使用者確認後執行，內容已完整驗證。一次取代設定與候選，不啟動生成；推薦依據與精修復原點屬於舊工作，不還原。
  // 已載入的專案設定只有與快照相同時才保留，避免原本沒有的限制混入。
  function restoreWork({ snapshot, candidates }: Extract<RestoredSnapshot, { status: 'ready' }>) {
    const { mode, pairing, locks, anchors, attribution, excludeRejected, ...generationSettings } = snapshot.settings;
    const { style, external, batch } = snapshot;
    const keepsProject = Boolean(integration && external.project && canonicalHash(integration) === external.project.hash);
    invalidateImports();
    setMode(mode);
    setPairing(pairing);
    setSettings(generationSettings);
    setLocks(locks);
    setLockError('');
    setInspiration({ colors: anchors, attribution });
    setExcludeRejected(excludeRejected);
    // 快照不含套用前的設定，重設風格時停在快照的模式與參數。
    setAppliedStyle(style && { plan: { ...style, style: { id: style.id, name: style.name } }, previous: { mode, pairing, settings: generationSettings } });
    if (!keepsProject) setIntegration(undefined);
    setRequirements({ ...(external.project && !keepsProject && { project: external.project }), ...(external.design && { design: external.design }) });
    previewState.current = defaultPreviewState;
    setCandidates({ palettes: candidates, inspected: snapshot.inspected });
    setCompared(snapshot.compared);
    setBaseline(snapshot.baseline ?? snapshot.compared[0]);
    setRemovedBaseline(undefined);
    setRecommended([]);
    setRefined(undefined);
    setGeneration(batch && { ...batch, warnings: [] });
    listOffset.current = { wide: 0, narrow: 0 };
    switchView('preview');
    setError('');
    setErrorDetails('');
    setMessage('Snapshot restored. Contrast was checked again and nothing was generated.');
    projects.dismissOffer();
    revealResults.current = true;
    setRunNumber((number) => number + 1);
  }

  // 選取的版本以副本加入清單並取代比較勾選；清單中已有相同色票時沿用，反覆比較不會累積重複項目。
  function compareVersions(versions: { theme: Candidate; name: string }[]) {
    const next = [...latestPalettes.current];
    const indexes: number[] = [];
    for (const { theme, name } of versions) {
      let index = next.findIndex((candidate, position) => !indexes.includes(position) && candidateKey(candidate) === candidateKey(theme));
      if (index < 0) index = next.push(theme) - 1;
      versionNames.current.set(next[index], name);
      indexes.push(index);
    }
    setCandidates({ palettes: next, inspected: indexes[0] });
    setCompared(indexes.toSorted((a, b) => a - b));
    setBaseline(indexes[0]);
    setRemovedBaseline(undefined);
    switchView('compare');
    setMessage('Saved versions added to the comparison. The saved copies are not changed.');
    revealResults.current = true;
    setRevealed((number) => number + 1);
  }

  // 只提示其他檔案的入口，不代替使用者把資料套用到其他工具。
  async function importPalette(file?: File) {
    if (!file) return;
    const origin = document.activeElement;
    setPaletteFeedback('');
    let palette: Candidate;
    try {
      const source = await file.text();
      if (importEpoch.signal.aborted) return;
      const value: unknown = JSON.parse(source);
      if (value && typeof value === 'object' && !('tokens' in value || 'pairId' in value)) {
        if ('entries' in value) return setPaletteFeedback('Import history JSON in History.');
        if ('modes' in value) return setPaletteFeedback('Load project settings in Projects.');
        if ('colors' in value) return setPaletteFeedback('Import color datasets in Dataset.');
        if (Object.keys(value).length && locksSchema.safeParse(value).success) return setPaletteFeedback('Load lock files in Advanced generation.');
      }
      palette = value && typeof value === 'object' && 'pairId' in value ? importThemePair(value) : parsePaletteFile(value);
    } catch (failure) {
      if (importEpoch.signal.aborted) return;
      setPaletteFeedback(failure instanceof SyntaxError ? 'Invalid JSON. Check the file and try again.' : 'Choose a valid palette or theme pair JSON file.');
      return;
    }
    const focus = canFocusTool('import', origin);
    appendCandidate(palette, focus && !matchMedia('(max-width: 48rem)').matches);
    if (focus) tools.current?.finishMobile('preview');
    setPaletteFeedback('Palette imported.');
  }

  // 兩種來源都只改生成條件；手機收起工具後直接核對摘要。
  function applyAnchors(colors: string[], attribution?: Attribution) {
    setInspiration({ colors, attribution });
    tools.current?.finishMobile('limits');
  }

  // 鎖色檔代表一整組設定，成功時取代全部鎖色；任何失敗都保留原鎖色，避免半套用。
  async function importLocks(file: File) {
    setLockError('');
    if (file.size > 64 * 1024) {
      setLockError('Lock file exceeds 64 KiB.');
      return;
    }
    let value: unknown;
    try {
      const source = await file.text();
      if (importEpoch.signal.aborted) return;
      value = JSON.parse(source);
    } catch {
      if (importEpoch.signal.aborted) return;
      setLockError('Lock file is not valid JSON.');
      return;
    }
    const parsed = locksSchema.safeParse(value);
    if (!parsed.success) {
      setLockError('Lock file must map color roles to HEX values.');
      return;
    }
    setLocks(parsed.data);
  }

  // 引擎依主題模式決定文字明暗，鎖定背景卻不隨模式改變；兩者不符時候選必定全數落選，所以生成前先提示。
  // 只提示不自動切換，保留使用者刻意這樣設定的空間。明暗以黑、白何者對比較高判斷，與引擎選文字色的方向一致。
  const lockedBackground = hexSchema.safeParse(locks.background ?? '');
  const backgroundTone = lockedBackground.success
    ? contrastRatio('#000000', lockedBackground.data) > contrastRatio('#ffffff', lockedBackground.data) ? 'light' : 'dark'
    : undefined;
  const lockModeHint = !backgroundTone ? ''
    : mode === 'both' ? 'A locked background applies to both themes, so one side cannot pass. Use a single theme mode.'
    : backgroundTone === mode ? ''
    : backgroundTone === 'light' ? 'The locked background is light. Switch the theme mode to Light before generating.'
    : 'The locked background is dark. Switch the theme mode to Dark before generating.';

  // 相似風格的目標只涵蓋套用時的模式；之後若改了模式，請求不帶目標，以免整個請求因缺模式被拒。
  const styleProfile = appliedStyle?.plan.styleProfile && mode === appliedStyle.plan.mode ? appliedStyle.plan.styleProfile : undefined;

  // 送往 Worker 的請求，也用來說明哪些設定尚未反映在目前結果；歷史排除在生成當下才讀取，另外處理。
  const currentRequest = {
    mode, ...settings, ...(mode === 'both' && { pairing }),
    ...(anchors.length && (mode !== 'both' || pairing === 'paired') && { anchors }),
    ...(integration && { integration }),
    ...(styleProfile && { styleProfile }),
    locks: activeLocks.length ? Object.fromEntries(activeLocks) : undefined,
  };

  // 套用後若鎖色或參考色與風格不同（手改、匯入鎖色、改用圖片或資料集），標示為自訂。
  const styleCustomized = appliedStyle && (canonicalJson(Object.fromEntries(activeLocks)) !== canonicalJson(appliedStyle.plan.locks)
    || canonicalJson(anchors) !== canonicalJson(appliedStyle.plan.anchors));

  const activeCandidate = palettes[inspected];
  const request = generation && inspected < generation.count ? generation.request : undefined;
  const activePair = activeCandidate && 'pairId' in activeCandidate ? activeCandidate : undefined;
  const activePalette = activeCandidate && ('pairId' in activeCandidate ? activeCandidate[editMode] : activeCandidate);
  const anchorMatch = activePalette && request?.seed === activePalette.seed && request.anchors?.length
    ? closestAnchor(activePalette.tokens.accent.hex, request.anchors) : undefined;
  // 偏差一律以產生該批結果的請求目標對目前色值即時計算：編輯後隨之更新，不帶風格的新請求則不顯示任何分數。
  const styleMatchFor = (palette: Palette, index: number) => {
    const targets = generation && index < generation.count ? generation.request.styleProfile?.modes[palette.mode] : undefined;
    return targets && matchStyle(targets, palette);
  };
  const activeStyle = activePalette && styleMatchFor(activePalette, inspected);
  // 只對套用文件設定後生成的結果比對：同角色 HEX 相同為原色，不同為調整；文件沒有該模式的角色時整側為衍生。
  const activeOriginals = activePalette && generation?.originals && inspected < generation.count
    ? Object.entries(generation.originals[activePalette.mode] ?? {}) as [TokenRole, string][] : undefined;
  const selectedPalettes = compared.map((index) => palettes[index]);
  const shownSegment = Math.min(segment, Math.max(compared.length - 1, 0));
  // 勾選變動只影響比較檢視，單組預覽沿用目前候選。
  const comparison = view === 'compare' ? compared : undefined;
  const visibleNumbers = useMemo(() => !comparison ? (activeCandidate ? [inspected] : [])
    : narrow ? comparison.slice(shownSegment, shownSegment + 1) : comparison, [activeCandidate, inspected, comparison, narrow, shownSegment]);
  const visiblePalettes = useMemo(() => visibleNumbers.map(index => palettes[index]), [visibleNumbers, palettes]);
  const previewIncludesPair = visiblePalettes.some((candidate) => 'pairId' in candidate);
  const summaries = useMemo(() => summarizeCandidates(palettes.slice(0, generation?.count ?? 0)
    .flatMap((palette) => 'pairId' in palette ? [palette.dark, palette.light] : [palette]), locale), [palettes, generation?.count, locale]);
  const project = useMemo(() => integration && palettes.flatMap((candidate) => 'pairId' in candidate ? [candidate.dark, candidate.light] : [candidate])
    .map((palette) => inspectProjectPalette(palette, integration)), [integration, palettes]);
  // 歷史以新到舊排列，每組取第一筆作為目前狀態；匯入留下的同組舊紀錄不影響顯示。
  const decisions = useMemo(() => {
    const current = new Map<string, HistoryStatus>();
    for (const { theme, status } of history.entries) {
      const key = candidateKey(theme);
      if (!current.has(key)) current.set(key, status);
    }
    return current;
  }, [history]);
  const activeProject = project?.find(({ id, mode }) => id === activePalette?.id && mode === activePalette.mode);
  const previewOptions = useMemo(() => ({ template, vision, enhanced, project }), [template, vision, enhanced, project]);
  // 名稱的位置依檢視決定：比較時放進 iframe 各欄，單組預覽只寫在上方，避免重複。
  const previewDocument = useMemo(() => visiblePalettes.length > 0 ? renderPreview(visiblePalettes, true, undefined,
    { ...previewOptions, numbers: visibleNumbers.map((index) => index + 1), ...(comparison && { summaries }) }) : '',
  [visiblePalettes, visibleNumbers, previewOptions, comparison, summaries]);
  // 只有後台版型用得到後台角色；來源與失敗統計沿用共用套件，這裡只組字。
  const admin = template === 'admin' && visiblePalettes.length > 0 ? adminThemeSummary(visiblePalettes, project) : undefined;
  // 檢查頁期間不顯示狀態，回到預覽時才寫入播報區。
  const adminLine = view !== 'inspect' ? admin : undefined;
  const generatedMessage = generation && (locale === 'zh-TW'
    ? `找到 ${generation.count}／${generation.request.count} 組${generation.request.mode === 'both' ? '主題配對' : '色票'}。`
    : `${generation.count} of ${generation.request.count} ${generation.request.mode === 'both' ? 'theme pairs' : 'palettes'} found.`);
  const status = message ? text(message) : error ? '' : [generatedMessage, locale === 'en' && generation?.warnings.join(' ')].filter(Boolean).join(' ');

  const captionOf = (index: number) => `${text('pairId' in palettes[index] ? 'Theme pair' : 'Palette')} ${index + 1}`;
  const titleOf = (index: number) => {
    const name = versionNames.current.get(palettes[index]);
    return name ? `${captionOf(index)} (${name})` : captionOf(index);
  };
  const activeCaption = activeCandidate ? captionOf(inspected) : '';
  const comparisonCandidates = useMemo(() => compared.map((index) => ({ index, title: titleOf(index), theme: palettes[index] })), [compared, palettes, locale]);
  // 復原精修會讓清單變短，編號與長度可能重複，因此一併以候選身分區分。
  const messageKey = `${runNumber}:${inspected}:${palettes.length}:${activeCandidate ? candidateKey(activeCandidate) : ''}`;
  const activeDecision = activeCandidate && decisions.get(candidateKey(activeCandidate));
  // 推薦依據只在配對身分與兩側色值都相符時引用；編輯後只留說明，不顯示舊分數。
  const pairEvidence = activePair && recommended.find(({ index }) => index === inspected)?.evidence;
  const recommendedEntry = pairEvidence && 'report' in pairEvidence ? pairEvidence : undefined;
  const recommendedEvidence = recommendedEntry && findCounterpartEvidence(activePair!, recommendedEntry.report);
  const adjustedAccent = pairEvidence && 'adjusted' in pairEvidence && pairEvidence.adjusted.pairId === activePair!.pairId ? pairEvidence.adjusted : undefined;

  // 每組只留一個目前狀態：同一交易內移除同組舊紀錄，按到目前狀態即撤銷。
  // 以交易內讀到的紀錄判斷是否撤銷，另一分頁剛改過時也不會誤判。寫入失敗只顯示訊息，不影響預覽、勾選與檢視。
  async function record(status: HistoryStatus) {
    const theme = activeCandidate;
    if (!theme) return;
    const key = candidateKey(theme);
    let undone = false;
    try {
      setHistory(await accessHistory((current) => {
        undone = current.entries.find((entry) => candidateKey(entry.theme) === key)?.status === status;
        const others = current.entries.filter((entry) => candidateKey(entry.theme) !== key);
        return { ...current, entries: undone ? others : [{ id: createEntryId(), createdAt: new Date().toISOString(), status, theme }, ...others] };
      }));
      setDecision({ key: messageKey, status, undone });
    } catch {
      setDecision({ key: messageKey });
    }
  }

  // 以畫面上目前的色值（含編輯）作為固定側；配對須指明保留哪一側，摘要另以模式標示。原批次的狀態留給返回時復原。
  // 一般生成進行中不進入：生成完成會替換整批候選，返回時無法復原原選取。
  function openCounterpart(keep: Mode) {
    if (!activeCandidate || busy) return;
    const palette = 'pairId' in activeCandidate ? activeCandidate[keep] : activeCandidate;
    openTask({ kind: 'counterpart', source: { palette, keep, label: activeCaption } }, `counterpart-${keep}`);
  }

  // 以畫面上目前的色值（含編輯）作為精修來源；生成時鎖定的角色預設仍鎖定，匯入或精修過的候選沒有生成請求，不帶鎖定。
  function openRefinement() {
    if (!activeCandidate || busy) return;
    openTask({ kind: 'refinement', source: {
      theme: activeCandidate, side: activePalette!.mode, label: activeCaption, locks: Object.keys(request?.locks ?? {}) as TokenRole[],
    } }, 'refine-entry');
  }

  // 兩種工作區共用的進入流程：先記下原批次的狀態與入口按鈕。
  function openTask(next: { kind: 'counterpart'; source: CounterpartSource } | { kind: 'refinement'; source: RefinementSource }, entry: string) {
    setMessage('');
    setTask({ ...next, origin: { inspected, compared, view, scroll: { ...listOffset.current }, entry } });
  }

  // 返回不改動清單內容，只還原進入前的選取、比較勾選、檢視與捲動，焦點交回原入口。
  function leaveTask() {
    if (!task) return;
    const { origin } = task;
    setCandidates((current) => ({ ...current, inspected: origin.inspected }));
    setCompared(origin.compared);
    switchView(origin.view);
    listOffset.current = origin.scroll;
    focusTaskEntry.current = origin.entry;
    setTask(undefined);
  }

  // 確認後才把結果加到清單末端；原批次、比較勾選與歷史都不動，決策也不複製到新候選。
  function finishTask(candidate: Candidate) {
    setCompared(task!.origin.compared);
    listOffset.current = task!.origin.scroll;
    setTask(undefined);
    appendCandidate(candidate);
  }

  // 推薦或主色調整的配對另外記下依據，供檢查頁引用。
  function establishCounterpart(pair: ThemePair, evidence: CounterpartEvidence) {
    setRecommended((current) => [...current, { index: palettes.length, evidence }]);
    finishTask(pair);
    setMessage('adjusted' in evidence ? 'Theme pair created with an adjusted accent. The original batch is unchanged.'
      : 'Theme pair created from the recommendation. The original batch is unchanged.');
  }

  // 精修結果不帶來源的推薦依據、風格分數或決策；記下復原點，只保留最近一次。
  function confirmRefinement(candidate: Candidate) {
    const { inspected, compared } = task!.origin;
    setRefined({ index: palettes.length, inspected, compared, baseline });
    finishTask(candidate);
    setMessage('Refined palette added. The original is unchanged.');
  }

  // 只移除該次新增的候選，並還原精修前的選取與比較勾選；之後加入的候選往前遞補，歷史紀錄不動。
  function undoRefinement() {
    if (!refined) return;
    const { index } = refined;
    setCandidates((current) => ({ palettes: current.palettes.filter((_, position) => position !== index), inspected: refined.inspected }));
    setRecommended((current) => current.map((entry) => entry.index > index ? { ...entry, index: entry.index - 1 } : entry));
    setCompared(refined.compared);
    setBaseline(refined.baseline);
    setRemovedBaseline(undefined);
    setRefined(undefined);
    focusPreview.current = true;
    switchView('preview');
    setMessage('Refinement undone. Saved history is unchanged.');
  }

  // 勾選清單的唯一入口。基準固定在第一個勾選的候選，後來勾選較前面的候選不會悄悄換掉它。
  function toggleCompared(index: number, checked: boolean) {
    const next = checked ? [...compared, index].sort((a, b) => a - b) : compared.filter((item) => item !== index);
    setCompared(next);
    if (baseline === undefined || !next.includes(baseline)) setBaseline(next[0]);
    setRemovedBaseline(!checked && index === baseline && compared.length > 1 ? index : undefined);
  }

  useEffect(() => {
    // 工作區切回清單後才有入口按鈕可聚焦；捲動位置一併還原。
    if (task || !focusTaskEntry.current) return;
    document.getElementById(focusTaskEntry.current)?.focus();
    focusTaskEntry.current = '';
  }, [task]);

  // 匯出沿用檢查檢視的格式與複製／下載流程，這裡只負責把使用者帶過去。
  function openExport() {
    if (view === 'inspect') {
      document.getElementById('export-format')?.focus();
      return;
    }
    focusExport.current = true;
    switchView('inspect');
  }

  // 單張預覽只匯出目前色票；比較匯出全部勾選，窄畫面只顯示其中一組時也一樣，編號須跟著匯出的集合。
  function downloadPreview() {
    const numbers = (view === 'compare' ? compared : visibleNumbers).map((index) => index + 1);
    const url = URL.createObjectURL(new Blob([renderPreview(view === 'compare' ? selectedPalettes : visiblePalettes, false, undefined, { ...previewOptions, numbers, summaries })], { type: 'text/html' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `palette-${template}.html`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  useEffect(() => {
    // 比較區寬度會隨視窗與勾選數改變；只在真的需要橫向捲動時顯示提示。
    const area = previewsArea.current;
    if (!area) {
      setOverflowing(false);
      return;
    }
    const observer = new ResizeObserver(() => setOverflowing(area.scrollWidth > area.clientWidth + 1));
    observer.observe(area);
    return () => observer.disconnect();
  }, [view, visiblePalettes.length]);

  useEffect(() => {
    // 預覽文件或檢視一換，舊數字就不再成立；新文件載入後會自行回報。
    setHiddenBelow(0);
  }, [previewDocument, view]);

  useEffect(() => {
    // 只有桌面比較需要捲動提示；窄畫面一次一組，其他檢視的回報一律忽略。
    if (view !== 'compare' || narrow) return;
    const showHidden = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (event.source !== preview.current?.contentWindow || !data || typeof data !== 'object'
        || !('type' in data) || data.type !== 'palette-preview-visibility'
        || !('hidden' in data) || typeof data.hidden !== 'number' || !Number.isInteger(data.hidden) || data.hidden < 0) return;
      setHiddenBelow(data.hidden);
    };
    window.addEventListener('message', showHidden);
    return () => window.removeEventListener('message', showHidden);
  }, [view, narrow]);

  const distances = modes.map((mode) => {
    const samples = selectedPalettes.flatMap((candidate) => 'pairId' in candidate ? [candidate[mode]] : candidate.mode === mode ? [candidate] : []);
    return samples.flatMap((palette, index) => samples.slice(index + 1).map((other) => distance(palette.fingerprint, other.fingerprint)));
  });

  // 比較區上方只留一行：各主題的最小色距，加上下方還沒捲到的組數。
  const comparisonInfo = view !== 'compare' ? [] : [
    ...distances.flatMap((values, index) => values.length > 0 ? [<span key={modes[index]}>
      {text('Minimum selected distance')} ({locale === 'en' ? modes[index] : text(index === 0 ? 'Dark' : 'Light')}): <strong>{Math.min(...values).toFixed(3)}</strong>
    </span>] : []),
    ...(!narrow && hiddenBelow > 0 ? [<span key="below">{text(hiddenBelow === 1
      ? '{count} more compared palette below. Scroll inside the comparison to see it.'
      : '{count} more compared palettes below. Scroll inside the comparison to see them.').replace('{count}', String(hiddenBelow))}</span>] : []),
  ];
  // 單組預覽的名稱併在「正在預覽」後面；匯入的色票沒有摘要，就只顯示編號。
  const previewingDetails = (activePair ? [activePair.dark, activePair.light] : activePalette ? [activePalette] : []).flatMap((palette) => {
    const summary = summaries.find(({ id, mode }) => id === palette.id && mode === palette.mode);
    if (!summary) return [];
    const side = activePair ? `${text(palette.mode === 'dark' ? 'Dark' : 'Light')}${locale === 'zh-TW' ? '：' : ': '}` : '';
    return [`${side}${summary.label}`, ...(summary.nearest ? [`${text('Nearest distance')} ${summary.nearest.distance.toFixed(3)}`] : [])];
  });

  // 桌面左欄和窄畫面面板共用同一份節點；推薦與局部調整期間卸下，避免切換到與工作對象無關的候選。
  const candidateList = palettes.length > 0 && !task && (
    <div className="candidate-list">
      <p className="metadata" role="status">{removedBaseline !== undefined && palettes[removedBaseline] && (compared.length > 1 && baseline !== undefined
        ? (locale === 'zh-TW' ? `已移除${captionOf(removedBaseline)}，改以${captionOf(baseline)} 為比較基準。` : `${captionOf(removedBaseline)} was removed. ${captionOf(baseline)} is now the baseline.`)
        : locale === 'zh-TW' ? `已移除${captionOf(removedBaseline)}。請至少勾選兩組才能比較差異。` : `${captionOf(removedBaseline)} was removed. Check at least two palettes to compare differences.`)}</p>
      <div className="specimens" ref={specimens} onScroll={({ currentTarget: row }) => {
        // 跨斷點時版面先變、狀態後到；期間因高度縮短而產生的捲動不是使用者操作，不可記錄。
        if (!row.clientWidth || narrow !== matchMedia('(max-width: 48rem)').matches) return;
        listOffset.current[narrow ? 'narrow' : 'wide'] = row.scrollTop;
      }}>
        <p className="metadata">{text('Pick a palette to preview it. Check up to four to compare.')}</p>
      {palettes.map((candidate, index) => {
        const pair = 'pairId' in candidate;
        const samples = pair ? [candidate.dark, candidate.light] : [candidate];
        const caption = `${text(pair ? 'Theme pair' : 'Palette')} ${index + 1}`;
        const cardDecision = decisions.get(candidateKey(candidate));
        const cardStyle = samples.map((palette) => styleMatchFor(palette, index)).filter(Boolean);
        return (
          <div className="specimen" key={index} data-decision={cardDecision}>
            <button type="button" aria-label={locale === 'zh-TW' ? `預覽${caption}${cardDecision ? `，${text(cardDecision)}` : ''}`
              : `Preview ${caption.toLowerCase()}${cardDecision ? `, ${cardDecision}` : ''}`} aria-pressed={index === inspected} onClick={() => openPreview(index)}>
              {samples.map((palette) => (
                <span className="ribbon" key={palette.mode} aria-hidden="true">
                  {specimenRoles.map((role) => (
                    <span key={role} style={{ '--swatch': palette.tokens[role].hex } as CSSProperties} />
                  ))}
                </span>
              ))}
              <span className="specimen-caption">{caption}</span>
            </button>
            <span className="specimen-result">{text(samples.every((palette) => palette.contrast.every((pair) => pair.pass)) ? 'Pass' : 'Needs review')}
              {cardDecision && <> · <strong className="specimen-decision">{text(cardDecision === 'accepted' ? 'Accepted' : cardDecision === 'rejected' ? 'Rejected' : 'Saved')}</strong></>}
              {versionNames.current.has(candidate) && ` · ${versionNames.current.get(candidate)}`}
              {cardStyle.map((match, side) => <span key={side}> · {match!.deviation === null ? text('Style not comparable')
                : `${text('Style deviation')} ${match!.deviation.toFixed(3)}`}</span>)}</span>
            <label className="compare-choice"><input
              type="checkbox" aria-label={locale === 'zh-TW' ? `比較候選 ${index + 1}` : `Compare candidate ${index + 1}`}
              checked={compared.includes(index)}
              disabled={!compared.includes(index) && compared.length === 4}
              onChange={(event) => toggleCompared(index, event.currentTarget.checked)}
            /> {text('Compare')}</label>
          </div>
        );
      })}
      </div>
    </div>
  );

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
        {projects.offer && <SnapshotOffer project={projects.offer} busy={busy || Boolean(task)} onReview={() => setSnapshotReview(projects.offer)} onDismiss={() => {
          projects.dismissOffer();
          document.getElementById('explore-title')?.focus();
        }} />}
        <div className="workbench">
          <section className="explore" aria-labelledby="explore-title">
            <form onSubmit={generate} aria-labelledby="explore-title" autoComplete="off">
              <div className="generation-fields">
               <h2 id="explore-title" tabIndex={-1}>{text('Explore')}</h2>
               <label>{text('Theme mode')}<select value={mode} onChange={(event) => setMode(event.currentTarget.value as ThemeRequest['mode'])}>
                 <option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option><option value="both">{text('Both')}</option>
              </select></label>
               {mode === 'both' && <div><label>{text('Pairing')}<select aria-describedby="pairing-help" value={pairing} onChange={(event) => setPairing(event.currentTarget.value as ThemePair['strategy'])}>
                 <option value="paired">{text('Brand paired')}</option><option value="independent">{text('Independent')}</option>
                </select></label></div>}
               <div>
                 <label htmlFor="seed">{text('Seed')}</label>
                 <div className="seed-row">
                   <input id="seed" name="seed" spellCheck={false} aria-describedby="seed-help" value={settings.seed} required onChange={(event) => setSettings({ ...settings, seed: event.currentTarget.value })} />
                   <button type="button" onClick={() => setSettings({ ...settings, seed: crypto.getRandomValues(new Uint32Array(1))[0].toString(16) })}>{text('Randomize')}</button>
                 </div>
                </div>
                <div>
                  <label>{text('Results')}<input name="count" aria-describedby="budget-help results-range" type="number" min="1" max="32" value={Number.isNaN(settings.count) ? '' : settings.count} required onChange={(event) => setSettings({ ...settings, count: event.currentTarget.valueAsNumber })} /></label>
                  <p className="input-rule" id="results-range">{text('Enter an integer from 1–32.')}</p>
                </div>
                <div className="actions generation-actions">
                  <button type="submit" id="generate-button" className="primary-button" disabled={busy || Boolean(task) || limitsMissing} aria-describedby={limitsMissing ? 'limit-requirements' : undefined}>{text('Generate')}</button>
                  <button type="button" onClick={reset}>{text('Reset')}</button>
                  {busy && <button type="button" onClick={cancel}>{text('Cancel')}</button>}
                  <span role="status">{busy && text('Generating palettes…')}</span>
                </div>
              </div>
              <div className="generation-extras">
               <details className="generation-advanced disclosure" onInvalid={(event) => { event.currentTarget.open = true; }}>
                  <summary>{text('Advanced generation')}{(activeLocks.length > 0 || excludeRejected || settings.candidates !== defaultSettings.candidates || settings.harmony !== defaultSettings.harmony) && ` · ${text('Active')}`}{lockModeHint && <strong className="summary-alert"> · {text('Theme mode mismatch')}</strong>}</summary>
                  <div className="numeric">
                    <div>
                      <label>{text('Candidates')}<input name="candidates" aria-describedby="budget-help candidates-range" type="number" min="1" max="4096" value={Number.isNaN(settings.candidates) ? '' : settings.candidates} required onChange={(event) => setSettings({ ...settings, candidates: event.currentTarget.valueAsNumber })} /></label>
                      <p className="input-rule" id="candidates-range">{text('Enter an integer from 1–4096.')}</p>
                    </div>
                    <div><label>{text('Harmony')}<select name="harmony" aria-describedby="harmony-help" value={settings.harmony} onChange={(event) => setSettings({ ...settings, harmony: event.currentTarget.value })}>
                      {harmonySchema.options.map((harmony) => <option key={harmony} value={harmony}>{text(harmony)}</option>)}
                    </select></label><p id="harmony-help" className="field-help">{text('Changes the hue relationship between accent colors.')}</p></div>
                  </div>
                 <fieldset>
                   <legend>{text('Lock a color')}</legend>
                   <p>{text('Locked colors stay fixed. Leave them blank to let the generator choose.')}</p>
                   <label>{text('Background HEX')}<input value={locks.background ?? ''} pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?" placeholder="#181818"
                      aria-describedby={lockModeHint ? 'hex-rule lock-mode-hint' : 'hex-rule'} onChange={(event) => { setLocks({ ...locks, background: event.currentTarget.value }); setLockError(''); }} /></label>
                   <p id="lock-mode-hint" role="status" className="lock-mode-hint" hidden={!lockModeHint}>{text(lockModeHint)}</p>
                    <label>{text('Accent HEX')}<input aria-describedby="hex-rule" value={locks.accent ?? ''} pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?" placeholder="#a7b8fa" onChange={(event) => { setLocks({ ...locks, accent: event.currentTarget.value }); setLockError(''); }} /></label>
                    <p className="input-rule" id="hex-rule">{text('Use #RRGGBB or #RRGGBBAA.')}</p>
                   <label className="import">{text('Import lock JSON')}<input type="file" accept=".json,application/json" aria-invalid={Boolean(lockError)}
                     aria-describedby={lockError ? 'lock-file-error' : undefined} onChange={(event) => {
                       const file = event.currentTarget.files?.[0];
                       event.currentTarget.value = '';
                       if (file) void importLocks(file);
                     }} /></label>
                   {otherLocks.length > 0 && <ul aria-label={text('Other locked roles')} className="anchor-swatches">
                     {otherLocks.map(([role, hex]) => <li key={role}>
                       <span aria-hidden="true" style={{ backgroundColor: hex }} />{role} {hex}
                       <button type="button" aria-label={`${text('Remove lock')} ${role}`} onClick={() => {
                         setLocks(Object.fromEntries(Object.entries(locks).filter(([key]) => key !== role)) as Locks);
                         setLockError('');
                       }}>×</button>
                     </li>)}
                   </ul>}
                 </fieldset>
                 <label><input type="checkbox" checked={excludeRejected} onChange={(event) => setExcludeRejected(event.currentTarget.checked)} /> {text('Exclude rejected history')}</label>
                  <p className="field-help">{text('Uses the decisions in History. Project favorites have no effect.')}</p>
                </details>
                  <details className="disclosure generation-help">
                    <summary>{text('Generation help')}</summary>
                    <p id="seed-help" className="field-help">{text('Reuse a seed with the same settings to reproduce a run.')}</p>
                    <p id="budget-help" className="field-help">{text('Candidates are attempts; results are the maximum number of palettes shown.')}</p>
                    {mode === 'both' && <p id="pairing-help" className="field-help">{text('Paired themes share a brand direction. Independent themes are generated separately.')}</p>}
                  </details>
                  <StylePicker busy={busy} onApply={applyStyle} reference={activeCandidate && { label: activeCaption, sides: activePair ? { dark: activePair.dark, light: activePair.light } : { [activePalette!.mode]: activePalette } }} current={{
                    mode, pairing, settings, locks: Object.fromEntries(activeLocks), anchors,
                    project: integration,
                  }} />
                  {appliedStyle && <div className="actions">
                    <p className="metadata" role="status">{'fileName' in appliedStyle.plan
                      ? <>{text('Design:')} <span translate="no">{appliedStyle.plan.fileName}</span>{' · '}{text(designStrategyLabels[appliedStyle.plan.strategy])}</>
                      : <>{text('Style:')} <span lang="zh-TW">{appliedStyle.plan.style.name}</span>
                        {' · '}{text(appliedStyle.plan.approach === 'keep' ? 'Keep source colors' : appliedStyle.plan.approach === 'similar' ? 'Similar style' : 'Extend freely')}</>}
                      {appliedStyle.plan.styleProfile && !styleProfile && <> · {text('Style targets are off in this theme mode')}</>}
                      {styleCustomized && <> · <strong>{text('Customized')}</strong></>}</p>
                    <button type="button" onClick={resetStyle}>{text('fileName' in appliedStyle.plan ? 'Clear design settings' : 'Reset style')}</button>
                  </div>}
              <ActiveLimits locks={activeLocks} integration={integration} excludeRejected={excludeRejected} request={currentRequest} generation={generation}
                defaults={defaultSettings} attribution={anchors.length && !currentRequest.anchors ? undefined : attribution}
                onRemoveAnchors={() => setInspiration({ colors: [] })}
                requirements={requirements} documentLoaded={Boolean(appliedStyle && 'fileName' in appliedStyle.plan && styleProfile)}
                onChoose={key => key === 'project' ? tools.current?.focusInput('projects', 'project-settings') : tools.current?.focusInput('import', designImportInput)}
                onClearProject={() => dropRequirement('project')} onClearDesign={() => dropRequirement('design')} />
              </div>
              <p role="alert" id="lock-file-error" className="error" hidden={!lockError}>{text(lockError)}</p>
            </form>
          </section>
          <FileReadScope.Provider value={importEpoch.signal}>
          <ExplorerTools ref={tools} narrow={narrow} onShowList={restoreList}
            title={task ? text('Selected colors') : `${text('Palette candidates')}${palettes.length > 0 ? (locale === 'zh-TW' ? `（${palettes.length}）` : ` (${palettes.length})`) : ''}`}
            list={candidateList || undefined}
            fallback={activeCandidate ? <RoleColors theme={activeCandidate} /> : <p>{text('Generate or import to list palettes here.')}</p>}
            panels={{
            image:
              <Inspiration seed={settings.seed} available={mode !== 'both' || pairing === 'paired'}
                onUse={applyAnchors} />,
            dataset:
              <ColorDataset available={mode !== 'both' || pairing === 'paired'}
                onUse={applyAnchors} />,
            import:
            <>
              <label className="import">{text('Import palette JSON')}<input type="file" accept=".json,application/json" disabled={busy || Boolean(task)}
                aria-invalid={paletteError} aria-describedby={paletteError ? 'palette-import-help palette-import-error' : 'palette-import-help'} onChange={(event) => {
                void importPalette(event.currentTarget.files?.[0]);
                event.currentTarget.value = '';
              }} /></label>
              <p id="palette-import-help" className="field-help">{text('Append one palette or theme pair as a new candidate and preview it.')}
                {narrow && ` ${text('Importing closes this panel. Cancelling keeps it open.')}`}</p>
              <p id="palette-import-error" role="alert" className="error" hidden={!paletteError}>{paletteError && text(paletteFeedback)}</p>
              <p role="status" hidden={paletteError || !paletteFeedback}>{!paletteError && text(paletteFeedback)}</p>
              <DesignImport busy={busy} onApply={applyDesign} current={{ mode, pairing, locks: Object.fromEntries(activeLocks), anchors }} />
            </>,
            projects:
            <>
              <ProjectPanel workspace={projects} busy={busy || Boolean(task)} onDraft={setVersionDraft} onReview={setSnapshotReview} onCompare={compareVersions}
                capture={() => captureSnapshot({ settings, mode, pairing, locks, anchors, attribution, excludeRejected, style: appliedStyle?.plan, integration, requirements,
                  palettes, inspected, compared, baseline, generation })}
                onOpen={(theme, name) => {
                  versionNames.current.set(theme, name);
                  appendCandidate(theme);
                }} />
              <h3>{text('Project settings')}</h3>
              <p className="field-help">{text('A local profile adds project contrast or color rules to generation and validation.')}</p>
              <LocalJson id="project-settings" label={text('Project settings JSON')} disabled={busy} parse={parseIntegrationProfile} onChange={loadIntegration} />
              <p className="metadata" role="status">{integration ? (locale === 'zh-TW'
                ? `已載入專案設定：${modes.filter((side) => integration.modes[side]).map((side) => text(side === 'dark' ? 'Dark' : 'Light')).join('、')}。`
                : `Project settings loaded: ${Object.keys(integration.modes).join(', ')}.`) : text('No project settings loaded.')}</p>
              {integration && <button type="button" disabled={busy} onClick={() => setIntegration(undefined)}>{text('Remove project settings')}</button>}
            </>,
            history:
              <HistoryPanel history={history} busy={busy || Boolean(task)} onHistory={setHistory} onOpen={(theme) => appendCandidate(restoreTheme(theme))}
                onSave={(theme, label) => setVersionDraft({ kind: 'new', theme: restoreTheme(theme), label })} />,
            audit:
              <ProjectAudit />,
          }}>
          <section className="compare-section" data-narrow={narrow} aria-labelledby="compare-title" ref={workspace}>
            <div className="section-heading">
              <h2 id="compare-title" tabIndex={-1}>{text('Workspace')}</h2>
              <p className="message" role="status">{!busy && status}</p>
              {palettes.length > 0 && !task && <div className="workspace-controls actions" role="group" aria-label={text('Workspace view')}>
                <ListToggle />
                <button type="button" aria-pressed={view === 'preview'} onClick={() => switchView('preview')}>{text('Preview')}</button>
                <button type="button" aria-pressed={view === 'compare'} onClick={() => switchView('compare')}>{text('Compare selected')} ({compared.length})</button>
                <button type="button" aria-pressed={view === 'inspect'} onClick={() => switchView('inspect')}>{text('Inspect')}</button>
              </div>}
            </div>
            {error && <p className="error" role="alert">{text(error)} {locale === 'en' && errorDetails}</p>}
            {locale === 'zh-TW' && (errorDetails || (!message && !error && Boolean(generation?.warnings.length))) &&
              <details className="disclosure"><summary>{text('Technical details')}</summary>
                <p lang="en">{errorDetails || generation?.warnings.join(' ')}</p>
              </details>}
            {refined && !task && <div className="actions"><button type="button" onClick={undoRefinement}>{locale === 'zh-TW' ? `復原局部調整（${captionOf(refined.index)}）`
              : `Undo refinement (${captionOf(refined.index)})`}</button></div>}
            {task?.kind === 'refinement' ? <RefinementWorkspace source={task.source} integration={integration} template={template} vision={vision} enhanced={enhanced} narrow={narrow}
              onBack={leaveTask} onConfirm={confirmRefinement} />
            : task ? <CounterpartWorkspace key={task.source.palette.id} source={task.source} integration={integration}
              excludeRejected={excludeRejected} template={template} vision={vision} enhanced={enhanced} narrow={narrow}
              onBack={leaveTask} onEstablish={establishCounterpart} />
            : palettes.length === 0 ? (
              <div className="empty"><h3>{text('No palettes to compare')}</h3><p>{text('Generate a set or import a palette JSON file.')}</p></div>
            ) : (
              <div className="candidate-workspace" data-view={view}>
                <div className="workspace-panel">
                  {view !== 'compare' && activeCandidate && <div className="decision-bar" role="group"
                    aria-label={locale === 'zh-TW' ? `${activeCaption} 的操作` : `Actions for ${activeCaption}`}>
                    <strong>{activeCaption}</strong>
                    <div className="actions">
                      {(['accepted', 'rejected', 'saved'] as const).map((status) => <button type="button" key={status}
                        aria-pressed={activeDecision === status} onClick={() => void record(status)}>
                        {text(status === 'accepted' ? 'Accept candidate' : status === 'rejected' ? 'Reject candidate' : 'Save candidate')}
                      </button>)}
                      <button type="button" onClick={openExport}>{text('Export')}</button>
                      <ColorValues theme={activeCandidate} caption={activeCaption} />
                    </div>
                    <details className="more-actions disclosure" open={moreOpen} onToggle={(event) => setMoreOpen(event.currentTarget.open)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape' || !event.currentTarget.open) return;
                        event.preventDefault();
                        event.currentTarget.querySelector('summary')?.focus();
                        setMoreOpen(false);
                      }}>
                      {/* toggle 事件晚於點擊；點擊時就更新狀態，立刻進入推薦或局部調整也不會遺失展開狀態。 */}
                      <summary onClick={(event) => {
                        event.preventDefault();
                        setMoreOpen(!event.currentTarget.parentElement!.hasAttribute('open'));
                      }}>{text('More actions')}</summary>
                      <div className="actions">
                        <button type="button" onClick={() => setVersionDraft({ kind: 'new', theme: activeCandidate, label: titleOf(inspected),
                          style: generation && inspected < generation.count ? generation.style : undefined })}>{text('Add to project')}</button>
                        <button type="button" id="refine-entry" disabled={busy || Boolean(requirements.project)} aria-describedby={requirements.project && 'limit-requirements'} onClick={openRefinement}>{text('Refine colors')}</button>
                        {(activePair ? modes : [activePalette!.mode]).map((keep) => <button type="button" key={keep} id={`counterpart-${keep}`} disabled={busy || Boolean(requirements.project)} aria-describedby={requirements.project && 'limit-requirements'} onClick={() => openCounterpart(keep)}>
                          {text(activePair ? (keep === 'dark' ? 'Keep dark, recommend light' : 'Keep light, recommend dark')
                            : keep === 'dark' ? 'Recommend matching light theme' : 'Recommend matching dark theme')}
                        </button>)}
                      </div>
                    </details>
                    <p role="status">{decision?.key === messageKey && (!decision.status ? text('Local history could not be saved.')
                      : decision.undone ? (locale === 'zh-TW' ? `已取消${activeCaption} 的「${text(decision.status)}」。`
                        : `${activeCaption} is no longer ${decision.status}.`)
                      : locale === 'zh-TW' ? `已將${activeCaption} 記錄為「${text(decision.status)}」。`
                        : `${activeCaption} recorded as ${decision.status}.`)}</p>
                  </div>}
                  {/* 播報區放在預覽區之外，檢查頁期間仍在無障礙樹內、內容為空；切回預覽才寫入，才會被播報。空白時不套樣式，不佔間距。無法留在 vision-help 之後，故置於預覽面板最上方。 */}
                  <p role="status" className={adminLine ? `field-help admin-status${adminLine.failedThemes ? ' error' : ''}` : undefined}>
                    {adminLine && (adminLine.profiled === adminLine.total ? text('Admin roles: project profile')
                      : adminLine.profiled === 0 ? text('Admin roles: derived on demand')
                        : text('Admin roles: project profile for {profiled} of {total}, derived for the rest')
                          .replace('{profiled}', () => String(adminLine.profiled)).replace('{total}', () => String(adminLine.total)))}
                    {adminLine && adminLine.failedThemes > 0 && text(' · {count} with failing checks: {ids}')
                      .replace('{count}', () => String(adminLine.failedThemes)).replace('{ids}', () => adminLine.failedIds.join(', '))}
                  </p>
                  {/* 檢查檢視由樣式依 data-view 隱藏；改用 hidden 會讓離開檢查時換上的新預覽空白。 */}
                  <div className="preview-area">
                    <div className="preview-header">
                      <div>
                        <h3 ref={previewHeading} tabIndex={-1}>{text(view === 'compare' ? 'Comparison' : 'Preview')}</h3>
                        {view !== 'compare' && activeCandidate && <p className="metadata">{[`${text('Previewing')} ${activeCaption}`, ...previewingDetails].join(' · ')}</p>}
                      </div>
                      <div className="actions preview-controls">
                        <label>{text('Preview template')}<select value={template} onChange={(event) => setTemplate(event.currentTarget.value as PreviewTemplate)}>
                          {Object.entries(previewTemplates).map(([id, data]) => <option key={id} value={id}>{locale === 'zh-TW' ? text(id) : data.label}</option>)}
                        </select></label>
                        <label>{text('Color vision')}<select aria-describedby="vision-help" value={vision} onChange={(event) => setVision(event.currentTarget.value as VisionMode)}>
                          {visionModes.map((mode) => <option key={mode} value={mode}>{text(mode === 'original' ? 'Original' : mode)}</option>)}
                        </select></label>
                        <button type="button" onClick={downloadPreview} disabled={visiblePalettes.length === 0}>{text('Download preview HTML')}</button>
                      </div>
                    </div>
                    {/* 勾選框與說明同列：放進控制列會使名稱行折行，把預覽往下推。 */}
                    <div className="vision-row"><p id="vision-help" className="field-help">{text(vision === 'original'
                      ? 'Color vision simulates different ways of seeing colors; contrast reports use the original colors.'
                      : 'Simulation is not diagnostic and does not guarantee that chart or status colors are distinguishable. Contrast reports use the original colors.')}</p>
                      <label className="enhanced-toggle"><input type="checkbox" checked={enhanced} onChange={(event) => setEnhanced(event.currentTarget.checked)} /> {text('Enhanced text contrast')}</label></div>
                    {comparisonInfo.length > 0 && <p className="metadata comparison-info">
                      {comparisonInfo.flatMap((part, index) => index > 0 ? [' · ', part] : [part])}
                    </p>}
                    {view === 'compare' && narrow && compared.length > 1 && <div className="segments actions" role="group" aria-label={text('Compared palettes')}>
                      {compared.map((number, index) => <button type="button" key={number} aria-pressed={index === shownSegment} onClick={() => setSegment(index)}>
                        {text('pairId' in palettes[number] ? 'Theme pair' : 'Palette')} {number + 1}
                      </button>)}
                    </div>}
                    {view === 'compare' && overflowing && <p className="field-help">{text('Scroll sideways to see every compared palette.')}</p>}
                    {visiblePalettes.length > 0 ? <div className="previews" ref={previewsArea}
                      role={view === 'compare' ? 'region' : undefined}
                      aria-label={view === 'compare' ? text('Fixed comparison preview') : undefined}
                      tabIndex={view === 'compare' ? 0 : undefined}
                      data-tall={view === 'compare' && (visiblePalettes.length > 2 || previewIncludesPair) ? '' : undefined}
                      style={view === 'compare' && visiblePalettes.length > 1
                        ? { '--comparison-width': `${Math.min(visiblePalettes.length, 2) * 30 + 1}rem` } as CSSProperties : undefined}>
                      <iframe ref={preview} data-paired={previewIncludesPair} onLoad={() => preview.current?.contentWindow?.postMessage({
                        type: 'palette-restore-preview', ...previewState.current,
                      }, '*')} title={view === 'compare' ? text('Fixed comparison preview')
                        : locale === 'zh-TW' ? `${text(activePair ? 'Theme pair' : 'Palette')} ${inspected + 1} 預覽`
                          : `${activePair ? 'Theme pair' : 'Palette'} ${inspected + 1} fixed preview`}
                      sandbox="allow-scripts allow-forms" srcDoc={previewDocument} />
                    </div> : <p className="empty">{text('Check palettes in the list to add them to the comparison.')}</p>}
                    {view === 'compare' && compared.length > 1 && baseline !== undefined
                      && <BaselineDifferences candidates={comparisonCandidates} baseline={baseline} onBaseline={(index) => {
                        setBaseline(index);
                        setRemovedBaseline(undefined);
                      }} />}
                  </div>
                  <div hidden={view !== 'inspect'}>
                    {activePair && <label className="preview-mode">{text('Inspect theme')}
                      <select value={editMode} onChange={(event) => setEditMode(event.currentTarget.value as Mode)}>
                        <option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option>
                      </select>
                    </label>}
                    {activePalette && <Inspector
                      key={`${runNumber}:${inspected}:${activePalette.mode}`}
                      palette={activePalette}
                      pair={activePair}
                      project={activeProject}
                      summary={<>
                        {activeStyle && <StyleFeatureTable match={activeStyle} caption={`${text('Style deviation')}: ${activeStyle.deviation === null ? text('Style not comparable') : activeStyle.deviation.toFixed(3)} · ${text('{count} targets compared').replace('{count}', String(activeStyle.evaluated))}`} />}
                        {activeOriginals && (activeOriginals.length === 0
                          ? <p className="metadata">{text('Every role in this theme was generated; the document only guided it.')}</p>
                          : <div className="table-scroll" tabIndex={0} role="region" aria-labelledby="design-origin-caption"><table className="design-origin">
                            <caption id="design-origin-caption">{text('Document colors in this result')} · {text('Roles not listed were generated.')}</caption>
                            <thead><tr><th scope="col">{text('Role')}</th><th scope="col">{text('Document')}</th><th scope="col">{text('Result')}</th><th scope="col">{text('Origin')}</th></tr></thead>
                            <tbody>{activeOriginals.map(([role, hex]) => <tr key={role}>
                              <th scope="row"><code translate="no">{role}</code></th><td><code translate="no">{hex}</code></td>
                              <td><code translate="no">{activePalette.tokens[role].hex}</code></td>
                              <td>{text(activePalette.tokens[role].hex === hex ? 'Document color' : 'Adjusted')}</td>
                            </tr>)}</tbody>
                          </table></div>)}
                        {recommendedEntry && (recommendedEvidence ? <p className="metadata">
                          {text('Recommendation')} {recommendedEntry.rank} · {text('Similarity')} {recommendedEvidence.score === null ? text('Not scored') : recommendedEvidence.score.toFixed(1)}
                          {' · '}{text('Kept side')}{locale === 'zh-TW' ? '：' : ': '}{text(recommendedEntry.report.keep === 'dark' ? 'Dark' : 'Light')}</p>
                          : <p className="metadata">{text('A side was edited, so the recommendation score no longer applies.')}</p>)}
                        {adjustedAccent && <p className="metadata">{text('Adjusted accent, not strict')}{locale === 'zh-TW' ? '：' : ': '}<code translate="no">{adjustedAccent.original} → {adjustedAccent.accent}</code></p>}
                        {anchorMatch && <p className="metadata">{locale === 'zh-TW' ? '主色與參考色的距離' : 'Accent distance to'} <code>{anchorMatch.anchor}</code>: {anchorMatch.distance.toFixed(3)} ΔOK</p>}
                      </>}
                      requestJson={request && !generation?.omitted?.length && (request.seed === activePalette.seed || (activePair?.strategy === 'independent' && `${request.seed}:${editMode}` === activePalette.seed)) ? canonicalJson(request) : undefined}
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
                    {activeCandidate && <FrameworkTheme theme={activeCandidate} integration={integration} />}
                  </div>
                </div>
              </div>
            )}
          </section>
          </ExplorerTools>
          </FileReadScope.Provider>
        </div>
      </main>
      {versionDraft && <VersionDialog draft={versionDraft} workspace={projects} onClose={() => setVersionDraft(undefined)}
        onSaved={() => { if (versionDraft.kind === 'new') setMessage('Version saved to the project.'); }} />}
      {snapshotReview && <SnapshotDialog project={snapshotReview} busy={busy || Boolean(task)} onClose={() => setSnapshotReview(undefined)} onRestore={restoreWork} />}
      {/* 連到儲存庫首頁而非版本 tag：本機開發或自架時版號可能尚未發佈，tag 連結會失效。 */}
      <footer>{text('Local color exploration. Contrast figures apply to tested color pairs, not the entire site.')}{' '}
        <a href="https://github.com/carpmhw/PaletteDiverge" target="_blank" rel="noopener noreferrer">{text('Source, CLI and examples on GitHub')}</a>
      </footer>
    </div></ExplorerLanguage.Provider>
  );
}
