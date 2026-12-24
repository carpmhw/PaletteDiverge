import { useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { compareStyleToPalette, orderStyleMatches, styleTraits } from '@palettediverge/color-engine';
import type { StyleMatch, StyleTraits } from '@palettediverge/color-engine';
import { parseStyleLibrary } from '@palettediverge/palette-schema/references';
import type { LibraryStyle, LibraryVersion, StyleLibrary } from '@palettediverge/palette-schema/references';
import { projectProfileApplies, styleFeatures } from '@palettediverge/palette-schema';
import type { IntegrationProfile, Locks, Mode, Palette, StyleFeature, StyleProfile, StyleTargets, ThemePair, ThemeRequest } from '@palettediverge/palette-schema';
import type { Attribution } from './color-dataset.tsx';
import { useExplorerLocale } from './locale.ts';

export type StyleApproach = 'keep' | 'extend' | 'similar';
export type StyleSettings = { seed: string; candidates: number; count: number; harmony: string };
// 一次套用的完整內容：所有欄位整批取代目前設定，生成仍由使用者另行觸發。
export type StylePlan = {
  style: Pick<LibraryStyle, 'id' | 'name'>;
  version: LibraryVersion;
  approach: StyleApproach;
  mode: ThemeRequest['mode'];
  settings: StyleSettings;
  locks: Locks;
  anchors: string[];
  attribution?: Attribution;
  styleProfile?: StyleProfile;
};
// 排序的比較對象：目前正在看的候選，雙主題同時提供兩側。
export type StyleReference = { label: string; sides: Partial<Record<Mode, Palette>> };
type StyleSort = 'index' | 'similar' | 'different';
type Current = {
  mode: ThemeRequest['mode'];
  pairing: ThemePair['strategy'];
  settings: StyleSettings;
  locks: Locks;
  anchors: string[];
  // 實際載入的專案設定；套用前依目標模式判斷是否適用，而不只看有沒有載入。
  project?: IntegrationProfile;
};

export const styleBrowserButton = 'style-browser-button';
// 配方以 CLI 預設的候選預算與配色關係量測；套用時一併帶入，結果才能與 CLI 重現。
const recipeDefaults = { candidates: 512, harmony: 'any' };
const opaqueHex = /^#[\da-f]{6}$/i;

// 特徵名稱與數值格式在對話框與候選偏差共用；色相與距離以度、對比以比值、其餘取三位小數。
export const styleFeatureLabels: Record<StyleFeature, string> = {
  backgroundHue: 'Background hue', backgroundChroma: 'Background chroma', surfaceLightness: 'Surface lightness step',
  borderContrast: 'Border contrast', textContrast: 'Text contrast', accentChroma: 'Accent chroma', accentHueDistance: 'Accent hue distance',
};
export function formatStyleValue(feature: StyleFeature, value: number) {
  if (feature === 'backgroundHue' || feature === 'accentHueDistance') return `${Math.round(value)}°`;
  if (feature === 'borderContrast' || feature === 'textContrast') return `${value.toFixed(2)}:1`;
  return `${feature === 'surfaceLightness' && value > 0 ? '+' : ''}${value.toFixed(3)}`;
}
// 只列出此版本實際設定的目標，順序與 v1 特徵定義一致。
export function styleTargetEntries(targets: StyleTargets) {
  return styleFeatures.filter((feature) => targets[feature] !== undefined).map((feature) => [feature, targets[feature]!] as const);
}

// 由所選版本與用法組出套用內容；保留原色送出版本明示的鎖色與參考色，自由延伸只送主色參考。
// 相似風格不送鎖色或參考色，只以版本的風格特徵作為排序目標；填了新主色才鎖定 accent。
function planFor(style: LibraryStyle, version: LibraryVersion, approach: StyleApproach, current: Current, primary: string): StylePlan {
  const settings = { ...recipeDefaults, seed: version.seed, count: version.count };
  const base = { style: { id: style.id, name: style.name }, version, approach, settings };
  if (approach === 'similar') {
    // 目標只涵蓋此版本的模式，所以一律切到該模式；雙主題沒有另一側的目標可比較。
    return { ...base, mode: version.mode, locks: opaqueHex.test(primary) ? { accent: primary.toLowerCase() } : {}, anchors: [],
      styleProfile: { schemaVersion: 1, modes: { [version.mode]: version.profile } } };
  }
  const keep = approach === 'keep';
  // 鎖色只適用單一模式；只送參考色時，品牌配對的雙主題可以共用同一組參考色。
  const sharedAnchors = !keep && current.mode === 'both' && current.pairing === 'paired';
  return {
    ...base,
    mode: current.mode === version.mode || sharedAnchors ? current.mode : version.mode,
    locks: keep ? version.locks : {},
    anchors: keep ? version.anchors?.colors ?? [] : [version.primary],
    attribution: { source: version.anchors?.source ?? style.name, license: version.anchors?.license ?? 'Missing' },
  };
}

// 篩選條件與各分類的介面名稱；分類規則在共用引擎，這裡只負責呈現。
const traitFilters: { trait: keyof StyleTraits; label: string; options: [string, string][] }[] = [
  { trait: 'temperature', label: 'Temperature', options: [['warm', 'Warm'], ['cool', 'Cool'], ['neutral', 'Neutral']] },
  { trait: 'chroma', label: 'Accent intensity', options: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] },
  { trait: 'lightness', label: 'Background lightness', options: [['deep', 'Very dark'], ['dark', 'Dark'], ['light', 'Light'], ['bright', 'Near white']] },
  { trait: 'contrast', label: 'Text contrast', options: [['moderate', 'Below 15:1'], ['high', '15:1 or higher']] },
];
const colorsOf = (style: LibraryStyle) => Object.fromEntries(style.colors.flatMap(({ role, hex }) => role ? [[role, hex]] : []));

// 比較明細列出七項特徵，沒有比較的項目寫明理由，不以零或空白帶過。
export function StyleFeatureTable({ match, caption }: { match: StyleMatch; caption: string }) {
  const { text } = useExplorerLocale();
  return <div className="table-scroll"><table className="style-deviation">
    <caption>{caption}</caption>
    <thead><tr><th scope="col">{text('Target')}</th><th scope="col">{text('Goal')}</th><th scope="col">{text('Actual')}</th><th scope="col">{text('Deviation')}</th></tr></thead>
    <tbody>
      {(Object.entries(match.features) as [StyleFeature, NonNullable<StyleMatch['features'][StyleFeature]>][]).map(([feature, { target, actual, deviation }]) => <tr key={feature}>
        <th scope="row">{text(styleFeatureLabels[feature])}</th>
        <td>{formatStyleValue(feature, target)}</td><td>{formatStyleValue(feature, actual)}</td><td>{deviation.toFixed(3)}</td>
      </tr>)}
      {(Object.entries(match.skipped) as [StyleFeature, string][]).map(([feature, reason]) => <tr key={feature}>
        <th scope="row">{text(styleFeatureLabels[feature])}</th>
        <td colSpan={3}>{text(reason === 'neutral' ? 'Not compared: near-neutral color has no hue' : 'Not compared: value unavailable')}</td>
      </tr>)}
    </tbody>
  </table></div>;
}

// 色帶只示意背景、卡片與主色，不代表生成結果。
function ribbon(style: LibraryStyle) {
  const role = (name: string) => style.colors.find((color) => color.role === name)?.hex;
  return [role('background'), role('surface'), role('accent') ?? style.versions[0].primary].filter(Boolean) as string[];
}

// 離線瀏覽同源的風格庫，在獨立草稿中比較來源與設定差異；確認前不改動任何生成設定。
export function StylePicker({ current, reference, busy, onApply }: { current: Current; reference?: StyleReference; busy: boolean; onApply: (plan: StylePlan) => void }) {
  const { locale, text } = useExplorerLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const [library, setLibrary] = useState<StyleLibrary>();
  const [loadError, setLoadError] = useState('');
  const [modeFilter, setModeFilter] = useState<'all' | 'dark' | 'light'>('all');
  const [query, setQuery] = useState('');
  const [traits, setTraits] = useState<Partial<Record<keyof StyleTraits, string>>>({});
  const [chosenSort, setSort] = useState<StyleSort>('index');
  const [selected, setSelected] = useState<string>();
  const [approach, setApproach] = useState<StyleApproach>('keep');
  const [switchConfirmed, setSwitchConfirmed] = useState(false);
  const [primary, setPrimary] = useState('');

  // 只在第一次開啟時載入；格式錯誤時整份拒絕，不留下可套用的部分資料。
  // 模式切換的同意只屬於當次草稿，每次開啟都重新確認。
  async function open() {
    setSwitchConfirmed(false);
    dialog.current?.showModal();
    if (library) return;
    setLoadError('');
    let value: unknown;
    try {
      const response = await fetch('./style-library.json');
      if (!response.ok) throw new Error(String(response.status));
      value = await response.json();
    } catch {
      setLoadError('The style library could not be loaded. Reload the page and try again.');
      return;
    }
    try {
      setLibrary(parseStyleLibrary(value));
    } catch {
      setLoadError('The style library is invalid, so nothing can be applied.');
    }
  }

  const term = query.trim().toLowerCase();
  // 沒有可比較的色票時退回索引順序；保留使用者的選擇，有色票後即恢復。
  const sort = reference ? chosenSort : 'index';
  // 排序時優先顯示與目前色票同模式的版本，清單、明細與套用內容才會是同一個版本。
  const versionOf = (style: LibraryStyle) => {
    const available = style.versions.filter(({ mode }) => modeFilter === 'all' || mode === modeFilter);
    return (sort !== 'index' && available.find(({ mode }) => reference!.sides[mode])) || available[0] || style.versions[0];
  };
  const activeTraits = traitFilters.filter(({ trait }) => traits[trait]);
  const matching = (library?.styles ?? []).filter((style) => (modeFilter === 'all' || style.versions.some(({ mode }) => mode === modeFilter))
    && (!term || [style.id, style.name, style.scenario].some((field) => field.toLowerCase().includes(term))))
    .map((style) => ({ style, traits: styleTraits(versionOf(style).mode, colorsOf(style)) }));
  // 來源沒有該特徵的風格無法判斷是否符合，不列入結果，但另外報告數量；已被其他條件排除的不計入。
  const unmeasured = matching.filter(({ traits: values }) => activeTraits.some(({ trait }) => values[trait] === undefined)
    && activeTraits.every(({ trait }) => values[trait] === undefined || values[trait] === traits[trait])).length;
  const entries = matching.filter(({ traits: values }) => activeTraits.every(({ trait }) => values[trait] === traits[trait])).map(({ style }) => {
    const { mode, profile } = versionOf(style);
    const palette = sort === 'index' ? undefined : reference!.sides[mode];
    return { style, match: palette && compareStyleToPalette(mode, colorsOf(style), profile, palette) };
  });
  const ordered = sort === 'index' ? entries : orderStyleMatches(entries, sort);
  const styles = ordered.map(({ style }) => style);
  const style = styles.find(({ id }) => id === selected) ?? styles[0];
  const version = style && versionOf(style);
  const styleMatch = ordered.find((entry) => entry.style === style)?.match;
  const source = style && library?.sources.find(({ id }) => id === style.source.ref);
  const plan = style && version && planFor(style, version, approach, current, primary.trim());
  const primaryInvalid = approach === 'similar' && primary.trim() !== '' && !opaqueHex.test(primary.trim());
  const modeChange = plan && plan.mode !== current.mode;
  const modeName = (mode: ThemeRequest['mode']) => text(mode === 'dark' ? 'Dark' : mode === 'light' ? 'Light' : 'Both');
  const referenceModes = Object.keys(reference?.sides ?? {}).map((mode) => modeName(mode as Mode)).join(' / ');
  const removedLocks = plan ? Object.entries(current.locks).filter(([role, hex]) => hex && plan.locks[role as keyof Locks] !== hex) : [];
  // 專案設定不涵蓋目標模式時生成必定被拒，切換確認也無法解決，所以直接停用套用。
  const projectConflict = Boolean(plan && current.project && !projectProfileApplies(current.project, plan.mode));
  const blocked = !plan ? 'Select a style to review its settings.'
    : primaryInvalid ? 'Enter the new primary as #RRGGBB, or leave it empty.'
    : projectConflict ? 'The loaded project settings have no rules for {mode}. Remove them or choose a style for a mode they cover.'
    : modeChange && !switchConfirmed ? (approach === 'keep'
      ? 'Locked colors apply to one theme mode. Confirm the mode switch to apply them.'
      : approach === 'similar' ? 'Style targets apply to one theme mode. Confirm the mode switch to apply them.'
      : 'Independent themes cannot share reference colors. Confirm the mode switch to apply them.')
    : '';

  // 選取另一組或改變用法時，模式切換需要重新確認，避免沿用對前一組的同意。
  function choose(update: () => void) {
    update();
    setSwitchConfirmed(false);
  }

  const usage = (role?: string) => {
    if (!version || !role) return text('Reference only');
    if (approach === 'similar') {
      if (role === 'accent') return text(plan?.locks.accent ? 'Locked as the new primary' : 'Not locked; the generator chooses');
      return text(['background', 'surface', 'borderSubtle', 'text'].includes(role) ? 'Style target' : 'Reference only');
    }
    if (approach === 'keep' && version.locks[role as keyof Locks]) return text('Locked');
    if (role === 'accent' && (approach === 'extend' || version.accentStrategy === 'anchor')) return text('Reference color');
    return text('Not locked; the generator chooses');
  };
  const change = (label: string, before: string, after: string) => <li key={label}>
    <strong>{text(label)}</strong>{locale === 'zh-TW' ? '：' : ': '}{before === after ? <>{after} <span className="field-help">{text('(unchanged)')}</span></> : <>{before} → {after}</>}
  </li>;

  return <>
    <button id={styleBrowserButton} type="button" disabled={busy} onClick={() => void open()}>{text('Browse style references')}</button>
    {createPortal(<dialog ref={dialog} className="style-picker" onClose={() => setSwitchConfirmed(false)} aria-labelledby="style-picker-title" aria-describedby="style-picker-help">
      <div className="section-heading">
        <h2 id="style-picker-title">{text('Style references')}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{text('Close')}</button>
      </div>
      <p id="style-picker-help" className="field-help">{text('Review a starting point before applying it. Nothing changes until you choose Apply style, and generation still needs Generate.')}</p>
      {loadError ? <p role="alert" className="error">{text(loadError)}</p> : !library ? <p role="status">{text('Loading styles…')}</p> : <>
        <div className="actions style-filters">
          <label>{text('Mode')}<select value={modeFilter} onChange={(event) => choose(() => setModeFilter(event.currentTarget.value as typeof modeFilter))}>
            <option value="all">{text('All modes')}</option><option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option>
          </select></label>
          <label>{text('Purpose or name')}<input type="search" autoComplete="off" spellCheck={false} value={query} onChange={(event) => choose(() => setQuery(event.currentTarget.value))} /></label>
          {traitFilters.map(({ trait, label, options }) => <label key={trait}>{text(label)}<select value={traits[trait] ?? ''}
            onChange={(event) => choose(() => setTraits({ ...traits, [trait]: event.currentTarget.value || undefined }))}>
            <option value="">{text('All')}</option>{options.map(([value, name]) => <option key={value} value={value}>{text(name)}</option>)}
          </select></label>)}
          <label>{text('Sort by')}<select value={sort} aria-describedby="style-sort-help" onChange={(event) => choose(() => setSort(event.currentTarget.value as StyleSort))}>
            <option value="index">{text('Library order')}</option>
            <option value="similar" disabled={!reference}>{text('Most similar to the current palette')}</option>
            <option value="different" disabled={!reference}>{text('Most different from the current palette')}</option>
          </select></label>
          <button type="button" onClick={() => choose(() => {
            setTraits({});
            setQuery('');
            setModeFilter('all');
          })}>{text('Clear style filters')}</button>
        </div>
        <p id="style-sort-help" className="field-help">{reference ? text('Compared with {palette} in the same theme mode, using measured features only. The order is not a quality rating.').replace('{palette}', () => reference.label)
          : text('Generate or open a palette to compare styles with it.')}</p>
        <p role="status" className="metadata">{styles.length
          ? `${text(styles.length === 1 ? '{count} style' : '{count} styles').replace('{count}', String(styles.length))}${sort === 'index' ? ''
            : ` · ${text(sort === 'similar' ? 'Most similar to {palette} first' : 'Most different from {palette} first').replace('{palette}', () => reference!.label)}`}`
          : text(activeTraits.length > 0 ? 'No styles match these filters. Clear one or more filters.' : 'No styles match these filters. Clear the search or choose All modes.')}</p>
        {unmeasured > 0 && <p className="field-help">{text(unmeasured === 1 ? '1 style is left out because its source has no value for this feature.'
          : '{count} styles are left out because their source has no value for this feature.').replace('{count}', String(unmeasured))}</p>}
        {style && version && plan && <div className="style-browser">
          <ul className="style-list" aria-label={text('Styles')}>
            {ordered.map(({ style: entry, match }) => <li key={entry.id}>
              <button type="button" aria-pressed={entry.id === style.id} onClick={() => choose(() => setSelected(entry.id))}>
                <span className="style-ribbon" aria-hidden="true">{ribbon(entry).map((hex, index) => <span key={index} style={{ '--swatch': hex } as CSSProperties} />)}</span>
                <span lang="zh-TW">{entry.name}</span>
                <span className="field-help"><span translate="no">{entry.id}</span> · {entry.versions.map(({ mode }) => modeName(mode)).join(' / ')}</span>
                {sort !== 'index' && <span className="field-help style-deviation-value">{!match ? text('Not comparable: no {mode} version').replace('{mode}', referenceModes)
                  : match.deviation === null ? text('Not comparable: no shared features')
                  : `${text('Deviation')} ${match.deviation.toFixed(3)} · ${text('{count} of 7 features').replace('{count}', String(match.evaluated))}`}</span>}
              </button>
            </li>)}
          </ul>
          <section className="style-detail" aria-labelledby="style-detail-title">
            <h3 id="style-detail-title" lang="zh-TW">{style.name}</h3>
            <p lang="zh-TW">{style.scenario}</p>
            <p className="metadata">{text('Mode')}: {modeName(version.mode)} · {text('Suggested seed')}: {version.seed} · {text('Results')}: {version.count}</p>
            {source && <p className="metadata">{text('Source:')} {source.title}{source.revision && ` @ ${source.revision.slice(0, 7)}`} · {text('License:')} {source.license}
              {style.source.document && <> · <a href={style.source.document} target="_blank" rel="noopener noreferrer">{text('Source document')}</a></>}</p>}
            {source && <details className="disclosure"><summary>{text('License notice')}</summary><pre className="license-notice">{source.notice}</pre></details>}
            {styleMatch && <details className="disclosure"><summary>{text('Compared features')}</summary>
              <StyleFeatureTable match={styleMatch} caption={`${text('Style value and current palette')} (${reference!.label}, ${modeName(version.mode)})`} />
            </details>}
            <div className="table-scroll"><table>
              <caption>{text('Source colors')}</caption>
              <thead><tr><th scope="col">{text('Source name')}</th><th scope="col">{text('Role')}</th><th scope="col">HEX</th><th scope="col">{text('Use when applied')}</th></tr></thead>
              <tbody>{style.colors.map((color) => <tr key={`${color.name}-${color.hex}`}>
                <th scope="row">{color.name}</th><td>{color.role ?? '—'}</td>
                <td><span className="style-chip" aria-hidden="true" style={{ backgroundColor: color.hex }} /> <code translate="no">{color.hex}</code></td>
                <td>{usage(color.role)}</td>
              </tr>)}</tbody>
            </table></div>
            <p lang="zh-TW">{version.rationale}</p>
            <fieldset className="style-approach">
              <legend>{text('How to apply')}</legend>
              <label><input type="radio" name="style-approach" checked={approach === 'keep'} onChange={() => choose(() => setApproach('keep'))} /> {text('Keep source colors')}</label>
              <p className="field-help">{text('Locks the colors listed by this version and keeps its reference colors.')}</p>
              <label><input type="radio" name="style-approach" checked={approach === 'extend'} onChange={() => choose(() => setApproach('extend'))} /> {text('Extend freely')}</label>
              <p className="field-help">{text('Clears locks and guides generation with the primary color {hex} only.').replace('{hex}', version.primary)}</p>
              <label><input type="radio" name="style-approach" checked={approach === 'similar'} onChange={() => choose(() => setApproach('similar'))} /> {text('Similar style')}</label>
              <p className="field-help">{text('Keeps this style\'s background, surfaces and contrast as ranking targets and lets you choose a new primary color. Candidates still pass every required check.')}</p>
              {approach === 'similar' && <label className="style-primary">{text('New primary HEX (optional)')}
                <input value={primary} placeholder={version.primary} autoComplete="off" spellCheck={false} aria-invalid={primaryInvalid}
                  aria-describedby="style-primary-help" onChange={(event) => setPrimary(event.currentTarget.value)} /></label>}
              {approach === 'similar' && <p id="style-primary-help" className="field-help">{text('Leave empty to let the generator choose the accent.')}</p>}
            </fieldset>
            <h3>{text('Changes on apply')}</h3>
            <ul className="style-changes">
              {change('Theme mode', modeName(current.mode), modeName(plan.mode))}
              {change('Seed', current.settings.seed, plan.settings.seed)}
              {change('Results', String(current.settings.count), String(plan.settings.count))}
              {change('Candidates', String(current.settings.candidates), String(plan.settings.candidates))}
              {change('Harmony', text(current.settings.harmony), text(plan.settings.harmony))}
              <li><strong>{text('Locked colors')}</strong>{locale === 'zh-TW' ? '：' : ': '}{Object.keys(plan.locks).length
                ? Object.entries(plan.locks).map(([role, hex]) => `${role} ${hex}`).join(', ') : text('None')}
                {removedLocks.length > 0 && <span className="field-help"> · {text('Replaces {count} current locks').replace('{count}', String(removedLocks.length))}</span>}</li>
              <li><strong>{text('Reference colors')}</strong>{locale === 'zh-TW' ? '：' : ': '}{plan.anchors.length ? plan.anchors.join(', ') : text('None')}
                {current.anchors.length > 0 && <span className="field-help"> · {text('Replaces {count} current reference colors').replace('{count}', String(current.anchors.length))}</span>}</li>
              {plan.styleProfile && <li><strong>{text('Style targets')}</strong>{locale === 'zh-TW' ? '：' : ': '}
                {styleTargetEntries(version.profile).map(([feature, value]) => `${text(styleFeatureLabels[feature])} ${formatStyleValue(feature, value)}`).join(', ')}</li>}
              {current.project && !projectConflict && <li>{text('Project settings stay loaded and keep applying their rules.')}</li>}
            </ul>
            {modeChange && !projectConflict && <label className="style-switch"><input type="checkbox" checked={switchConfirmed} aria-describedby="style-blocked"
              onChange={(event) => setSwitchConfirmed(event.currentTarget.checked)} /> {text('Switch the theme mode to {mode}').replace('{mode}', modeName(plan.mode))}</label>}
          </section>
        </div>}
        <p id="style-blocked" className="field-help" hidden={!blocked}>{text(blocked).replace('{mode}', plan ? modeName(plan.mode) : '')}</p>
        <div className="actions">
          <button type="button" className="primary-button" disabled={Boolean(blocked)} onClick={() => {
            onApply(plan!);
            dialog.current?.close();
          }}>{text('Apply style')}</button>
          <button type="button" onClick={() => dialog.current?.close()}>{text('Cancel')}</button>
        </div>
      </>}
    </dialog>, document.body)}
  </>;
}
