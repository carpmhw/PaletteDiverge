import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

test('取色不外傳，CLI 與 Explorer 的 PNG anchors 一致且可用來生成', async ({ context, page }) => {
  await page.goto('/');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 4, 8);
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(4, 0, 4, 8);
    return canvas.toDataURL().split(',')[1];
  });
  const path = test.info().outputPath('inspiration.png');
  await writeFile(path, Buffer.from(png, 'base64'));
  const cli = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  const anchorsPath = test.info().outputPath('anchors.json');
  const extraction = spawnSync(process.execPath, [cli, 'extract', path, '--seed', '20261205', '--count', '2', '--out', anchorsPath], { encoding: 'utf8' });
  expect(extraction.status, extraction.stderr).toBe(0);
  const cliAnchors: string[] = JSON.parse(await readFile(anchorsPath, 'utf8'));
  expect([...cliAnchors].sort()).toEqual(['#0000ff', '#ff0000']);
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await context.setOffline(true);
  await page.getByLabel('Color groups').fill('2');
  await page.getByLabel('Inspiration image').setInputFiles(path);
  await expect(page.getByRole('list', { name: 'Extracted anchors' }).getByRole('listitem')).toHaveText(cliAnchors);
  expect(requests).toEqual([]);
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Use anchors' }).click();
  await page.getByLabel('Results').fill('1');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText(/Accent distance to/)).toBeVisible();
});
