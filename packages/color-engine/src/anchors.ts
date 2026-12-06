import { converter } from 'culori';

const toOklab = converter('oklab');

// 比較實際輸出的主色與原始參考色，避免把 gamut 或對比修正後的結果視為相同。
export function closestAnchor(hex: string, anchors: readonly string[]) {
  const color = toOklab(hex)!;
  let nearest: { anchor: string; distance: number } | undefined;
  for (const anchor of anchors) {
    const reference = toOklab(anchor)!;
    const distance = Math.hypot(color.l - reference.l, color.a - reference.a, color.b - reference.b);
    if (!nearest || distance < nearest.distance) nearest = { anchor, distance };
  }
  return nearest;
}
