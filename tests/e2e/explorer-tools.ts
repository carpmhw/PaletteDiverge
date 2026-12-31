import { expect, type Page } from '@playwright/test';

// 已在目標面板時保留原焦點，避免無意間收合或操作隱藏的檔案欄位。
export async function openTool(page: Page, name: string): Promise<void> {
  const button = page.getByRole('toolbar', { name: /Explorer tools|探索工具/ }).getByRole('button', { name, exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator(`#${await button.getAttribute('aria-controls')}`)).toBeVisible();
}

// 工具佔用左欄時候選清單不可見；沒有開啟工具就不動作。
export async function closeTool(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: /^(Close tool|關閉工具)$/ });
  if (await close.isVisible()) await close.click();
  await expect(close).toHaveCount(0);
}

// 次要操作收在可收合區，已展開時不重複切換；離開工作區再返回會保留展開狀態。
export async function openMore(page: Page): Promise<void> {
  const more = page.locator('.more-actions');
  if (await more.getAttribute('open') === null) await more.locator('summary').click();
  await expect(more).toHaveAttribute('open');
}
