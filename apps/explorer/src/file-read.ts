import { createContext, useContext, useState } from 'react';

// 同一工作區共用讀檔有效期；一般生成、換語言及切換工具都沿用原訊號。
export const FileReadScope = createContext<AbortSignal>(new AbortController().signal);

// 各欄位獨立互斥；換工作區立即解除限制，舊讀取的 finally 也不能解除新讀取。
export function useFileRead() {
  const signal = useContext(FileReadScope);
  const [pending, setPending] = useState<AbortSignal>();
  return {
    signal, reading: pending === signal,
    start: () => setPending(signal),
    finish: () => { if (!signal.aborted) setPending(undefined); },
  };
}
