import { canonicalJson } from '@palettediverge/color-engine';
import { tokenRoles } from '@palettediverge/palette-schema';
import type { Palette, ThemePair } from '@palettediverge/palette-schema';

export const exportFormats = ['css', 'json', 'dtcg'] as const;
export type ExportFormat = typeof exportFormats[number];

// 預覽和 CSS 檔共用角色名稱，方便將匯出的 token 直接接到深色範圍。
export function cssVariables(tokens: Palette['tokens']): string {
  return tokenRoles.map((role) => `--${role}: ${tokens[role].hex};`).join('\n  ');
}

// 輸入已通過 palette 契約，輸出以最終 sRGB 色碼作為共同來源。
export function exportPalette(palette: Palette, format: ExportFormat): string {
  switch (format) {
    case 'css':
      return `[data-theme="${palette.mode}"] {\n  ${cssVariables(palette.tokens)}\n}\n`;
    case 'json':
      return `${canonicalJson(palette)}\n`;
    case 'dtcg': {
      const tokens = tokenRoles.map((role) => {
        const source = palette.tokens[role].hex;
        const byte = (offset: number) => Number.parseInt(source.slice(offset, offset + 2), 16);
        return [role, {
          $value: {
            colorSpace: 'srgb',
            components: [byte(1) / 255, byte(3) / 255, byte(5) / 255],
            hex: source.slice(0, 7),
            ...(source.length === 9 && { alpha: byte(7) / 255 }),
          },
        }];
      });
      return `${JSON.stringify({ $type: 'color', ...Object.fromEntries(tokens) }, null, 2)}\n`;
    }
  }
}

// 雙主題 CSS 各有獨立選擇器；DTCG 以模式分組，不把自訂配對資料冒充 DTCG token。
export function exportThemePair(pair: ThemePair, format: ExportFormat): string {
  switch (format) {
    case 'css':
      return `${exportPalette(pair.dark, 'css')}\n${exportPalette(pair.light, 'css')}`;
    case 'json':
      return `${canonicalJson(pair)}\n`;
    case 'dtcg':
      return `${JSON.stringify({
        dark: JSON.parse(exportPalette(pair.dark, 'dtcg')),
        light: JSON.parse(exportPalette(pair.light, 'dtcg')),
      }, null, 2)}\n`;
  }
}

// 僅由明確選定的 palette 產生整合摘要，使報告與實際匯出可核對。
export function renderDesign(palette: Palette, heading = '# Selected theme'): string {
  const failed = palette.contrast.filter((pair) => !pair.pass);
  const safe = (text: string) => text.replace(/[\r\n`<>]/g, ' ');
  return [
    heading, '',
    `- Palette: \`${safe(palette.id)}\``,
    `- Mode: ${palette.mode}`,
    `- Seed: \`${safe(palette.seed)}\``,
    `- Engine: \`${safe(palette.engineVersion)}\``,
    `- Token hash: \`${palette.tokenHash}\``,
    `- Required color pairs: ${failed.length === 0 ? 'Pass' : `${failed.length} failed`}`, '',
    '| Role | sRGB | OKLCH |', '| --- | --- | --- |',
    ...tokenRoles.map((role) => `| ${role} | ${palette.tokens[role].hex} | ${palette.tokens[role].oklch} |`),
    '', 'Apply only within the selected theme scope. These checks do not certify site-wide accessibility.', '',
  ].join('\n');
}

// 具名保留兩份對比結果，避免整合階段只採用其中一種模式。
export function renderPairDesign(pair: ThemePair): string {
  return `# Selected theme pair\n\n- Strategy: ${pair.strategy}\n\n${renderDesign(pair.dark, '## Dark')}\n${renderDesign(pair.light, '## Light')}`;
}
