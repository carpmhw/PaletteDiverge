import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const kinds = ['counterpart', 'explore', 'accent', 'refinement', 'audit'] as const;
type WorkerKind = typeof kinds[number];
type Exchange = { kind: WorkerKind; request: unknown; response?: unknown };
type WorkerProbe = {
  log: Exchange[]; held: Record<WorkerKind, boolean>; fail: Record<WorkerKind, boolean>;
  queue: { kind: WorkerKind; deliver: () => void }[]; release: (kind: WorkerKind) => void;
};
declare global { interface Window { workerProbe: WorkerProbe } }

// 只在測試頁面包裝真實 Worker：記錄送出的請求與實際回覆，並可暫扣回覆或改成失敗，用來控制時序而不靠固定等待。
export async function instrumentWorkers(page: Page) {
  await page.addInitScript((kinds) => {
    const Native = window.Worker;
    const none = () => Object.fromEntries(kinds.map((kind) => [kind, false])) as Record<WorkerKind, boolean>;
    const probe: WorkerProbe = {
      log: [], held: none(), fail: none(), queue: [],
      release(kind) {
        probe.held[kind] = false;
        const ready = probe.queue.filter((item) => item.kind === kind);
        probe.queue = probe.queue.filter((item) => item.kind !== kind);
        for (const { deliver } of ready) deliver();
      },
    };
    window.workerProbe = probe;
    window.Worker = class extends Native {
      #handler: ((event: MessageEvent) => void) | null = null;
      #kind: WorkerKind | undefined;
      #exchange: Exchange | undefined;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        const name = String(url);
        this.#kind = name.includes('counterpart.worker') ? 'counterpart' : name.includes('explore.worker') ? 'explore'
          : name.includes('accent-suggestion.worker') ? 'accent' : name.includes('refinement.worker') ? 'refinement' : name.includes('audit.worker') ? 'audit' : undefined;
        super.addEventListener('message', (event: MessageEvent) => {
          const kind = this.#kind;
          if (!kind) return this.#handler?.call(this, event);
          const data = probe.fail[kind] ? { error: 'Injected failure' } : event.data;
          const deliver = () => {
            if (this.#exchange) this.#exchange.response = data;
            this.#handler?.call(this, new MessageEvent('message', { data }));
          };
          if (probe.held[kind]) probe.queue.push({ kind, deliver });
          else deliver();
        });
      }
      get onmessage() { return this.#handler; }
      set onmessage(handler) { this.#handler = handler; }
      postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]) {
        if (this.#kind) probe.log.push(this.#exchange = { kind: this.#kind, request: message });
        super.postMessage(message, options as StructuredSerializeOptions);
      }
    } as typeof Worker;
  }, kinds);
}

// 操作頁面中的探針：暫扣後續回覆、放行已暫扣者，或把之後的回覆改為失敗，讀取請求與回覆紀錄。
export const hold = (page: Page, kind: WorkerKind) => page.evaluate((kind) => { window.workerProbe.held[kind] = true; }, kind);
export const release = (page: Page, kind: WorkerKind) => page.evaluate((kind) => window.workerProbe.release(kind), kind);
export const failNext = (page: Page, kind: WorkerKind, fail: boolean) => page.evaluate(([kind, fail]) => { window.workerProbe.fail[kind] = fail; }, [kind, fail] as const);
// 等到 Worker 已算完、回覆被暫扣：代表「晚到的回覆」已就緒，之後才改設定或取消。
export const expectQueued = (page: Page, kind: WorkerKind, count: number) =>
  expect.poll(() => page.evaluate((kind) => window.workerProbe.queue.filter((item) => item.kind === kind).length, kind)).toBe(count);
export const exchanges = (page: Page) => page.evaluate(() => window.workerProbe.log);
