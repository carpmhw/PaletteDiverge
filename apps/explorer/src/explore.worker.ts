import { exploreThemeRequest } from '@palettediverge/color-engine';
import type { ThemeResult } from '@palettediverge/color-engine';
import { parseThemeRequest } from '@palettediverge/palette-schema';
import type { ThemeRequest } from '@palettediverge/palette-schema';

export type WorkerResult = { request: ThemeRequest; result: ThemeResult } | { error: string };

// Worker 驗證 UI 傳入的資料，讓主執行緒維持可操作並能即時終止生成。
self.addEventListener('message', (event: MessageEvent<unknown>) => {
  try {
    const request = parseThemeRequest(event.data);
    self.postMessage({ request, result: exploreThemeRequest(request) } satisfies WorkerResult);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies WorkerResult);
  }
});
