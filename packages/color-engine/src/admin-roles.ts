import { converter, wcagLuminance } from 'culori';
import type { Oklch, Rgb } from 'culori';
import type { AdminRole, Palette, ProjectCheck } from '@palettediverge/palette-schema';
import { projectContrast, projectSurfaceColor } from './contrast.ts';
import { mapToGamut } from './generation.ts';

const toOklch = converter('oklch');
const toRgb = converter('rgb');
const statuses = ['success', 'warning', 'danger', 'info'] as const;

// 原色相優先；在有限明度格點搜尋，先試原彩度再試較低彩度。
// 全部不合格時回傳原明度與彩度的色值，由呼叫端的檢查回報失敗。
export function fitHue(source: Oklch, passes: (hex: string) => boolean): string {
  for (const scale of [1, 0.5, 0]) {
    for (let step = 0; step <= 50; step++) {
      for (const lightness of step === 0 ? [source.l] : [source.l - step * 0.02, source.l + step * 0.02]) {
        if (lightness < 0 || lightness > 1) continue;
        const hex = mapToGamut({ mode: 'oklch', l: lightness, c: source.c * scale, h: source.h }).hex;
        if (passes(hex)) return hex;
      }
    }
  }
  return mapToGamut({ mode: 'oklch', l: source.l, c: source.c, h: source.h }).hex;
}

// 衍生角色維持獨立，不用覆蓋既有色票來滿足後台的相鄰對比。
export function adminRolesFor(palette: Pick<Palette, 'tokens' | 'mode'>) {
  const tokens = palette.tokens;
  const light = palette.mode === 'light';
  const background = projectSurfaceColor(palette, 'background');
  const surface = projectSurfaceColor(palette, 'surface');
  const bgLuminance = wcagLuminance(background)!;
  const surfaceLuminance = wcagLuminance(surface)!;
  const checks: ProjectCheck[] = [];
  const roles = {} as Record<AdminRole, string>;

  // 使用實際底色並把每個配對保留在報告，避免只檢查推導時的第一個表面。
  function contrast(foreground: string, hex: string, name: string, against: Rgb, required: 3 | 4.5, state: ProjectCheck['state'] = 'default') {
    const ratio = projectContrast(hex, against);
    checks.push({ id: `admin.${foreground}.${name}`, foreground, background: name, state,
      usage: required === 3 ? 'border' : 'text', ratio, required, pass: ratio >= required });
  }

  const bgDirection = light ? 1 : -1;
  const bg = toOklch(background)!;
  // 亮度排序以量化後的 WCAG 相對亮度判斷，不以取樣的 OKLCH L 代替。
  const navHierarchy = (hex: string) => light ? wcagLuminance(hex)! > bgLuminance : wcagLuminance(hex)! < bgLuminance;
  roles.navBackground = fitHue({ ...bg, l: Math.min(1, Math.max(0, bg.l + bgDirection * 0.05)) }, navHierarchy);
  checks.push({ id: 'admin.navBackground', foreground: 'navBackground', background: 'background',
    pass: navHierarchy(roles.navBackground), reason: navHierarchy(roles.navBackground) ? undefined : 'Navigation hierarchy is unavailable.' });
  const nav = toRgb(roles.navBackground)!;
  const navBase = toOklch(nav)!;
  for (const [role, offset] of [['navHover', 0.045], ['navActive', 0.09]] as const) {
    roles[role] = fitHue({ ...navBase, l: Math.min(1, Math.max(0, navBase.l - bgDirection * offset)) },
      (hex) => projectContrast(tokens.text.hex, toRgb(hex)!) >= 4.5);
  }
  const navStates = [['navBackground', 'default'], ['navHover', 'hover'], ['navActive', 'selected']] as const;
  for (const [role, source] of [['navText', 'text'], ['navTextMuted', 'textMuted']] as const) {
    roles[role] = fitHue(toOklch(tokens[source].hex)!,
      (hex) => navStates.every(([on]) => projectContrast(hex, toRgb(roles[on])!) >= 4.5));
    for (const [on, state] of navStates) contrast(role, roles[role], on, toRgb(roles[on])!, 4.5, state);
  }
  const sunk = { ...bg, l: (bg.l + toOklch(surface)!.l) / 2 };
  // 同亮度的背景與表面沒有可驗證的中間層，照原規則回報候選不適用。
  const sunkenHierarchy = (hex: string) => {
    const luminance = wcagLuminance(hex)!;
    return luminance > Math.min(bgLuminance, surfaceLuminance) && luminance < Math.max(bgLuminance, surfaceLuminance);
  };
  roles.surfaceSunken = fitHue(sunk, (hex) => sunkenHierarchy(hex)
    && [tokens.text.hex, tokens.textMuted.hex].every((text) => projectContrast(text, toRgb(hex)!) >= 4.5));
  checks.push({ id: 'admin.surfaceSunken', foreground: 'surfaceSunken', background: 'background',
    pass: sunkenHierarchy(roles.surfaceSunken), reason: sunkenHierarchy(roles.surfaceSunken) ? undefined : 'No intermediate surface.' });
  for (const role of ['text', 'textMuted'] as const) contrast(role, tokens[role].hex, 'surfaceSunken', toRgb(roles.surfaceSunken)!, 4.5);

  const surfaceColor = toOklch(surface)!;
  // 淡底保留來源色相並靠近既有表面；選取時先維護實際使用的文字角色。
  const subtleColor = (source: Oklch) => ({ ...source, l: surfaceColor.l, c: Math.min(source.c, 0.045) });
  const accent = toOklch(tokens.accent.hex)!;
  roles.accentSubtle = fitHue(subtleColor(accent), (hex) => [tokens.text.hex, tokens.link.hex]
    .every((text) => projectContrast(text, toRgb(hex)!) >= 4.5));
  for (const role of ['text', 'link'] as const) contrast(role, tokens[role].hex, 'accentSubtle', toRgb(roles.accentSubtle)!, 4.5);

  for (const status of statuses) {
    const source = toOklch(tokens[status].hex)!;
    const subtle = `${status}Subtle` as const;
    const text = `${status}Text` as const;
    const border = `${status}Border` as const;
    roles[subtle] = fitHue(subtleColor(source), (hex) => projectContrast(tokens.text.hex, toRgb(hex)!) >= 4.5);
    const tint = toRgb(roles[subtle])!;
    roles[text] = fitHue(source, (hex) => projectContrast(hex, tint) >= 4.5);
    roles[border] = fitHue(source, (hex) => projectContrast(hex, tint) >= 3 && projectContrast(hex, surface) >= 3);
    contrast('text', tokens.text.hex, subtle, tint, 4.5);
    contrast(text, roles[text], subtle, tint, 4.5);
    contrast(border, roles[border], subtle, tint, 3);
    contrast(border, roles[border], 'surface', surface, 3);
  }
  return { checks, derivedTokens: roles };
}
