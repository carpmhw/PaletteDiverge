import { adminRolesFor, canonicalJson, hasProfileAdminRoles, inspectProjectPalette } from '@palettediverge/color-engine';
import { ContractError, adminRoles, derivedRoles, tokenRoles } from '@palettediverge/palette-schema';
import type { CssMapping, DerivedRole, IntegrationProfile, Palette, ThemePair, TokenRole } from '@palettediverge/palette-schema';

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

// 匯出前完整驗證所選模式，讓 CLI 和 Explorer 都能先從同一份結果審閱。
// 未對應角色以註解留在每個模式區塊之後，複製貼上單一 CSS 檔時仍看得到缺漏；全數對應時不輸出註解。
export function exportMappedCss(theme: Palette | ThemePair, mapping: CssMapping, profile?: IntegrationProfile) {
  const palettes = 'pairId' in theme ? [theme.dark, theme.light] : [theme];
  const reviews = palettes.map((palette) => {
    const mode = palette.mode;
    const settings = mapping.modes[mode];
    if (!settings) throw new ContractError('INVALID_INPUT', `CSS mapping does not cover ${mode}.`);
    const needsAdmin = settings.variables.some(({ role }) => (adminRoles as readonly (string | undefined)[]).includes(role));
    const project = profile?.modes[mode] ? inspectProjectPalette(palette, profile) : undefined;
    if (project?.checks.some(({ pass }) => !pass) || (project && palette.contrast.some(({ pass }) => !pass))) {
      throw new ContractError('VALIDATION_FAILED', `Project checks failed for ${mode}; CSS was not exported.`);
    }
    // 映射用到後台角色但設定未提供時即時推導；推導值不寫回色票，檢查未過就不匯出。
    // accentText 與 inkOn* 只來自專案設定（split、onText），不即時推導。
    const profiled = hasProfileAdminRoles(project);
    const derived = needsAdmin && !profiled ? adminRolesFor(palette) : undefined;
    if (derived?.checks.some(({ pass }) => !pass)) {
      throw new ContractError('VALIDATION_FAILED', `Admin role checks failed for ${mode}; CSS was not exported.`);
    }
    const derivedTokens = { ...derived?.derivedTokens, ...project?.derivedTokens };
    const adminSource = profiled ? 'profile' as const : derived ? 'derived' as const : undefined;
    const variables = settings.variables.map(({ name, role, hex }) => {
      const color = role ? palette.tokens[role as TokenRole]?.hex ?? derivedTokens[role as DerivedRole] : hex;
      // 色票與後台角色此時必定有值，缺的只可能是需由專案設定啟用的角色。
      if (!color) {
        const setting = role === 'accentText' ? 'accentUsage split' : 'onText';
        throw new ContractError('INVALID_INPUT', `CSS mapping role ${role} requires ${setting} in ${mode}.`);
      }
      return { name, role, hex: color };
    });
    const used = new Set(variables.map(({ role }) => role));
    const optional = derivedRoles.filter((role) => !(adminRoles as readonly DerivedRole[]).includes(role) && derivedTokens[role]);
    const available = [...tokenRoles, ...(adminSource ? adminRoles : []), ...optional];
    return { mode, variables, adminSource, unmapped: available.filter((role) => !used.has(role)) };
  });
  const css = reviews.map(({ mode, variables, unmapped }) => {
    const prefix = mapping.selector === 'root-data-theme' ? ':root' : '';
    const declarations = variables.map(({ name, hex }) => `  ${name}: ${hex};`).join('\n');
    const block = `${prefix}[data-theme="${mode}"] {\n${declarations}\n}\n`;
    return unmapped.length > 0 ? `${block}/* Unmapped ${mode}: ${unmapped.join(', ')} */\n` : block;
  }).join('\n');
  return { css, reviews };
}

export type CssMappingResult = ReturnType<typeof exportMappedCss>;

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
