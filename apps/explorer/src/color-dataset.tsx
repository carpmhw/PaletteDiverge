import { useEffect, useState } from 'react';
import { useFileRead } from './file-read.ts';
import { hexSchema } from '@palettediverge/palette-schema';
import { useExplorerLocale } from './locale.ts';

export type Attribution = { source: string; license: string };
type Dataset = Attribution & { colors: string[] };

// 來源與授權是檔案提供者的聲明；保留原文，但不嘗試連線查證。
function attributionText(value: unknown): string {
  if (value === undefined || value === null) return 'Missing';
  if (typeof value !== 'string') return 'Unrecognized';
  return value.trim() || 'Missing';
}

// 先讓使用者檢查色票與歸屬，再把有效色值交給既有的生成流程。
export function ColorDataset({ available, onUse }: {
  available: boolean;
  onUse: (colors: string[], attribution: Attribution) => void;
}) {
  const { text } = useExplorerLocale();
  const [dataset, setDataset] = useState<Dataset>();
  const { signal, reading: busy, start, finish } = useFileRead();
  const [error, setError] = useState('');
  useEffect(() => {
    setDataset(undefined);
    setError('');
  }, [signal]);

  // 檔案僅在選檔時讀取；失敗後不讓上一份預覽繼續可套用。
  async function importDataset(file: File) {
    setDataset(undefined);
    setError('');
    if (file.size > 64 * 1024) {
      setError('Color dataset exceeds 64 KiB.');
      return;
    }
    start();
    let parsed: unknown;
    try {
      const source = await file.text();
      if (signal.aborted) return;
      parsed = JSON.parse(source);
    } catch (failure) {
      if (signal.aborted) return;
      setError(failure instanceof SyntaxError ? 'Color dataset is not valid JSON.' : 'Could not read the color dataset.');
      return;
    } finally {
      finish();
    }
    if (!parsed || typeof parsed !== 'object' || !('colors' in parsed)
      || !Array.isArray(parsed.colors) || parsed.colors.length < 1 || parsed.colors.length > 32) {
      setError('Provide a colors array with 1 to 32 #RRGGBB values.');
      return;
    }
    const colors = hexSchema.array().safeParse(parsed.colors);
    if (!colors.success || colors.data.some((color) => color.length !== 7)) {
      setError('Each color must use opaque #RRGGBB notation.');
      return;
    }
    setDataset({
      colors: [...new Set(colors.data)],
      source: attributionText('source' in parsed ? parsed.source : undefined),
      license: attributionText('license' in parsed ? parsed.license : undefined),
    });
  }

  return <section className="inspector" aria-labelledby="color-dataset-title">
    <div className="section-heading">
      <h2 id="color-dataset-title">{text('Color dataset')}</h2>
      <p>{text('Import a local JSON file with colors, source and license. Source and license are shown as declared by the file.')}</p>
    </div>
    <div className="actions">
      <label>{text('Import color dataset')}<input type="file" accept=".json,application/json" disabled={busy}
        aria-invalid={Boolean(error)} aria-describedby={error ? 'color-dataset-error' : undefined} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void importDataset(file);
        }} /></label>
      <button type="button" disabled={!dataset || !available}
        onClick={() => dataset && onUse(dataset.colors, { source: dataset.source, license: dataset.license })}>
        {text('Use dataset anchors')}
      </button>
    </div>
    <p role="alert" id="color-dataset-error" className="error" hidden={!error}>{text(error)}</p>
    {!available && <p>{text('Switch to a single mode or Brand paired to use dataset anchors.')}</p>}
    {dataset && <>
      <p className="metadata">{text('Source:')} {dataset.source}<br />{text('License:')} {dataset.license}</p>
      <ul aria-label={text('Dataset anchors')} className="anchor-swatches">
        {dataset.colors.map((color) => <li key={color}><span aria-hidden="true" style={{ backgroundColor: color }} />{color}</li>)}
      </ul>
    </>}
  </section>;
}
