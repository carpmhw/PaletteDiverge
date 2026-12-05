import { expect, test } from 'vitest';
import { explore } from '../../packages/color-engine/src/index.ts';
import { exportPalette, renderDesign } from '../../packages/palette-export/src/index.ts';
import { renderPreview } from '../../packages/preview-components/src/index.ts';
import { paletteSchema, tokenRoles } from '../../packages/palette-schema/src/index.ts';

test('JSON、CSS 與 DTCG 保持同一組最終色值', () => {
  const [palette] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
  expect(paletteSchema.parse(JSON.parse(exportPalette(palette, 'json')))).toEqual(palette);
  expect(exportPalette(palette, 'css')).toContain(`[data-theme="dark"] {\n  --background: ${palette.tokens.background.hex};`);
  const dtcg = JSON.parse(exportPalette(palette, 'dtcg'));
  expect(dtcg.$type).toBe('color');
  expect(dtcg.background.$value).toMatchObject({ colorSpace: 'srgb', hex: palette.tokens.background.hex });
  expect(dtcg.background.$value.components).toHaveLength(3);
  for (const role of tokenRoles) {
    const value = dtcg[role].$value;
    const restored = value.components.map((channel: number) => Math.round(channel * 255).toString(16).padStart(2, '0'));
    if (value.alpha !== undefined) restored.push(Math.round(value.alpha * 255).toString(16).padStart(2, '0'));
    expect(`#${restored.join('')}`).toBe(palette.tokens[role].hex);
  }
  expect(renderDesign(palette)).toContain(palette.id);
});

test('離線預覽共用固定樣板並跳脫使用者輸入', () => {
  const palettes = explore({ schemaVersion: 1, mode: 'dark', seed: '</script><evil>', count: 2 }).palettes;
  const preview = renderPreview(palettes);
  expect(preview).not.toContain('<evil>');
  expect(preview).toContain('&lt;/script&gt;&lt;evil&gt;');
  expect(preview.match(/Sprint overview/g)).toHaveLength(2);
  expect(preview.match(/<table/g)?.length).toBeGreaterThanOrEqual(2);
  expect(preview).toContain('<dialog');
  expect(preview).not.toMatch(/(?:src|href)="https?:\/\//i);
});
