import { auditProjectCss } from '@palettediverge/color-engine';
import type { AuditReport } from '@palettediverge/palette-schema/project-audit';

export type AuditWorkerRequest = { css: Uint8Array; review: unknown };
export type AuditWorkerResult = { report: AuditReport } | { error: string };

// 只呼叫與 CLI 相同的入口，從原始位元組重新解析；大量變數的兩兩比較因此不會卡住介面，也能中途終止。
self.addEventListener('message', (event: MessageEvent<AuditWorkerRequest>) => {
  try {
    self.postMessage({ report: auditProjectCss(event.data.css, event.data.review) } satisfies AuditWorkerResult);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies AuditWorkerResult);
  }
});
