import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const utf8 = new TextEncoder();

// 以 UTF-8 FNV-1a 初始化 Mulberry32，避免依賴主機亂數與字元編碼。
export function seededRandom(seed: string): () => number {
  let state = 0x811c9dc5;
  for (const byte of utf8.encode(seed)) {
    state = Math.imul(state ^ byte, 0x01000193);
  }
  // 亂數狀態只保存在本次探索，不會影響其他探索或環境。
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };
}

// 對已驗證的 JSON 資料排序物件鍵，不改變有語意的陣列順序。
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const entries = Object.entries(item) as [string, unknown][];
    return Object.fromEntries(entries.sort(([left], [right]) => (left < right ? -1 : Number(left > right))));
  });
}

// 版本用來識別生成來源；純色碼雜湊則保留跨引擎版本比較的能力。
export function paletteIdentity(mode: 'dark' | 'light', roles: Record<string, string>, engineVersion: string) {
  const tokenHash = canonicalHash({ mode, roles });
  return { id: `${mode}-${engineVersion}-${tokenHash}`, tokenHash };
}

// 配色與雙主題組合使用相同的 canonical 雜湊規則。
export function canonicalHash(value: unknown): string {
  return bytesToHex(sha256(utf8.encode(canonicalJson(value))));
}
