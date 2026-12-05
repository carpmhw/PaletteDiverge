import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { buildPalette, explore, mapToGamut } from '../../packages/color-engine/src/index.ts';
import { renderPreview } from '../../packages/preview-components/src/index.ts';

test('自包含預覽可從檔案離線比較、檢查對比及操作原生對話框', async ({ context, page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'palette offline '));
  const path = join(directory, '預覽.html');
  try {
    const { palettes } = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 2 });
    await writeFile(path, renderPreview(palettes));
    await context.setOffline(true);
    const external: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith('http')) external.push(request.url());
    });
    await page.goto(pathToFileURL(path).href);
    await expect(page.getByRole('heading', { name: 'Sprint overview' })).toHaveCount(2);
    await page.getByText('Contrast report', { exact: true }).first().click();
    await expect(page.getByRole('table', { name: 'Color pairs' }).first()).toBeVisible();
    const trigger = page.getByRole('button', { name: 'Review', exact: true }).first();
    await trigger.focus();
    await trigger.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Review sprint' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    expect(external).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('透明預覽採對比報告使用的黑色底層', async ({ page }) => {
  const [original] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  const candidate = buildPalette(original, {
    ...original.tokens,
    background: mapToGamut('#00000000'),
    textMuted: mapToGamut('#777777'),
  });
  const pair = candidate.contrast.find(({ foreground, background }) => foreground === 'textMuted' && background === 'background');
  expect(pair?.pass).toBe(true);
  for (const embedded of [false, true]) {
    await page.setContent(renderPreview([candidate], embedded));
    await expect(page.locator('.sample')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  }
});
