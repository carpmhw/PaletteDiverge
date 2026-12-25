import type { CSSProperties, ReactNode } from 'react';
import { formatRatio } from '@palettediverge/color-engine';
import type { AccentSuggestionOutcome } from '@palettediverge/color-engine';
import type { ContrastFailure, CounterpartDiagnostics, RuleFailure, StrictPreflight } from '@palettediverge/palette-schema/counterpart-diagnostics';
import { useExplorerLocale } from './locale.ts';

type Reasoned = { rule: string; ratio?: number };
const suggestionRoles = ['background', 'surface', 'text', 'accent', 'accentSecondary'] as const;

// 引擎的 reason 是英文說明；畫面依規則類型顯示可翻譯的短句，完整原文仍在 CLI 與診斷 JSON。
function ruleReason({ rule, ratio }: Reasoned) {
  return ratio !== undefined ? '' : rule.startsWith('maxChroma.') ? 'Chroma is outside the limit.' : 'Hue is not allowed by this rule.';
}

// 診斷表格共用的外框：可捲動區域以鍵盤聚焦，caption 提供名稱，窄畫面不撐寬版面。
export function EvidenceTable({ caption, columns, children }: { caption: string; columns: readonly string[]; children: ReactNode }) {
  const { text } = useExplorerLocale();
  return <div className="table-scroll" role="region" tabIndex={0} aria-label={text(caption)}><table className="counterpart-evidence">
    <caption>{text(caption)}</caption>
    <thead><tr>{columns.map((column) => <th key={column} scope="col">{text(column)}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>;
}

// 取樣前的提示：衝突、符合與待取樣分開標示。沒有衝突只代表尚未證明無解，文字不得寫成有解。
export function PreflightPanel({ preflight }: { preflight: StrictPreflight }) {
  const { text } = useExplorerLocale();
  const infeasible = preflight.outcome === 'infeasible';
  return <div className="counterpart-preflight" role="group" aria-label={text('Check before sampling')} data-outcome={preflight.outcome}>
    <p><strong>{text('Check before sampling')}</strong> · {text('Accent')} <code translate="no">{preflight.accent}</code> → {text(preflight.target === 'dark' ? 'Dark' : 'Light')}</p>
    <p>{text(infeasible ? 'No solution: fixed conditions conflict. Changing the seed will not help.'
      : 'No fixed conflict found. Surfaces are checked by sampling, so results are not guaranteed.')}</p>
    <EvidenceTable caption="Fixed conditions" columns={['Check', 'Measured', 'Required', 'Status']}>
      {preflight.checks.map((check, index) => <tr key={index} data-status={check.status}>
        <th scope="row">{check.rule !== 'contrast' && <><code translate="no">{check.rule}</code>{' · '}</>}
          <code translate="no">{[check.foreground, check.foregroundHex !== check.foreground && check.foregroundHex].filter(Boolean).join(' ')}
            {check.background && ` / ${[check.background, check.backgroundHex].filter(Boolean).join(' ')}`}</code></th>
        <td>{check.ratio !== undefined ? `${formatRatio(check.ratio)}:1` : check.status === 'conflict' ? text(ruleReason(check)) : '—'}</td>
        <td>{check.required ? `${check.required}:1` : '—'}</td>
        <td>{text(check.status === 'conflict' ? 'Conflict' : check.status === 'met' ? 'Met' : 'To be sampled')}</td>
      </tr>)}
    </EvidenceTable>
  </div>;
}

// 未通過的色對與規則，附第一筆實例；推薦與局部精修共用。沒有任何失敗時不顯示表格。
export function FailedChecks({ contrast, rules }: { contrast: ContrastFailure[]; rules: RuleFailure[] }) {
  const { text } = useExplorerLocale();
  if (contrast.length + rules.length === 0) return null;
  return <>
    <EvidenceTable caption="Failed checks" columns={['Check', 'Failed candidates', 'First example', 'Required']}>
      {contrast.map(({ foreground, background, state, count, example }) => <tr key={`${foreground}/${background}/${state}`}>
        <th scope="row"><code translate="no">{foreground} / {background}</code>{state !== 'default' && ` (${text(state)})`}</th>
        <td>{count}</td>
        <td><code translate="no">{example.foregroundHex} / {example.backgroundHex}</code> · {formatRatio(example.ratio)}:1</td>
        <td>{example.required}:1</td>
      </tr>)}
      {rules.map(({ rule, count, example }) => <tr key={rule}>
        <th scope="row"><code translate="no">{rule}</code></th>
        <td>{count}</td>
        <td><code translate="no">{[example.foreground, example.foregroundHex].filter(Boolean).join(' ')}</code>
          {' · '}{example.ratio === undefined ? text(ruleReason({ rule })) : `${formatRatio(example.ratio)}:1`}</td>
        <td>{example.required ? `${example.required}:1` : '—'}</td>
      </tr>)}
    </EvidenceTable>
    <p className="field-help">{text('One candidate can fail several checks, so these counts overlap.')}</p>
  </>;
}

// 本輪取樣的分項淘汰：次數是候選數且彼此重疊，因此只逐項列出、不顯示合計。
export function ShortfallDetails({ sampling }: { sampling: CounterpartDiagnostics['sampling'] }) {
  const { locale } = useExplorerLocale();
  const { budget, eligible, returned, contrast, project, similarity } = sampling;
  const rules = project.status === 'checked' ? project.failures : [];
  return <>
    <p>{locale === 'zh-TW' ? `已取樣 ${budget} 個候選 · 合格 ${eligible} · 回傳 ${returned}` : `${budget} candidates sampled · ${eligible} eligible · ${returned} returned`}</p>
    <FailedChecks contrast={contrast.failures} rules={rules} />
    <p className="metadata">{locale === 'zh-TW'
      ? `相似排除：接近排除歷史 ${similarity.history} · 重複 ${similarity.duplicate} · 與已選結果太近 ${similarity.selection}`
      : `Similarity: ${similarity.history} near excluded history · ${similarity.duplicate} duplicate · ${similarity.selection} too close to a chosen result`}</p>
  </>;
}

// 替代主色清單：獨立於推薦排名，標題與按鈕都寫明是調整後的主色，不顯示相似度分數以免與嚴格結果混淆。
export function AdjustedAccents({ outcome: { report, pairs }, disabled, onEstablish }: {
  outcome: AccentSuggestionOutcome; disabled: boolean; onEstablish: (rank: number) => void;
}) {
  const { locale, text } = useExplorerLocale();
  if (pairs.length === 0) {
    // 只有每個主色都被預檢證明無解，才說整個色相無解；取樣沒找到不算證明。
    return <p className="counterpart-shortfall">{text(report.search.infeasible === report.search.accents
      ? 'Every lightness of this hue conflicts with a fixed condition. Try brand consistent or review the project settings.'
      : 'No accent found in this search; a solution may still exist.')}</p>;
  }
  return <div className="counterpart-adjusted">
    <h4>{text('Adjusted accents')}</h4>
    <p className="field-help">{text('Not strict results. Nearest accents within the search range.')}</p>
    <ol className="counterpart-list" aria-label={text('Adjusted accents')}>
      {report.suggestions.map(({ rank, accent, colorDifference, checks }, index) => <li key={pairs[index].pairId} className="specimen">
        <span className="ribbon" aria-hidden="true">{suggestionRoles.map((role) =>
          <span key={role} style={{ '--swatch': pairs[index][report.input.target].tokens[role].hex } as CSSProperties} />)}</span>
        <p className="specimen-caption"><strong>{text('Adjusted accent')} {rank}</strong> · <code translate="no">{report.original} → {accent}</code>
          {' · '}{text('OKLab difference')} {colorDifference.toFixed(3)}</p>
        <details className="disclosure"><summary>{text('Measured checks')}</summary>
          <EvidenceTable caption="Measured checks" columns={['Check', 'State', 'Measured', 'Required']}>
            {checks.map(({ rule, foreground, background, state, ratio, required }) => <tr key={`${rule}/${foreground}/${background}/${state}`}>
              <th scope="row"><code translate="no">{rule === 'contrast' ? `${foreground} / ${background}` : rule}</code></th>
              <td>{text(state ?? 'default')}</td><td>{formatRatio(ratio)}:1</td><td>{required}:1</td>
            </tr>)}
          </EvidenceTable>
        </details>
        <button type="button" disabled={disabled} onClick={() => onEstablish(rank)}>
          {locale === 'zh-TW' ? `以調整後的主色 ${rank} 建立雙主題` : `Create theme pair with adjusted accent ${rank}`}</button>
      </li>)}
    </ol>
  </div>;
}
