import { expect, test } from 'vitest';

test('固定 seed 保留跨環境的亂數序列', async () => {
  const { seededRandom } = await import('../../packages/color-engine/src/reproducibility.ts');
  const random = seededRandom('20261205');
  expect([random(), random(), random()]).toEqual([
    0.6849104114808142,
    0.9218220885377377,
    0.17385316197760403,
  ]);
});

test('canonical JSON 排序巢狀物件鍵並保留陣列順序', async () => {
  const { canonicalJson } = await import('../../packages/color-engine/src/reproducibility.ts');
  expect(canonicalJson({ z: [{ b: 2, a: 1 }, 0], a: '色' })).toBe(
    '{"a":"色","z":[{"a":1,"b":2},0]}',
  );
});

test('模式參與 palette hash 與 ID，版本參與 ID', async () => {
  const { paletteIdentity } = await import('../../packages/color-engine/src/reproducibility.ts');
  const roles = { accent: '#ffcc88' };
  const dark = paletteIdentity('dark', roles, '1.0.0');
  const light = paletteIdentity('light', roles, '1.0.0');
  const upgraded = paletteIdentity('dark', roles, '1.0.1');
  expect(dark.tokenHash).toBe('17f8a6d40f63c9df6db9138a7e0d9a4c2c816bad65ad30622d50db50440131f0');
  expect(light.id).not.toBe(dark.id);
  expect(light.tokenHash).not.toBe(dark.tokenHash);
  expect(upgraded.id).not.toBe(dark.id);
  expect(upgraded.tokenHash).toBe(dark.tokenHash);
});
