import { refinePalette } from '@palettediverge/color-engine';
import type { RefinementOutcome } from '@palettediverge/color-engine';
import { parseRefinementRequest } from '@palettediverge/palette-schema/refinement';

export type RefinementWorkerResult = { outcome: RefinementOutcome } | { error: string };

// 只解析請求並呼叫引擎；是否仍對應目前草稿由工作區判斷。
self.addEventListener('message', (event: MessageEvent<unknown>) => {
  try {
    self.postMessage({ outcome: refinePalette(parseRefinementRequest(event.data)) } satisfies RefinementWorkerResult);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies RefinementWorkerResult);
  }
});
