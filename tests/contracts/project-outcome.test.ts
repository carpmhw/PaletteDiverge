import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { explore, findProjectOutcome, hasProfileAdminRoles } from '../../packages/color-engine/src/index.ts';

const integration = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
const result = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12, integration });
const outcomes = result.integration!.palettes;

test('專案結果須 id、mode、tokenHash 三者皆相符', () => {
  const palette = result.palettes[0];
  expect(findProjectOutcome(palette, outcomes)).toBe(outcomes[0]);
  expect(findProjectOutcome({ id: palette.id, mode: palette.mode, tokenHash: 'edited' }, outcomes)).toBeUndefined();
});

test('只有整組後台角色的專案結果才算來自專案設定', () => {
  expect(hasProfileAdminRoles(outcomes[0])).toBe(true);
  expect(hasProfileAdminRoles({ ...outcomes[0], derivedTokens: { accentText: '#ffffff' } })).toBe(false);
  expect(hasProfileAdminRoles(undefined)).toBe(false);
});
