import { converter } from 'culori';
import type { Oklab } from 'culori';
import { ContractError } from '@palettediverge/palette-schema';
import { mapToGamut } from './generation.ts';
import { seededRandom } from './reproducibility.ts';

export const IMAGE_MAX_BYTES = 10_000_000;
export const IMAGE_MAX_PIXELS = 20_000_000;
export const IMAGE_MAX_COLORS = 32;
const THUMBNAIL_EDGE = 128;
const toOklab = converter('oklab');

type ImageFormat = 'png' | 'jpeg' | 'webp';
type Size = { width: number; height: number };
type WebpFrame = Size & { x: number; y: number; start: number; end: number };
type ImageMetadata = Size & { format: ImageFormat; firstFrame?: WebpFrame };
type Point = Pick<Oklab, 'l' | 'a' | 'b'>;
type Sample = Point & { weight: number; cluster: number };
export type ImagePixels = Size & { data: Uint8Array | Uint8ClampedArray };
export type ImageOptions = { count: number; seed: string };
export type ImageExtraction = {
  anchors: string[];
  colors: { hex: string; proportion: number }[];
};

// 相同的輸入錯誤由兩個入口回報，避免呼叫端依賴解碼器的內部訊息。
export function imageDecodeError(format: ImageFormat) {
  return new ContractError('INVALID_INPUT', `Could not decode ${format.toUpperCase()} image.`);
}

// 檔案大小要在讀取內容前檢查；位元組入口也須能單獨驗證輸入。
export function assertImageFileSize(bytes: number): void {
  if (bytes > IMAGE_MAX_BYTES) throw new ContractError('INVALID_INPUT', 'Image file exceeds the 10 MB limit.');
}

// 不信任檔名或 MIME；兩端用同一組標頭規則在配置解碼緩衝區前限制像素量。
export function inspectImage(bytes: Uint8Array): ImageMetadata {
  assertImageFileSize(bytes.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format: ImageFormat;
  let size: Omit<ImageMetadata, 'format'> | undefined;
  if (view.byteLength >= 8 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    format = 'png';
    // IHDR 必須是 PNG 的第一個區塊；其他區塊不應影響解碼配置。
    if (view.byteLength >= 33 && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
      size = { width: view.getUint32(16), height: view.getUint32(20) };
    }
  } else if (view.byteLength >= 2 && view.getUint16(0) === 0xffd8) {
    format = 'jpeg';
    size = jpegSize(view);
  } else if (view.byteLength >= 12 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    format = 'webp';
    size = webpSize(view);
  } else {
    throw new ContractError('INVALID_INPUT', 'Unsupported image format; expected PNG, JPEG, or WebP.');
  }
  if (!size || size.width === 0 || size.height === 0) throw imageDecodeError(format);
  if (size.width * size.height > IMAGE_MAX_PIXELS) {
    throw new ContractError('INVALID_INPUT', 'Image dimensions exceed the 20 MP limit.');
  }
  return { format, ...size };
}

// 只掃描 JPEG 標頭到 SOF，不解析 EXIF 或讀取壓縮掃描資料。
function jpegSize(view: DataView): Size | undefined {
  let offset = 2;
  while (offset + 3 < view.byteLength && view.getUint8(offset++) === 0xff) {
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset + 2 >= view.byteLength) return;
    const marker = view.getUint8(offset++);
    if (marker === 0xda || marker === 0xd9 || marker === 0) return;
    if (marker === 0x01) continue;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength) return;
    if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8) return;
      return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }
    offset += length;
  }
}

// RIFF 區塊用偶數邊界對齊；以容器或畫格的終點限制資料讀取。
function* webpChunks(view: DataView, offset: number, end: number) {
  while (offset + 8 <= end) {
    const tag = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > end) return;
    yield { tag, start, length };
    offset = start + length + (length % 2);
  }
}

// 有損與無損 WebP 都要查壓縮畫格標頭，不能只信任外層畫布。
function webpRasterSize(view: DataView, offset: number, end: number): Size | undefined {
  for (const { tag, start, length } of webpChunks(view, offset, end)) {
    if (tag === 0x56503820 && length >= 10) { // VP8
      if (view.getUint16(start + 3) !== 0x9d01 || view.getUint8(start + 5) !== 0x2a) return;
      return { width: view.getUint16(start + 6, true) & 0x3fff, height: view.getUint16(start + 8, true) & 0x3fff };
    } else if (tag === 0x5650384c && length >= 5) { // VP8L
      if (view.getUint8(start) !== 0x2f) return;
      const bits = view.getUint32(start + 1, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
  }
}

// WebP 用三位元組存放擴充畫布、畫格尺寸與偏移。
function readWebp24(view: DataView, offset: number): number {
  return view.getUint16(offset, true) | (view.getUint8(offset + 2) << 16);
}

// 動圖只驗證並取用第一格；解碼前確定它符合外層畫布及實際壓縮畫格。
function webpSize(view: DataView): Omit<ImageMetadata, 'format'> | undefined {
  const end = view.getUint32(4, true) + 8;
  if (end > view.byteLength || end < 20) return;
  if (view.getUint32(12) !== 0x56503858) return webpRasterSize(view, 12, end); // VP8X
  if (end < 30 || view.getUint32(16, true) !== 10) return;
  const width = readWebp24(view, 24) + 1;
  const height = readWebp24(view, 27) + 1;
  if (width * height > IMAGE_MAX_PIXELS) return { width, height };
  if (!(view.getUint8(20) & 0x02)) {
    const raster = webpRasterSize(view, 30, end);
    if (raster?.width === width && raster.height === height) return { width, height };
    return;
  }
  for (const chunk of webpChunks(view, 30, end)) {
    if (chunk.tag !== 0x414e4d46) continue; // ANMF
    if (chunk.length < 16) return;
    const firstFrame = {
      x: 2 * readWebp24(view, chunk.start),
      y: 2 * readWebp24(view, chunk.start + 3),
      width: readWebp24(view, chunk.start + 6) + 1,
      height: readWebp24(view, chunk.start + 9) + 1,
      start: chunk.start + 16,
      end: chunk.start + chunk.length,
    };
    const raster = webpRasterSize(view, firstFrame.start, firstFrame.end);
    if (raster?.width !== firstFrame.width || raster.height !== firstFrame.height) return;
    if (firstFrame.x + firstFrame.width <= width && firstFrame.y + firstFrame.height <= height) {
      return { width, height, firstFrame };
    }
    return;
  }
}

// 在縮圖格內均勻平均可見像素，保留少量可見細節，也不讓全透明 RGB 污染色群。
function thumbnailSamples({ width, height, data }: ImagePixels): Sample[] {
  const scale = Math.min(1, THUMBNAIL_EDGE / Math.max(width, height));
  const columns = Math.max(1, Math.round(width * scale));
  const rows = Math.max(1, Math.round(height * scale));
  const histogram = new Map<number, number>();
  for (let row = 0; row < rows; row++) {
    const firstY = Math.floor(row * height / rows);
    const lastY = Math.floor((row + 1) * height / rows);
    for (let column = 0; column < columns; column++) {
      const firstX = Math.floor(column * width / columns);
      const lastX = Math.floor((column + 1) * width / columns);
      let red = 0, green = 0, blue = 0, visible = 0;
      for (let y = firstY; y < lastY; y++) {
        for (let x = firstX; x < lastX; x++) {
          const pixel = (y * width + x) * 4;
          if (data[pixel + 3] === 0) continue;
          red += data[pixel];
          green += data[pixel + 1];
          blue += data[pixel + 2];
          visible++;
        }
      }
      if (visible === 0) continue;
      const rgb = Math.round(red / visible) * 65536 + Math.round(green / visible) * 256 + Math.round(blue / visible);
      histogram.set(rgb, (histogram.get(rgb) ?? 0) + visible);
    }
  }
  // 固定起始順序，讓相同的縮圖色彩分布不受像素掃描順序影響。
  return [...histogram.entries()].sort(([left], [right]) => left - right).map(([rgb, weight]) => {
    const color = toOklab({ mode: 'rgb', r: (rgb >>> 16) / 255, g: ((rgb >>> 8) & 255) / 255, b: (rgb & 255) / 255 });
    return { ...color, weight, cluster: -1 };
  });
}

// 指派與 k-means++ 都用相同的平方距離，避免不必要的開根號。
function squaredDistance(left: Point, right: Point): number {
  return (left.l - right.l) ** 2 + (left.a - right.a) ** 2 + (left.b - right.b) ** 2;
}

// 同一份 RGBA、count、seed 產生同一組 anchor；最大縮圖及迭代次數限制工作量。
export function quantizeImage(pixels: ImagePixels, { count, seed }: ImageOptions): ImageExtraction {
  if (!Number.isInteger(count) || count < 1 || count > IMAGE_MAX_COLORS) {
    throw new ContractError('INVALID_INPUT', `Image color count must be an integer from 1 to ${IMAGE_MAX_COLORS}.`);
  }
  if (!seed) throw new ContractError('INVALID_INPUT', 'Image extraction requires a non-empty seed.');
  const area = pixels.width * pixels.height;
  if (!Number.isInteger(pixels.width) || !Number.isInteger(pixels.height) || pixels.width < 1 || pixels.height < 1 ||
      area > IMAGE_MAX_PIXELS || pixels.data.length !== area * 4) {
    throw new ContractError('INVALID_INPUT', 'Invalid image pixel dimensions or RGBA data.');
  }
  const samples = thumbnailSamples(pixels);
  if (samples.length === 0) throw new ContractError('INVALID_INPUT', 'Image is fully transparent.');

  const random = seededRandom(seed);
  const centers: Point[] = [samples[Math.floor(random() * samples.length)]];
  const distances = samples.map(() => Infinity);
  for (let index = 1; index < Math.min(count, samples.length); index++) {
    const newest = centers[index - 1];
    let total = 0;
    for (const [sampleIndex, sample] of samples.entries()) {
      const distance = Math.min(distances[sampleIndex], squaredDistance(sample, newest) * sample.weight);
      distances[sampleIndex] = distance;
      total += distance;
    }
    let remaining = random() * total;
    const next = distances.findIndex((distance) => (remaining -= distance) < 0);
    centers.push(samples[next === -1 ? distances.findLastIndex((distance) => distance > 0) : next]);
  }

  let weights = centers.map(() => 0);
  for (let iteration = 0; iteration < 24; iteration++) {
    const sums = centers.map(() => ({ l: 0, a: 0, b: 0 }));
    weights = centers.map(() => 0);
    let changed = false;
    for (const sample of samples) {
      let best = 0;
      let distance = squaredDistance(sample, centers[0]);
      for (let index = 1; index < centers.length; index++) {
        const candidate = squaredDistance(sample, centers[index]);
        if (candidate < distance) {
          best = index;
          distance = candidate;
        }
      }
      changed ||= sample.cluster !== best;
      sample.cluster = best;
      weights[best] += sample.weight;
      sums[best].l += sample.l * sample.weight;
      sums[best].a += sample.a * sample.weight;
      sums[best].b += sample.b * sample.weight;
    }
    for (const [index, weight] of weights.entries()) {
      if (weight === 0) continue;
      const sum = sums[index];
      centers[index] = { l: sum.l / weight, a: sum.a / weight, b: sum.b / weight };
    }
    if (!changed) break;
  }

  const palette = new Map<string, number>();
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  for (const [index, weight] of weights.entries()) {
    if (weight === 0) continue;
    const { hex } = mapToGamut({ mode: 'oklab', ...centers[index] });
    palette.set(hex, (palette.get(hex) ?? 0) + weight);
  }
  const colors = [...palette.entries()]
    .sort(([left, leftWeight], [right, rightWeight]) => rightWeight - leftWeight || (left < right ? -1 : 1))
    .map(([hex, weight]) => ({ hex, proportion: weight / total }));
  return { anchors: colors.map(({ hex }) => hex), colors };
}
