import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { ContractError } from '@palettediverge/palette-schema';
import { assertImageFileSize, IMAGE_MAX_BYTES, imageDecodeError, inspectImage, quantizeImage } from '@palettediverge/color-engine/image';
import type { ImageExtraction, ImageOptions, ImagePixels } from '@palettediverge/color-engine/image';

// 開發時從已安裝的套件讀入 WASM，Skill 建置則把同一份位元組嵌入單檔。
export const imageDecoderAssets = {
  jpeg: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm',
  png: '@jsquash/png/codec/pkg/squoosh_png_bg.wasm',
  webp: '@jsquash/webp/codec/dec/webp_dec.wasm',
};
type Format = keyof typeof imageDecoderAssets;
type Decoder = (buffer: ArrayBuffer) => Promise<ImageData>;
declare const __PALETTE_IMAGE_WASM__: Record<Format, string>;
const decoders = new Map<Format, Promise<Decoder>>();

// 解碼器只從本機位元組初始化，不啟用套件預設的 fetch 路徑。
async function loadDecoder(format: Format): Promise<Decoder> {
  const wasmBinary = typeof __PALETTE_IMAGE_WASM__ === 'undefined'
    ? await readFile(new URL(import.meta.resolve(imageDecoderAssets[format])))
    : Buffer.from(__PALETTE_IMAGE_WASM__[format], 'base64');
  switch (format) {
    case 'png': {
      const png = await import('@jsquash/png/decode.js');
      await png.init(wasmBinary);
      return png.default;
    }
    case 'jpeg': {
      const jpeg = await import('@jsquash/jpeg/decode.js');
      await jpeg.init({ wasmBinary });
      return jpeg.default;
    }
    case 'webp': {
      const webp = await import('@jsquash/webp/decode.js');
      await webp.init({ wasmBinary });
      return webp.default;
    }
  }
}

// libwebp 的靜態解碼器只接收第一個 ANMF 的影像區塊；有損 alpha 需要 VP8X。
function firstWebpFrame(bytes: Buffer, frame: NonNullable<ReturnType<typeof inspectImage>['firstFrame']>): ArrayBuffer {
  const hasAlphaChunk = bytes.toString('ascii', frame.start, frame.start + 4) === 'ALPH';
  const start = hasAlphaChunk ? 30 : 12;
  const output = Buffer.alloc(start + frame.end - frame.start);
  output.write('RIFF', 0);
  output.writeUInt32LE(output.length - 8, 4);
  output.write('WEBP', 8);
  if (hasAlphaChunk) {
    output.write('VP8X', 12);
    output.writeUInt32LE(10, 16);
    output[20] = 0x10;
    output.writeUIntLE(frame.width - 1, 24, 3);
    output.writeUIntLE(frame.height - 1, 27, 3);
  }
  bytes.copy(output, start, frame.start, frame.end);
  return Uint8Array.from(output).buffer;
}

// 只讀顯式指定的常規檔案，串流上限包含一個位元組以偵測超限。
export async function extractImagePaletteFile(path: string, options: ImageOptions): Promise<ImageExtraction> {
  let bytes: Buffer;
  try {
    const file = await stat(path);
    if (!file.isFile()) throw new ContractError('INVALID_INPUT', `Image path is not a file: ${path}`);
    assertImageFileSize(file.size);
    const chunks: Buffer[] = [];
    for await (const chunk of createReadStream(path, { end: IMAGE_MAX_BYTES })) chunks.push(chunk);
    bytes = Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError('INVALID_INPUT', `Could not read image file: ${path}`);
  }
  const { format, width, height, firstFrame } = inspectImage(bytes);
  let pixels: ImagePixels;
  try {
    let decoder = decoders.get(format);
    if (decoder === undefined) {
      decoder = loadDecoder(format);
      decoders.set(format, decoder);
    }
    pixels = await (await decoder)(firstFrame ? firstWebpFrame(bytes, firstFrame) : Uint8Array.from(bytes).buffer);
  } catch {
    throw imageDecodeError(format);
  }
  const expected = firstFrame ?? { width, height };
  if (pixels.width !== expected.width || pixels.height !== expected.height) throw imageDecodeError(format);
  if (firstFrame && (pixels.width !== width || pixels.height !== height)) {
    // 第一格可能只覆蓋畫布局部；其餘位置維持透明，避免合成任意背景色。
    const canvas = new Uint8Array(width * height * 4);
    const rowBytes = pixels.width * 4;
    for (let row = 0; row < pixels.height; row++) {
      const destination = ((firstFrame.y + row) * width + firstFrame.x) * 4;
      canvas.set(pixels.data.subarray(row * rowBytes, (row + 1) * rowBytes), destination);
    }
    pixels = { width, height, data: canvas };
  }
  return quantizeImage(pixels, options);
}
