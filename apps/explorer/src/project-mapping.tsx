import { useState } from 'react';
import { exportMappedCss } from '@palettediverge/palette-export';
import type { CssMappingResult } from '@palettediverge/palette-export';
import { ContractError, parseCssMapping } from '@palettediverge/palette-schema';
import type { CssMapping, IntegrationProfile, Palette } from '@palettediverge/palette-schema';
import { LocalJson } from './local-json.tsx';

// 顯示與下載相同的映射結果，任何檢查失敗時都沒有可下載的 CSS。
export function ProjectMapping({ palette, integration }: { palette: Palette; integration?: IntegrationProfile }) {
  const [mapping, setMapping] = useState<CssMapping>();
  let result: CssMappingResult | undefined;
  let error = '';
  if (mapping) {
    try {
      result = exportMappedCss(palette, mapping, integration);
    } catch (failure) {
      if (!(failure instanceof ContractError)) throw failure;
      error = failure.message;
    }
  }

  // 下載僅在使用者選擇時進行；沒有修改目標網站的執行路徑。
  function download(css: string) {
    const url = URL.createObjectURL(new Blob([css], { type: 'text/css' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mapped-theme.css';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <details className="inspector">
    <summary>Review CSS mapping</summary>
    <LocalJson id="project-css" label="CSS mapping JSON" parse={parseCssMapping} onChange={setMapping} />
    {mapping && <button type="button" onClick={() => setMapping(undefined)}>Remove CSS mapping</button>}
    {error && <p className="error" role="alert">{error}</p>}
    {result && <div aria-label={`CSS mapping for ${palette.mode}`}>
      <p>Mapped CSS for {palette.mode}</p>
      <ul>{result.reviews[0].variables.map(({ name, role, hex }) => <li key={name}><code>{name}</code> ← {role ?? 'fixed'} · {hex}</li>)}</ul>
      <p>Unmapped roles: {result.reviews[0].unmapped.join(', ') || 'None'}</p>
      <button type="button" onClick={() => download(result.css)}>Download mapped CSS</button>
    </div>}
  </details>;
}
