import { expect, type Page } from '@playwright/test';

// 只暫扣下一次指定讀取，包含健檢以 slice 取得的 Blob；保留實際檔案內容與解析流程。
export async function holdRead(page: Page, method: 'text' | 'arrayBuffer') {
  await page.evaluate(method => {
    const original = Blob.prototype[method];
    Object.defineProperty(Blob.prototype, method, { configurable: true, writable: true, async value(this: Blob) {
      Object.assign(Blob.prototype, { [method]: original });
      const result = await Reflect.apply(original, this, []);
      await new Promise<void>((resolve, reject) => {
        window.addEventListener('release-read', event => (event as CustomEvent).detail ? reject(new Error('late')) : resolve(), { once: true });
        document.body.dataset.held = 'yes';
      });
      return result;
    } });
  }, method);
}

// 等到受控回覆已交給應用程式且 React 有機會繪製，再斷言沒有副作用。
export async function releaseRead(page: Page, fail = false) {
  await expect(page.locator('body')).toHaveAttribute('data-held', 'yes');
  await page.evaluate(async fail => {
    delete document.body.dataset.held;
    window.dispatchEvent(new CustomEvent('release-read', { detail: fail }));
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  }, fail);
}
