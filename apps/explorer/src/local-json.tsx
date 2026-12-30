import { useEffect, useState } from 'react';
import { useFileRead } from './file-read.ts';
import { useExplorerLocale } from './locale.ts';

// 讓缺檔提示能聚焦原選檔欄位；讀取失敗時清除先前設定以免意外沿用。
export function LocalJson<T>({ id, label, disabled, parse, onChange }: {
  id: string; label: string; disabled?: boolean; parse: (input: unknown) => T; onChange: (data?: T) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const [error, setError] = useState('');
  const { signal, reading, start, finish } = useFileRead();
  useEffect(() => setError(''), [signal]);

  // JSON 解析和檔案 I/O 都是在這個使用者輸入邊界處理。
  async function read(file: File) {
    start();
    setError('');
    let data: T;
    try {
      const source = await file.text();
      if (signal.aborted) return;
      data = parse(JSON.parse(source));
    } catch (failure) {
      if (signal.aborted) return;
      onChange();
      setError(failure instanceof Error ? failure.message : 'Unable to read JSON.');
      return;
    } finally {
      finish();
    }
    onChange(data);
  }

  return <>
    <label>{label}<input id={id} type="file" accept=".json,application/json" disabled={disabled || reading}
      aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void read(file);
      }} /></label>
    <p id={`${id}-error`} role="alert" className="error" hidden={!error}>
      {error && locale === 'zh-TW' && `${text('Unable to read JSON.')} `}<span lang="en">{error}</span>
    </p>
  </>;
}
