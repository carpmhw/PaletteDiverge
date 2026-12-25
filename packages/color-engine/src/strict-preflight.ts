import type { ExplorationRequest, TokenRole } from '@palettediverge/palette-schema';
import type { StrictPreflight } from '@palettediverge/palette-schema/counterpart-diagnostics';
import { validateTokens } from './contrast.ts';
import { candidatesFor } from './generation.ts';
import { projectCheckColors, projectChecks } from './project-integration.ts';

type Check = StrictPreflight['checks'][number];
// 鎖定主色後，hover、active 由主色推導，onAccent 取黑白中最不利狀態較好的一個，都不受亂數影響。
const fixedRoles: readonly string[] = ['accent', 'accentHover', 'accentActive', 'onAccent'] satisfies TokenRole[];

// 以實際檢查函式跑一個候選，只採信顏色已固定的列，不另寫一份規則：
// 兩端都固定才下結論；另一端是表面時標為待取樣，即使這個候選剛好通過或失敗也不引用。
// onAccent 已是黑白中較佳者，仍不足就代表任何文字色都做不到，因此屬於可證的亮度界限。
// 透明主色要與表面合成後才知道結果，依賴它的檢查一律待取樣。
export function strictAccentPreflight(target: ExplorationRequest & { locks: { accent: string } }): StrictPreflight {
  const { accent } = target.locks;
  // #rrggbbff 與 6 位寫法同色，同樣可下結論。
  const opaque = accent.length === 7 || accent.endsWith('ff');
  const [tokens] = candidatesFor({ ...target, candidates: 1 });
  const checks: Check[] = [];
  for (const { foreground, background, state, ratio, required, pass } of validateTokens(tokens, target.mode)) {
    if (!fixedRoles.includes(foreground) || required === 0) continue;
    const settled = opaque && fixedRoles.includes(background);
    checks.push({
      rule: 'contrast', foreground, foregroundHex: tokens[foreground].hex, background, state, required,
      basis: foreground === 'onAccent' ? 'luminance-bound' : 'fixed-value',
      ...(settled ? { status: pass ? 'met' : 'conflict', ratio, backgroundHex: tokens[background].hex } : { status: 'pending' }),
    });
  }
  const profile = target.integration?.modes[target.mode];
  for (const check of profile ? projectChecks({ mode: target.mode, tokens }, profile).checks : []) {
    const { id, foreground, background, state, ratio, required, pass, hex, reason } = check;
    const { onFixed, foregroundHex, backgroundHex } = projectCheckColors(check, tokens, profile!);
    const fixedRole = !hex && fixedRoles.includes(foreground);
    // 帶 hex 的是固定色本身，# 開頭的是固定文字色；其他角色的顏色尚未取樣，不列入。
    // split 的主色只作填色，是否合格都不淘汰候選。
    if (!foregroundHex || !(hex || fixedRole || foreground.startsWith('#')) || (id.startsWith('textUsage.accent.') && profile!.accentUsage === 'split')) continue;
    // 只有固定色上的文字以固定色為底；其餘有比值的列都以表面為底。
    const settled = ratio === undefined ? opaque || !background : onFixed && (opaque || !fixedRole);
    checks.push({
      rule: id, foreground, foregroundHex, background, ...(onFixed && { backgroundHex }), state, required,
      basis: ratio === undefined && !id.startsWith('maxChroma.') ? 'avoided-hue' : 'fixed-value',
      ...(settled ? { status: pass ? 'met' : 'conflict', ratio, reason } : { status: 'pending' }),
    });
  }
  return { accent, target: target.mode, outcome: checks.some(({ status }) => status === 'conflict') ? 'infeasible' : 'unknown', checks };
}
