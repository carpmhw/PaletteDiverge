import { assertImageFileSize, imageDecodeError, inspectImage, quantizeImage } from '@palettediverge/color-engine/image';
import type { ImageExtraction, ImageOptions, ImagePixels } from '@palettediverge/color-engine/image';

// 以固定大小的畫布讀取原始 RGBA，避免過長的圖片超過瀏覽器畫布限制。
function readBitmapPixels(bitmap: ImageBitmap): ImagePixels {
  const { width, height } = bitmap;
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(width, 1024);
  canvas.height = Math.min(height, 1024);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas 2D context is unavailable.');
  // 每塊以原始大小繪製；用 copy 保留透明位置，不殘留前一塊的畫素。
  context.globalCompositeOperation = 'copy';
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += canvas.height) {
    const rows = Math.min(height - y, canvas.height);
    for (let x = 0; x < width; x += canvas.width) {
      const columns = Math.min(width - x, canvas.width);
      context.drawImage(bitmap, x, y, columns, rows, 0, 0, columns, rows);
      const tile = context.getImageData(0, 0, columns, rows).data;
      for (let row = 0; row < rows; row++) {
        const source = row * columns * 4;
        const destination = ((y + row) * width + x) * 4;
        data.set(tile.subarray(source, source + columns * 4), destination);
      }
    }
  }
  return { width, height, data };
}

// 直接交給瀏覽器解碼本機 Blob，不配置物件網址，也不將圖片交給網路 API。
export async function extractImagePaletteBlob(blob: Blob, options: ImageOptions): Promise<ImageExtraction> {
  assertImageFileSize(blob.size);
  const { format, width, height } = inspectImage(new Uint8Array(await blob.arrayBuffer()));
  let pixels: ImagePixels;
  try {
    const bitmap = await createImageBitmap(blob.slice(0, blob.size, `image/${format}`), { imageOrientation: 'none' });
    try {
      if (bitmap.width !== width || bitmap.height !== height) throw new Error('Decoded dimensions do not match the header.');
      pixels = readBitmapPixels(bitmap);
    } finally {
      bitmap.close();
    }
  } catch {
    throw imageDecodeError(format);
  }
  return quantizeImage(pixels, options);
}
