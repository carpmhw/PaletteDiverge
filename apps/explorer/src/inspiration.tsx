import { useEffect, useRef, useState } from 'react';
import { useFileRead } from './file-read.ts';
import { IMAGE_MAX_COLORS } from '@palettediverge/color-engine/image';
import { extractImagePaletteBlob } from './image.ts';
import { useExplorerLocale } from './locale.ts';

// 提取數量屬於本機草稿，明確套用後才會影響生成摘要。
export function Inspiration({ seed, onUse, available }: {
  seed: string;
  available: boolean;
  onUse: (anchors: string[]) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const [file, setFile] = useState<File>();
  const [thumbnail, setThumbnail] = useState('');
  // 工具隱藏時保留本機網址，僅在撤下草稿或離開頁面時釋放。
  useEffect(() => () => {
    if (thumbnail) URL.revokeObjectURL(thumbnail);
  }, [thumbnail]);
  const [count, setCount] = useState(5);
  const [anchors, setAnchors] = useState<string[]>([]);
  const { signal, reading: busy, start, finish } = useFileRead();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  // 捨棄原檔與預覽，避免新工作區誤用前一次選檔。
  useEffect(() => {
    input.current!.value = '';
    setFile(undefined);
    setThumbnail('');
    setAnchors([]);
    setError('');
  }, [signal]);

  // 解碼失敗時不保留上一張圖的結果，避免誤用舊 anchors。
  async function extract(source?: File) {
    if (!source) return;
    if (source !== file) setThumbnail('');
    setAnchors([]);
    setError('');
    start();
    try {
      const result = await extractImagePaletteBlob(source, { count, seed });
      if (signal.aborted) return;
      if (source !== file || !thumbnail) setThumbnail(URL.createObjectURL(source));
      setAnchors(result.anchors);
    } catch (failure) {
      if (signal.aborted) return;
      input.current!.value = '';
      setThumbnail('');
      setError(failure instanceof Error ? failure.message : 'Could not extract colors.');
    } finally {
      finish();
    }
  }

  return <section className="inspector" aria-labelledby="inspiration-title">
    <div className="section-heading"><h2 id="inspiration-title">{text('Inspiration')}</h2><p>{text('PNG, JPEG or WebP. The image stays on this device.')}</p></div>
    <div className="image-draft">
      {thumbnail && <img src={thumbnail} width="300" height="200" alt={text('Local image preview')} />}
    </div>
    <div className="actions">
      <label>{text('Color groups')}<input type="number" min="1" max={IMAGE_MAX_COLORS} value={count || ''} disabled={busy} onChange={(event) => setCount(event.currentTarget.valueAsNumber)} /></label>
      <label>{text('Inspiration image')}<input ref={input} type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
        aria-invalid={Boolean(error)} aria-describedby={error ? 'image-read-error' : undefined} onChange={(event) => {
        const chosen = event.currentTarget.files?.[0];
        if (!chosen) return;
        setFile(chosen);
        void extract(chosen);
      }} /></label>
      <button type="button" disabled={!file || busy} onClick={() => void extract(file)}>{text('Extract colors')}</button>
      <button type="button" disabled={!anchors.length || !available} onClick={() => onUse(anchors)}>{text('Use anchors')}</button>
    </div>
    {busy && <p role="status">{text('Extracting colors…')}</p>}
    {error && <p id="image-read-error" role="alert" className="error">{locale === 'zh-TW' && `${text('Could not extract colors.')} `}
      <span lang="en">{error}</span> {text('Choose another image or try again.')}</p>}
    {!available && <p>{text('Switch to a single mode or Brand paired to use shared anchors.')}</p>}
    {anchors.length > 0 && <p role="status">{text('Extracted {count} colors').replace('{count}', String(anchors.length))}</p>}
    {anchors.length > 0 && <ul aria-label={text('Extracted anchors')} className="anchor-swatches">
      {anchors.map((anchor) => <li key={anchor}><span aria-hidden="true" style={{ backgroundColor: anchor }} />{anchor}</li>)}
    </ul>}
  </section>;
}
