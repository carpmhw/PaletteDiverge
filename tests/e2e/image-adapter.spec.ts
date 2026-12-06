import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';
import type { extractImagePaletteBlob } from '../../apps/explorer/src/image.ts';

declare global {
  interface Window {
    imageAdapter: { extractImagePaletteBlob: typeof extractImagePaletteBlob };
  }
}

const fixtures = new URL('../fixtures/image/', import.meta.url);
let adapter: string;

test.beforeAll(async () => {
  const bundled = await build({
    entryPoints: ['apps/explorer/src/image.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'imageAdapter',
    write: false,
  });
  adapter = bundled.outputFiles[0].text;
});

test.beforeEach(async ({ context, page }) => {
  await context.setOffline(true);
  await page.addScriptTag({ content: adapter });
});

for (const [file, anchors] of [
  ['blocks.png', ['#0000ff', '#ff0000']],
  ['blocks.jpg', ['#0000fe', '#fe0000']],
  ['blocks.webp', ['#0000ff', '#ff0000']],
  ['first-frame.png', ['#ff0000']],
  ['first-frame.webp', ['#ff0000']],
] as const) {
  test(`browser decodes ${file} offline, independent of its declared MIME type`, async ({ page }) => {
    const encoded = (await readFile(new URL(file, fixtures))).toString('base64');
    const extracted = await page.evaluate(async (base64) => {
      const blob = new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))], { type: 'application/octet-stream' });
      return window.imageAdapter.extractImagePaletteBlob(blob, { count: 2, seed: 'blocks' });
    }, encoded);
    expect(extracted.anchors).toEqual(anchors);
  });
}

test('browser reads wide rasters without losing visible pixels or reusing earlier colors', async ({ page }) => {
  const encoded = (await readFile(new URL('wide.png', fixtures))).toString('base64');
  const extracted = await page.evaluate(async (base64) => {
    const blob = new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))]);
    return window.imageAdapter.extractImagePaletteBlob(blob, { count: 2, seed: 'blocks' });
  }, encoded);
  expect(extracted.colors).toEqual([{ hex: '#0000ff', proportion: 0.5 }, { hex: '#ff0000', proportion: 0.5 }]);
});

test('browser reports transparency and corrupt raster data distinctly', async ({ page }) => {
  const transparent = await readFile(new URL('transparent.png', fixtures));
  const corrupt = (await readFile(new URL('blocks.png', fixtures))).subarray(0, 33);
  for (const [bytes, error] of [[transparent, /fully transparent/i], [corrupt, /could not decode/i]] as const) {
    await expect(page.evaluate(async (base64) => {
      const blob = new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))]);
      return window.imageAdapter.extractImagePaletteBlob(blob, { count: 2, seed: 'blocks' });
    }, bytes.toString('base64'))).rejects.toThrow(error);
  }
});

test('browser rejects large files and oversized headers before decoding pixels', async ({ page }) => {
  await expect(page.evaluate(async () => {
    const blob = new Blob([new Uint8Array(10_000_001)]);
    return window.imageAdapter.extractImagePaletteBlob(blob, { count: 2, seed: 'blocks' });
  })).rejects.toThrow(/10 MB/);

  const png = (await readFile(new URL('blocks.png', fixtures))).subarray(0, 33);
  png.writeUInt32BE(5000, 16);
  png.writeUInt32BE(4001, 20);
  await expect(page.evaluate(async (base64) => {
    const blob = new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))]);
    return window.imageAdapter.extractImagePaletteBlob(blob, { count: 2, seed: 'blocks' });
  }, png.toString('base64'))).rejects.toThrow(/20 MP/);
});
