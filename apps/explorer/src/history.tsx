import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { canonicalJson } from '@palettediverge/color-engine';
import { historySchema, historyStatusSchema } from '@palettediverge/palette-schema';
import type { History, HistoryStatus, Palette, ThemePair } from '@palettediverge/palette-schema';
import { useExplorerLocale } from './locale.ts';

const emptyHistory: History = { schemaVersion: 1, entries: [] };

// 每次修改在同一 IndexedDB transaction 讀取並寫回，避免分頁互相蓋掉紀錄。
export async function accessHistory(update?: (current: History) => History): Promise<History> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('palettediverge-history', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('history');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<History>((resolve, reject) => {
      const transaction = database.transaction('history', update ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('history');
      const read = store.get('document');
      let result: History;
      read.onsuccess = () => {
        try {
          const current = read.result === undefined ? emptyHistory : historySchema.parse(read.result);
          result = update ? update(current) : current;
          if (update) store.put(result, 'document');
        } catch (error) {
          reject(error);
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error ?? new Error('History transaction aborted.'));
    });
  } finally {
    database.close();
  }
}

// getRandomValues 也支援一般 HTTP 的靜態站，仍以可交換的 UUID v4 保存 ID。
export function createEntryId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// 面板只負責瀏覽與管理紀錄；記錄目前色票的動作放在預覽旁。清空須獨立確認，不受探索重設影響。
export function HistoryPanel({
  history, busy, onHistory, onOpen, onSave,
}: {
  history: History;
  busy: boolean;
  onHistory: (value: History) => void;
  onOpen: (theme: Palette | ThemePair) => void;
  // 另存到專案工作區；歷史紀錄本身不搬移、不改動。
  onSave: (theme: Palette | ThemePair, label: string) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const [filter, setFilter] = useState<HistoryStatus | 'all'>('all');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const confirmation = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    void accessHistory().then(onHistory, () => setNotice('Local history could not be opened.'));
  }, [onHistory]);

  // 只在交易完成後更新畫面；瀏覽器拒絕本機儲存時提供可辨識的錯誤。
  async function change(update: (current: History) => History) {
    try {
      onHistory(await accessHistory(update));
      setNotice('History updated.');
    } catch {
      setNotice('Local history could not be saved.');
    }
  }

  // 以交換檔的 ID 合併，重複匯入同一檔案不會增加紀錄。
  async function importHistory(file?: File) {
    if (!file) return;
    try {
      const incoming = historySchema.parse(JSON.parse(await file.text()));
      await change((current) => ({
        ...current, entries: [...new Map([...current.entries, ...incoming.entries].map((entry) => [entry.id, entry])).values()],
      }));
    } catch {
      setNotice('Could not import a version 1 history JSON file.');
    }
  }

  // 明確的下載動作是唯一將瀏覽器歷史帶到站點儲存以外的入口。
  function download() {
    const url = URL.createObjectURL(new Blob([canonicalJson(history)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'palette-history.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const entries = history.entries.filter(({ theme, status }) => {
    const term = query.trim().toLowerCase();
    const seeds = 'pairId' in theme ? [theme.dark.seed, theme.light.seed] : [theme.seed];
    return (filter === 'all' || status === filter) && seeds.some((seed) => seed.toLowerCase().includes(term));
  });

  return <section className="inspector" aria-labelledby="history-title">
    <div className="section-heading"><h2 id="history-title">{text('History')}</h2><p>{text('Stored in this browser.')}</p></div>
    <p role="status">{text(notice)}</p>
    <div className="actions">
      <label>{text('Search seed')}<input type="search" value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      <label>{text('History status')}<select value={filter} onChange={(event) => setFilter(event.currentTarget.value as typeof filter)}>
        <option value="all">{text('All')}</option>
        {historyStatusSchema.options.map((status) => <option key={status} value={status}>{text(status)}</option>)}
      </select></label>
    </div>
    {entries.length ? <ul>{entries.map(({ id, theme, status, createdAt }) => {
      const label = 'pairId' in theme ? `${text('Theme pair')} · ${theme.dark.seed} / ${theme.light.seed}` : `${locale === 'en' ? theme.mode : text(theme.mode === 'dark' ? 'Dark' : 'Light')} · ${theme.seed}`;
      return <li key={id}>
        <span>{label} · {text(status)} · </span>
        <time dateTime={createdAt}>{createdAt.slice(0, 10)}</time>{' '}
        <button type="button" disabled={busy} onClick={() => onOpen(theme)}>{text('Open')}</button>{' '}
        <button type="button" onClick={() => onSave(theme, label)}>{text('Add to project')}</button>{' '}
        <button type="button" onClick={() => void change((current) => ({
          ...current, entries: current.entries.filter((entry) => entry.id !== id),
        }))}>{text('Delete entry')}</button>
      </li>;
    })}</ul> : <p>{text('No matching history entries.')}</p>}
    <div className="actions">
      <label>{text('Import history JSON')}<input type="file" accept=".json,application/json" onChange={(event) => {
        void importHistory(event.currentTarget.files?.[0]);
        event.currentTarget.value = '';
      }} /></label>
      <button type="button" onClick={download}>{text('Download history JSON')}</button>
      <button type="button" disabled={history.entries.length === 0} onClick={() => confirmation.current?.showModal()}>{text('Clear history')}</button>
    </div>
    <p className="field-help">{text('The download contains history only. Project versions, notes, favorites and snapshots stay in this browser.')}</p>
    {/* 生成完成會隱藏工具面板；對話框若留在面板內會跟著隱形，卻仍鎖住整頁。 */}
    {createPortal(<dialog ref={confirmation} aria-labelledby="clear-history-title" onClose={(event) => {
      if (event.currentTarget.returnValue === 'clear') void change(() => emptyHistory);
      event.currentTarget.returnValue = '';
    }}>
      <h2 id="clear-history-title">{text('Clear all history?')}</h2>
      <p>{text('Download a copy first if you want to keep these entries.')} {text('Project versions and snapshots are not removed.')}</p>
      <form method="dialog"><button value="cancel" autoFocus>{text('Cancel')}</button>{' '}<button value="clear">{text('Clear all entries')}</button></form>
    </dialog>, document.body)}
  </section>;
}
