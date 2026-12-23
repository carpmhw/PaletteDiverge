import { suggestAccents } from '@palettediverge/color-engine';
import type { AccentSuggestionOutcome } from '@palettediverge/color-engine';
import { parseCounterpartRequest } from '@palettediverge/palette-schema/counterpart';

export type AccentSuggestionWorkerResult = { suggestions: AccentSuggestionOutcome } | { error: string };

// 替代色搜尋與推薦分開執行，取消只需終止這個 Worker，不影響已顯示的嚴格結果。
self.addEventListener('message', (event: MessageEvent<unknown>) => {
  try {
    self.postMessage({ suggestions: suggestAccents(parseCounterpartRequest(event.data)) } satisfies AccentSuggestionWorkerResult);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies AccentSuggestionWorkerResult);
  }
});
