import { expect, type Page } from '@playwright/test';

// 已在目標面板時保留原焦點，避免無意間收合或操作隱藏的檔案欄位。
export async function openTool(page: Page, name: string): Promise<void> {
  const button = page.getByRole('toolbar', { name: /Explorer tools|探索工具/ }).getByRole('button', { name, exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator(`#${await button.getAttribute('aria-controls')}`)).toBeVisible();
}
