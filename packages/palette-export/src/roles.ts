import { adminRolesFor, hasProfileAdminRoles, inspectProjectPalette } from '@palettediverge/color-engine';
import { ContractError, adminRoles, derivedRoles, tokenRoles } from '@palettediverge/palette-schema';
import type { DerivedRole, IntegrationProfile, Palette, TokenRole } from '@palettediverge/palette-schema';

type Source = { name: string; role?: TokenRole | DerivedRole; hex?: string };
export type RolePair = { foreground: string; background: string; required: number };

// 列出去重後的前幾項規則或色對，讓使用者知道要改什麼而不必另外執行 validate。
const listed = (ids: readonly string[]) => {
  const unique = [...new Set(ids)];
  return ` Failed: ${unique.slice(0, 6).join(', ')}${unique.length > 6 ? `, ${unique.length - 6} more` : ''}.`;
};

// CSS 映射與框架映射共用的角色解析與檢查：任何適用檢查失敗就丟出錯誤，不回傳部分結果。
// pairs 列出已驗證的相鄰色對（角色名稱），讓套用後的檔案能以實際值重算同一組要求。
// explain 只由框架匯出開啟；既有 CSS 映射的訊息會寫進預覽頁，維持原文。
export function resolveVariables(palette: Palette, sources: readonly Source[], profile?: IntegrationProfile, explain = false) {
  const mode = palette.mode;
  const needsAdmin = sources.some(({ role }) => (adminRoles as readonly (string | undefined)[]).includes(role));
  const project = profile?.modes[mode] ? inspectProjectPalette(palette, profile) : undefined;
  const failed = project ? [...project.checks.filter(({ pass }) => !pass).map(({ id }) => id),
    ...palette.contrast.filter(({ pass }) => !pass).map(({ foreground, background }) => `${foreground} / ${background}`)] : [];
  if (failed.length) throw new ContractError('VALIDATION_FAILED', `Project checks failed for ${mode}; CSS was not exported.${explain ? listed(failed) : ''}`);
  // 映射用到後台角色但設定未提供時即時推導；推導值不寫回色票，檢查未過就不匯出。
  // accentText 與 inkOn* 只來自專案設定（split、onText），不即時推導。
  const profiled = hasProfileAdminRoles(project);
  const derived = needsAdmin && !profiled ? adminRolesFor(palette) : undefined;
  const adminFailed = derived?.checks.filter(({ pass }) => !pass).map(({ id }) => id) ?? [];
  if (adminFailed.length) throw new ContractError('VALIDATION_FAILED', `Admin role checks failed for ${mode}; CSS was not exported.${explain ? listed(adminFailed) : ''}`);
  const derivedTokens = { ...derived?.derivedTokens, ...project?.derivedTokens };
  const adminSource = profiled ? 'profile' as const : derived ? 'derived' as const : undefined;
  const variables = sources.map(({ name, role, hex }) => {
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
  // 只作填色的主色雖列為通過，比值並未達到文字門檻，不能當成套用後的要求。
  const pairs = [...palette.contrast, ...(derived?.checks ?? []), ...(project?.checks ?? [])].flatMap(({ foreground, background, ratio, required }): RolePair[] =>
    background && required && ratio !== undefined && ratio >= required ? [{ foreground, background, required }] : []);
  return { variables, adminSource, unmapped: available.filter((role) => !used.has(role)), pairs };
}
