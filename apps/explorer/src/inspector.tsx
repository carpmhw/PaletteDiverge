import { useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { canonicalJson, contrastUsage, mapToGamut } from '@palettediverge/color-engine';
import { exportFormats, exportPalette, exportThemePair } from '@palettediverge/palette-export';
import type { ExportFormat } from '@palettediverge/palette-export';
import { hexSchema, tokenRoles } from '@palettediverge/palette-schema';
import type { Palette, ProjectPalette, ThemePair, TokenRole } from '@palettediverge/palette-schema';

const controls = [
  { label: 'Lightness', key: 'l', max: 1, step: 0.01 },
  { label: 'Chroma', key: 'c', max: 0.4, step: 0.005 },
  { label: 'Hue', key: 'h', max: 360, step: 1 },
] as const;

// 已驗證的 token 使用固定 OKLCH 格式，讓滑桿從實際量化色開始。
function channels(oklch: string) {
  const [l, c, h, alpha] = oklch.slice(6, -1).replace(' / ', ' ').split(' ').map(Number);
  return { l, c, h, alpha };
}

// 修改只影響當前 palette，未通過的色對仍可探索但在旁清楚顯示。
export function Inspector({
  palette, pair, project, requestJson, onEdit,
}: {
  palette: Palette;
  pair?: ThemePair;
  project?: ProjectPalette;
  requestJson?: string;
  onEdit: (tokens: Palette['tokens']) => void;
}) {
  const [role, setRole] = useState<TokenRole>('background');
  const [draft, setDraft] = useState(palette.tokens.background.hex);
  const [values, setValues] = useState(() => channels(palette.tokens.background.oklch));
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [format, setFormat] = useState<ExportFormat>('json');
  const passed = palette.contrast.every((entry) => entry.pass);

  // 更換角色重新載入量化值，不讓上一角色的草稿誤套到新角色。
  function select(next: TokenRole) {
    setRole(next);
    setDraft(palette.tokens[next].hex);
    setValues(channels(palette.tokens[next].oklch));
    setError('');
  }

  // 手動 HEX 先走同一 sRGB 契約，注入資料與原有未通過標記都不沿用。
  function applyHex(event: FormEvent) {
    event.preventDefault();
    const parsed = hexSchema.safeParse(draft);
    if (!parsed.success) {
      setError('Enter six or eight HEX digits after #.');
      return;
    }
    const token = mapToGamut(parsed.data);
    setDraft(token.hex);
    setValues(channels(token.oklch));
    onEdit({ ...palette.tokens, [role]: token });
    setError('');
  }

  // 保留滑桿原始設定，避免低彩度時量化色相歸零破壞下一次調整。
  function adjust(key: 'l' | 'c' | 'h', value: number) {
    const next = { ...values, [key]: value };
    const token = mapToGamut({ mode: 'oklch', ...next });
    setValues(next);
    setDraft(token.hex);
    onEdit({ ...palette.tokens, [role]: token });
    setError('');
  }

  // Clipboard 或本機下載不可用時提供可辨識的錯誤，保留目前編輯。
  async function transfer(method: 'copy' | 'download', diagnostics = false) {
    const pairReport = diagnostics && pair;
    const data = pairReport ? `${canonicalJson({
      pairId: pairReport.pairId,
      dark: { ...pairReport.diagnostics.dark, contrast: pairReport.dark.contrast },
      light: { ...pairReport.diagnostics.light, contrast: pairReport.light.contrast },
    })}\n` : pair ? exportThemePair(pair, format) : exportPalette(palette, format);
    setNotice('');
    setError('');
    try {
      if (method === 'copy') {
        await navigator.clipboard.writeText(data);
        setNotice(`${format.toUpperCase()} copied.`);
      } else {
        const url = URL.createObjectURL(new Blob([data], { type: !pairReport && format === 'css' ? 'text/css' : 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = pairReport ? 'theme-pair-diagnostics.json' : `${pair ? 'theme-pair' : 'palette'}.${format === 'dtcg' ? 'tokens.json' : format}`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice('Download started.');
      }
    } catch {
      setError('Export could not complete. Try downloading instead of copying.');
    }
  }

  return (
    <section className="inspector" aria-labelledby="inspect-title">
      <div className="section-heading">
        <h2 id="inspect-title">Inspect</h2>
        <p className={passed ? 'pass' : 'error'}>{passed ? 'Required contrast passed' : 'Required contrast failed'}</p>
      </div>
      <p className="metadata">Seed <code>{palette.seed}</code> / Engine <code>{palette.engineVersion}</code> / {palette.harmony} harmony</p>
      {project && <p role="status">{project.status === 'not-applicable' ? 'Project checks not applicable'
        : project.checks.every(({ pass }) => pass) ? 'Project checks passed' : 'Project checks failed'}</p>}
      {requestJson && <details className="parameters"><summary>Generation parameters</summary><pre>{requestJson}</pre></details>}
      <div className="inspect-grid">
        <div>
          <form className="token-editor" onSubmit={applyHex}>
            <label>Semantic role
              <select value={role} onChange={(event) => select(tokenRoles[event.currentTarget.selectedIndex])}>
                {tokenRoles.map((token) => <option key={token}>{token}</option>)}
              </select>
            </label>
            <label>Token HEX<input value={draft} onChange={(event) => setDraft(event.currentTarget.value)} /></label>
            <button type="submit">Apply HEX</button>
          </form>
          <div className="token-value">
            <span aria-hidden="true" style={{ '--swatch': palette.tokens[role].hex } as CSSProperties} />
            <code>{palette.tokens[role].oklch}</code>
          </div>
          <div className="sliders">
            {controls.map(({ label, key, max, step }) => (
              <label key={key}>{label}
                <input type="range" min="0" max={max} step={step} value={values[key]} onChange={(event) => adjust(key, event.currentTarget.valueAsNumber)} />
                <output>{values[key].toFixed(key === 'h' ? 0 : 3)}</output>
              </label>
            ))}
          </div>
          <div className="export">
            <label>Export format
              <select value={format} onChange={(event) => setFormat(exportFormats[event.currentTarget.selectedIndex])}>
                {exportFormats.map((item) => <option key={item} value={item}>{item.toUpperCase()}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => void transfer('copy')}>Copy {format.toUpperCase()}</button>
            <button type="button" onClick={() => void transfer('download')}>Download {format.toUpperCase()}</button>
            {pair && <button type="button" onClick={() => void transfer('download', true)}>Download diagnostics</button>}
          </div>
          <p role="status">{notice}</p>
          {error && <p role="alert" className="error">{error}</p>}
        </div>
        <div className="table-scroll" role="region" aria-label="Contrast matrix" tabIndex={0}>
          <table>
            <caption>Contrast matrix</caption>
            <thead><tr><th scope="col">Color pair</th><th scope="col">State</th><th scope="col">Usage</th><th scope="col">Ratio</th><th scope="col">Required</th><th scope="col">Result</th></tr></thead>
            <tbody>{palette.contrast.map((pair, index) => (
              <tr key={index}>
                <th scope="row">{pair.foreground} / {pair.background}</th>
                 <td>{pair.state}</td><td>{contrastUsage(pair)}</td><td>{pair.ratio.toFixed(2)}</td><td>{pair.required || '—'}</td>
                <td>{pair.required === 0 ? 'Decorative' : pair.pass ? 'Pass' : <span className="error" title={pair.suggestion}>Fail</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
