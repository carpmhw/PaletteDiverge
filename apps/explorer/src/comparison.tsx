import { useMemo } from 'react';
import { compareThemes, formatRatio } from '@palettediverge/color-engine';
import type { ComparedSide } from '@palettediverge/color-engine';
import { tokenRoles } from '@palettediverge/palette-schema';
import type { Palette, ThemePair, TokenRole } from '@palettediverge/palette-schema';
import { EvidenceTable } from './counterpart-diagnostics.tsx';
import { useExplorerLocale } from './locale.ts';

// 帶正負號的差值；四捨五入後為零就不加符號，避免出現 -0.000。
function signed(value: number, digits = 3) {
  const shown = value.toFixed(digits);
  return Number(shown) === 0 ? (0).toFixed(digits) : value > 0 ? `+${shown}` : shown;
}

const pairNames = (pairs: TokenRole[][]) => pairs.map((pair) => pair.join(' / ')).join(', ');

// 單側差異：摘要只列量測得到的三項，明細放在收合區；缺值一律寫「無法比較」，不顯示成 0。
// sides 是兩個欄位的名稱：草稿為調整前後，基準比較則是兩個不同候選，不能稱為前後。
export function SideDifference({ side: { roles, contrast, worst, summary }, sides }: { side: ComparedSide; sides: readonly [string, string] }) {
  const { locale, text } = useExplorerLocale();
  const colon = locale === 'zh-TW' ? '：' : ': ';
  const missing = text('Not comparable');
  const { changed, lowestText, charts } = summary;
  const charted = charts?.filter(({ added, removed }) => added.length + removed.length > 0) ?? [];
  const usage = ({ foreground, background, state }: { foreground: string; background: string; state: ComparedSide['worst'][number]['state'] }) =>
    <><code translate="no">{foreground} / {background}</code>{state !== 'default' && `, ${text(state)}`}</>;
  const ratio = (value: number | null) => value === null ? missing : `${formatRatio(value)}:1`;
  return <>
    <ul className="difference-summary">
      <li>{text('Changed roles')}{colon}{changed.length} {locale === 'zh-TW' ? '／' : 'of'} {tokenRoles.length}
        {changed.length > 0 && changed.length <= 8 && <> · <code translate="no">{changed.join(', ')}</code></>}</li>
      <li>{text('Lowest text contrast')}{colon}{lowestText ? <>{ratio(lowestText.before.ratio)} ({usage(lowestText.before)}) → {ratio(lowestText.after.ratio)} ({usage(lowestText.after)})</> : missing}</li>
      <li>{text('Hard-to-tell chart colors')}{colon}{!charts ? missing
        : charted.length > 0 ? charted.map(({ vision, added, removed }) => <span key={vision} className="difference-vision">{text(vision)}{colon}
          {[added.length > 0 && <span key="added">{text('newly flagged')} <code translate="no">{pairNames(added)}</code></span>,
            added.length > 0 && removed.length > 0 && ' · ',
            removed.length > 0 && <span key="removed">{text('no longer flagged')} <code translate="no">{pairNames(removed)}</code></span>]}</span>)
          : text(charts.some(({ after }) => after.length > 0) ? 'same pairs flagged on both' : 'none flagged on either')}</li>
    </ul>
    <details className="disclosure">
      <summary>{text('Measured differences')}</summary>
      <EvidenceTable caption="Color changes by role" columns={['Role', ...sides, 'OKLab difference', 'Lightness', 'Chroma']}>
        {roles.map(({ role, before, after, over, shown, difference, reason }) => <tr key={role}>
          <th scope="row"><code translate="no">{role}</code>{over && <span className="field-help"> {text('shown over')} <code translate="no">{over}</code></span>}</th>
          <td><code translate="no">{before ?? '—'}{shown && ` → ${shown.before}`}</code></td>
          <td><code translate="no">{after ?? '—'}{shown && ` → ${shown.after}`}</code></td>
          {difference ? <><td>{difference.color.toFixed(3)}</td><td>{signed(difference.lightness)}</td><td>{signed(difference.chroma)}</td></>
            : <td colSpan={3}>{missing}{colon}{text(reason === 'missing-role' ? 'role is missing' : 'color behind it is missing')}</td>}
        </tr>)}
      </EvidenceTable>
      <EvidenceTable caption="Worst contrast by state" columns={['Foreground', 'State', ...sides, 'Change']}>
        {worst.map(({ foreground, state, before, after, change }) => <tr key={`${foreground}/${state}`}>
          <th scope="row"><code translate="no">{foreground}</code></th><td>{text(state)}</td>
          {[before, after].map((entry, index) => <td key={index}>{entry ? <>{ratio(entry.ratio)} <code translate="no">{entry.background}</code></> : missing}</td>)}
          <td>{change === null ? missing : signed(change, 2)}</td>
        </tr>)}
      </EvidenceTable>
      <EvidenceTable caption="Required contrast" columns={['Color pair', 'State', 'Required', ...sides, 'Change']}>
        {contrast.map(({ foreground, background, state, required, before, after, change }) => <tr key={`${foreground}/${background}/${state}`}>
          <th scope="row"><code translate="no">{foreground} / {background}</code></th><td>{text(state)}</td><td>{required}:1</td>
          <td>{ratio(before)}</td><td>{ratio(after)}</td><td>{change === null ? missing : signed(change, 2)}</td>
        </tr>)}
      </EvidenceTable>
    </details>
  </>;
}

// 與基準的差異：基準由呼叫端管理，這裡只列其他勾選候選各自相對基準的變化，不合併成好壞排名。
export function BaselineDifferences({ candidates, baseline, onBaseline }: {
  candidates: { index: number; title: string; theme: Palette | ThemePair }[]; baseline: number; onBaseline: (index: number) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const base = candidates.find(({ index }) => index === baseline)!;
  const compared = useMemo(() => candidates.filter(({ index }) => index !== baseline)
    .map((candidate) => ({ ...candidate, sides: compareThemes(base.theme, candidate.theme) })), [candidates, baseline]);
  const modeName = (mode: Palette['mode']) => text(mode === 'dark' ? 'Dark' : 'Light');
  return <section className="baseline-differences" aria-labelledby="baseline-title">
    <div className="section-heading">
      <h3 id="baseline-title">{text('Differences from baseline')}</h3>
      <label>{text('Baseline')}<select value={baseline} onChange={(event) => onBaseline(Number(event.currentTarget.value))}>
        {candidates.map(({ index, title }) => <option key={index} value={index}>{title}</option>)}
      </select></label>
    </div>
    <p className="field-help">{text('Measured values only. A difference is not a rating.')}</p>
    {compared.map(({ index, title, sides }) => <article key={index} aria-label={locale === 'zh-TW' ? `${title} 與${base.title} 比較`
      : `${title} compared with ${base.title[0].toLowerCase()}${base.title.slice(1)}`}>
      <h4>{title}</h4>
      {sides.map((side) => side.status === 'compared' ? <div key={side.mode}>
        <h5>{modeName(side.mode)}</h5>
        <SideDifference side={side} sides={['Baseline', 'Compared']} />
      </div> : <p key={side.mode}>{locale === 'zh-TW' ? `${modeName(side.mode)}：無法比較，${side.missing === 'base' ? base.title : title} 沒有${modeName(side.mode)}側。`
        : `${modeName(side.mode)}: not comparable, ${side.missing === 'base' ? base.title : title} has no ${side.mode} side.`}</p>)}
    </article>)}
  </section>;
}
