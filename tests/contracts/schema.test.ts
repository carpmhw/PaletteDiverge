import { expect, test } from 'vitest';
import {
  ContractError,
  fingerprintSchema,
  locksSchema,
  parseAnchorsFile,
  paletteSchema,
  parseExplorationRequest,
  resultSchema,
} from '../../packages/palette-schema/src/index.ts';

const request = { schemaVersion: 1, mode: 'dark', seed: '測試' };

test('補齊一般探索的預設值', () => {
  expect(parseExplorationRequest(request)).toEqual({
    ...request,
    candidates: 512,
    count: 12,
    gamut: 'srgb',
    strategy: 'diverse',
    harmony: 'any',
    minDistance: 0.06,
  });
});

test.each([
  { candidates: 4097 },
  { count: 33 },
  { count: 1.5 },
  { minDistance: Number.NaN },
  { candidates: Number.POSITIVE_INFINITY },
  { locks: { extra: '#000000' } },
  { locks: { accent: '#gh0000' } },
  { strategy: 'image' },
  { seed: '' },
  { schemaVersion: 2 },
])('拒絕非法或未支援的請求 %j', (invalid) => {
  expect(() => parseExplorationRequest({ ...request, ...invalid })).toThrow(
    expect.objectContaining({ code: 'INVALID_INPUT' }),
  );
});

test('單主題資料契約接受 light，但拒絕編排用的 both', () => {
  expect(parseExplorationRequest({ ...request, mode: 'light' }).mode).toBe('light');
  expect(() => parseExplorationRequest({ ...request, mode: 'both' })).toThrow(
    expect.objectContaining({ code: 'INVALID_INPUT' }),
  );
});

test('fingerprint 支援跨模式傳遞，但拒絕不完整的距離角色', () => {
  const roles = {
    background: '#fafafa', surface: '#ececec', accent: '#336699',
    accentSecondary: '#663399', text: '#111111',
  };
  expect(fingerprintSchema.safeParse({ id: 'future', mode: 'light', roles }).success).toBe(true);
  expect(fingerprintSchema.safeParse({ id: 'future', mode: 'light', roles: { accent: '#112233' } }).success).toBe(false);
});

test('空結果須提供完整 diagnostics，無法將任意物件當 palette', () => {
  const diagnostics = {
    generated: 32, valid: 0, rejectedContrast: 32, rejectedSimilarity: 0,
    requested: 12, returned: 0, warnings: ['沒有合格候選'],
  };
  expect(resultSchema.safeParse({ palettes: [], diagnostics }).success).toBe(true);
  expect(resultSchema.safeParse({ palettes: [], diagnostics: { ...diagnostics, valid: -1 } }).success).toBe(false);
  expect(paletteSchema.safeParse({ id: 'incomplete', tokens: {} }).success).toBe(false);
});

test('參考色檔接受 HEX 陣列或色彩資料集物件，資料集套用與 Explorer 相同的限制', () => {
  expect(parseAnchorsFile(['#AABBCC'])).toEqual(['#aabbcc']);
  expect(parseAnchorsFile({ colors: ['#5e6ad2'], source: 's', license: 'l' })).toEqual(['#5e6ad2']);
  for (const invalid of [{ colors: [] }, { colors: ['#5e6ad2ff'] }, { colors: Array(33).fill('#5e6ad2') }, { source: 's' }]) {
    expect(() => parseAnchorsFile(invalid)).toThrow(ContractError);
  }
});

test('鎖色只接受已知角色', () => {
  expect(locksSchema.safeParse({ border: '#000000' }).success).toBe(false);
  expect(locksSchema.safeParse({ surface: '#141517' }).success).toBe(true);
});
