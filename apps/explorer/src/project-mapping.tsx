import { useState } from 'react';
import { exportMappedCss } from '@palettediverge/palette-export';
import type { CssMappingResult } from '@palettediverge/palette-export';
import { ContractError, parseCssMapping } from '@palettediverge/palette-schema';
import type { CssMapping, IntegrationProfile, Palette } from '@palettediverge/palette-schema';
import { LocalJson } from './local-json.tsx';
import { useExplorerLocale } from './locale.ts';

// 顯示與下載相同的映射結果，任何檢查失敗時都沒有可下載的 CSS。
export function ProjectMapping({ palette, integration }: { palette: Palette; integration?: IntegrationProfile }) {
  const { locale, text } = useExplorerLocale();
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
    <summary>{text('Review CSS mapping')}</summary>
    <p className="field-help">{text('Connect palette roles to project CSS variables. Review the mapping before downloading.')}</p>
    <LocalJson id="project-css" label={text('CSS mapping JSON')} parse={parseCssMapping} onChange={setMapping} />
    {mapping && <button type="button" onClick={() => setMapping(undefined)}>{text('Remove CSS mapping')}</button>}
    {error && <p className="error" role="alert">{locale === 'zh-TW' && `${text('CSS mapping could not be applied.')} `}<span lang="en">{error}</span></p>}
    {result && <div aria-labelledby="mapping-result-title">
      <p id="mapping-result-title">{locale === 'zh-TW' ? `${text(palette.mode === 'dark' ? 'Dark' : 'Light')}・${text('Mapped CSS')}` : `Mapped CSS for ${palette.mode}`}</p>
      <ul>{result.reviews[0].variables.map(({ name, role, hex }) => <li key={name}><code>{name}</code> ← {role ?? text('fixed')} · {hex}</li>)}</ul>
      {result.reviews[0].adminSource && <p>{text(result.reviews[0].adminSource === 'profile'
        ? 'Admin role source: project profile' : 'Admin role source: derived on demand')}</p>}
      <p>{text('Unmapped roles:')} {result.reviews[0].unmapped.join(', ') || text('None')}</p>
      <button type="button" onClick={() => download(result.css)}>{text('Download mapped CSS')}</button>
    </div>}
  </details>;
}
