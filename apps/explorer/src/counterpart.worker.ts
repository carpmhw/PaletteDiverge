import { diagnoseCounterpartRequest } from '@palettediverge/color-engine';
import type { CounterpartOutcome } from '@palettediverge/color-engine';
import { parseCounterpartRequest } from '@palettediverge/palette-schema/counterpart';
import type { CounterpartRequest } from '@palettediverge/palette-schema/counterpart';
import type { CounterpartDiagnostics } from '@palettediverge/palette-schema/counterpart-diagnostics';

export type CounterpartWorkerResult = { request: CounterpartRequest; outcome: CounterpartOutcome; diagnostics: CounterpartDiagnostics } | { error: string; code?: string };

// 與 CLI 共用同一個版本化請求與引擎入口，結果因此逐欄一致；錯誤碼讓畫面分辨「來源不合格」與執行失敗。
self.addEventListener('message', (event: MessageEvent<unknown>) => {
  try {
    const request = parseCounterpartRequest(event.data);
    self.postMessage({ request, ...diagnoseCounterpartRequest(request) } satisfies CounterpartWorkerResult);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    self.postMessage({ error: error instanceof Error ? error.message : String(error), ...(code && { code }) } satisfies CounterpartWorkerResult);
  }
});
