import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractImagePaletteFile } from '../../apps/cli/src/image.ts';
import { inspectImage, quantizeImage } from '../../packages/color-engine/src/image.ts';

const fixtures = new URL('../fixtures/image/', import.meta.url);
const options = { count: 2, seed: 'blocks' };

describe('local image extraction', () => {
  it.each([
    ['blocks.png', ['#0000ff', '#ff0000']],
    ['blocks.jpg', ['#0000fe', '#fe0000']],
    ['blocks.webp', ['#0000ff', '#ff0000']],
  ])('decodes %s into two equally represented anchors', async (filename, anchors) => {
    const path = fileURLToPath(new URL(filename, fixtures));
    expect(await extractImagePaletteFile(path, options)).toEqual({
      anchors,
      colors: anchors.map((hex) => ({ hex, proportion: 0.5 })),
    });
  });

  it.each(['png', 'webp'])('excludes fully transparent %s pixels', async (format) => {
    const visible = fileURLToPath(new URL(`one-visible.${format}`, fixtures));
    const transparent = fileURLToPath(new URL(`transparent.${format}`, fixtures));
    expect((await extractImagePaletteFile(visible, options)).colors).toEqual([{ hex: '#00ff00', proportion: 1 }]);
    await expect(extractImagePaletteFile(transparent, options)).rejects.toThrow(/fully transparent/i);
  });

  it.each(['png', 'webp'])('extracts only the first frame of animated %s', async (format) => {
    const path = fileURLToPath(new URL(`first-frame.${format}`, fixtures));
    expect((await extractImagePaletteFile(path, options)).anchors).toEqual(['#ff0000']);
  });

  it('preserves lossy WebP alpha when the first frame only covers part of the canvas', async () => {
    const path = fileURLToPath(new URL('first-frame-lossy-alpha.webp', fixtures));
    const extracted = await extractImagePaletteFile(path, { ...options, count: 1 });
    expect(extracted.colors).toEqual([{ hex: '#274b8d', proportion: 1 }]);
  });

  it('rejects a file over 10 MB before checking its format', () => {
    expect(() => inspectImage(new Uint8Array(10_000_001))).toThrow(/10 MB/);
  });

  it('accepts the exact 20 MP dimension limit and rejects larger PNG headers', async () => {
    const png = await readFile(new URL('blocks.png', fixtures));
    png.writeUInt32BE(5000, 16);
    png.writeUInt32BE(4000, 20);
    expect(inspectImage(png)).toEqual({ format: 'png', width: 5000, height: 4000 });
    png.writeUInt32BE(4001, 20);
    expect(() => inspectImage(png)).toThrow(/20 MP/);
  });

  it('rejects an oversized JPEG frame before entropy decoding', async () => {
    const jpeg = await readFile(new URL('blocks.jpg', fixtures));
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08]));
    jpeg.writeUInt16BE(4001, frame + 5);
    jpeg.writeUInt16BE(5000, frame + 7);
    expect(() => inspectImage(jpeg)).toThrow(/20 MP/);
  });

  it('rejects an oversized WebP frame before decoding', async () => {
    const webp = await readFile(new URL('blocks.webp', fixtures));
    expect(webp.toString('ascii', 12, 16)).toBe('VP8L');
    webp.writeUInt32LE((5000 - 1) | ((4001 - 1) << 14), 21);
    expect(() => inspectImage(webp)).toThrow(/20 MP/);
  });

  it('distinguishes unsupported formats from corrupt image headers', () => {
    expect(() => inspectImage(new TextEncoder().encode('GIF89a'))).toThrow(/PNG, JPEG, or WebP/);
    expect(() => inspectImage(Uint8Array.of(0xff, 0xd8, 0xff))).toThrow(/could not decode/i);
  });

  it('rejects invalid options for quantization', () => {
    const pixels = { width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255) };
    expect(() => quantizeImage(pixels, { count: 0, seed: 'blocks' })).toThrow(/count/i);
    expect(() => quantizeImage(pixels, { count: 1, seed: '' })).toThrow(/seed/i);
  });

  it('uses the same exact clusters and ordering on repeated runs with a fixed seed', () => {
    const pixels = {
      width: 4,
      height: 1,
      data: Uint8Array.of(255, 0, 0, 255, 235, 0, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0),
    };
    const result = {
      anchors: ['#f50000', '#0000ff'],
      colors: [{ hex: '#f50000', proportion: 2 / 3 }, { hex: '#0000ff', proportion: 1 / 3 }],
    };
    expect(quantizeImage(pixels, options)).toEqual(result);
    expect(quantizeImage(pixels, options)).toEqual(result);
  });

  it('uses the specified seed when a color can cluster on either side', () => {
    const pixels = {
      width: 3,
      height: 1,
      data: Uint8Array.of(0, 0, 0, 255, 99, 99, 99, 255, 255, 255, 255, 255),
    };
    expect(quantizeImage(pixels, { count: 2, seed: 'a' }).anchors).toEqual(['#aeaeae', '#000000']);
    expect(quantizeImage(pixels, { count: 2, seed: 'b' }).anchors).toEqual(['#212121', '#ffffff']);
  });

  it('reduces a high-frequency image before clustering', () => {
    const data = new Uint8Array(256 * 256 * 4);
    for (let pixel = 0; pixel < 256 * 256; pixel++) {
      const value = pixel % 2 === 0 ? 0 : 255;
      data.set([value, value, value, 255], pixel * 4);
    }
    expect(quantizeImage({ width: 256, height: 256, data }, options).colors).toEqual([
      { hex: '#808080', proportion: 1 },
    ]);
  });
});
