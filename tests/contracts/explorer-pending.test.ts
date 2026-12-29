import { expect, test } from 'vitest';
import { parseThemeRequest } from '../../packages/palette-schema/src/index.ts';
import { pendingChanges } from '../../apps/explorer/src/active-limits.tsx';

const request = parseThemeRequest({ schemaVersion: 1, mode: 'dark', seed: 'original', candidates: 512, count: 12, harmony: 'any',
  locks: { accent: '#aabbcc' }, anchors: ['#abcdef'] });
const batch = { request, count: 12 };

test('逐項還原與 HEX 大小寫不影響其他差異', () => {
  const current = { ...request, locks: { accent: '#AABBCC' }, anchors: ['#ABCDEF'] };
  expect(pendingChanges({ ...current, seed: 'next', count: 2 }, true, batch, {})).toEqual(['Seed', 'Results', 'Exclude rejected history']);
  expect(pendingChanges({ ...current, count: 2 }, false, batch, {})).toEqual(['Results']);
  expect(pendingChanges(current, false, batch, {})).toEqual([]);
});

test('以批次識別比對專案，未知識別另行提示', () => {
  const project = { hash: 'a'.repeat(64), modes: ['dark' as const] };
  const saved = { ...batch, project: { hash: project.hash } };
  expect(pendingChanges(request, false, saved, { project }, project)).toEqual([]);
  expect(pendingChanges(request, false, saved, {}, { ...project, hash: 'b'.repeat(64) })).toEqual(['Project settings']);
  expect(pendingChanges(request, false, { ...batch, project: 'unknown' }, {}, project)).toEqual([]);
  expect(pendingChanges(request, false, { ...batch, project: 'unknown' }, {})).toEqual(['Project settings']);
});

test('獨立配對只比較實際送出的參考色', () => {
  const independent = parseThemeRequest({ schemaVersion: 1, mode: 'both', pairing: 'independent', seed: 'original' });
  expect(pendingChanges(independent, false, { ...batch, request: independent }, {})).toEqual([]);
  expect(pendingChanges(independent, false, batch, {})).toContain('Reference colors');
});
