import { converter } from 'culori';
import type { IntegrationProfile, IntegrationReport, ModeIntegration, Palette, ProjectCheck, ProjectDiagnostics, ProjectPalette, ProjectSurface, TokenRole } from '@palettediverge/palette-schema';
import { paint, projectContrast, projectSurfaceColor } from './contrast.ts';
import { canonicalHash } from './reproducibility.ts';
import { adminRolesFor, fitHue } from './admin-roles.ts';

const toOklch = converter('oklch');
const toRgb = converter('rgb');
export const neutralChroma = 0.02;

type PaletteColors = Pick<Palette, 'mode' | 'tokens'>;

// 透明角色必須有實際表面；不能拿未合成的色相或彩度當畫面結果。
function displayedOklch(palette: PaletteColors, role: TokenRole, over?: ProjectSurface) {
  const color = toRgb(palette.tokens[role].hex)!;
  if (!over && color.alpha !== undefined && color.alpha < 1) return undefined;
  if (!over) return toOklch(color)!;
  const surface = projectSurfaceColor(palette, over);
  return toOklch(role === over ? surface : paint(color, surface))!;
}

// 以最終 HEX 與使用者明確指定的模式規則評估，不調整候選或鎖定色。
export function projectChecks(palette: PaletteColors, profile: ModeIntegration): Pick<ProjectPalette, 'checks' | 'derivedTokens'> {
  const checks: ProjectCheck[] = [];
  for (const [role, surfaces] of Object.entries(profile.textUsage ?? {})) {
    const foreground = role as keyof Palette['tokens'];
    for (const surface of surfaces) {
      const ratio = projectContrast(palette.tokens[foreground].hex, projectSurfaceColor(palette, surface));
      // split 的主色只作填色：仍記錄比值供審閱，但不因此淘汰候選。
      const fillOnly = role === 'accent' && profile.accentUsage === 'split';
      checks.push({ id: `textUsage.${role}.${surface}`, foreground, background: surface, state: 'default',
        usage: fillOnly ? 'fill' : 'text', ratio, required: 4.5, pass: fillOnly || ratio >= 4.5,
        ...(fillOnly && { reason: 'Fill only; use accentText for text.' }) });
    }
  }
  let accentText: string | undefined;
  if (profile.accentUsage === 'split') {
    const surfaces = profile.textUsage!.accent!.map((name) => [name, projectSurfaceColor(palette, name)] as const);
    accentText = fitHue(toOklch(palette.tokens.accent.hex)!,
      (hex) => surfaces.every(([, color]) => projectContrast(hex, color) >= 4.5));
    for (const [surface, color] of surfaces) {
      const ratio = projectContrast(accentText, color);
      checks.push({ id: `textUsage.accentText.${surface}`, foreground: 'accentText', background: surface, state: 'default',
        usage: 'text', ratio, required: 4.5, pass: ratio >= 4.5 });
    }
  }
  for (const { id, roles, from, to, over } of profile.avoidHues ?? []) {
    for (const role of roles) {
      const color = displayedOklch(palette, role, over);
      const hue = color?.h ?? 0;
      const inRange = from < to ? hue >= from && hue <= to : hue >= from || hue <= to;
      checks.push({ id: `avoidHues.${id}`, foreground: role, background: over,
        pass: Boolean(color && (color.c < neutralChroma || !inRange)),
        reason: !color ? 'Specify a compositing surface.' : inRange && color.c >= neutralChroma ? 'Hue is inside the excluded range.' : undefined });
    }
  }
  for (const [role, rule] of Object.entries(profile.maxChroma ?? {})) {
    const foreground = role as keyof Palette['tokens'];
    const { limit, over } = typeof rule === 'number' ? { limit: rule, over: undefined } : rule;
    const color = displayedOklch(palette, foreground, over);
    checks.push({ id: `maxChroma.${role}`, foreground, background: over,
      pass: Boolean(color && color.c <= limit), reason: !color ? 'Specify a compositing surface.'
        : color.c > limit ? `Chroma exceeds ${limit}.` : undefined });
  }
  for (const { id, hex, on, minContrast, awayFrom, minHueDistance, textOn } of profile.fixedColors ?? []) {
    const fixed = toOklch(hex)!;
    if (textOn) {
      // 文字印在固定色上，與表面無關故每組只列一筆；不帶 hex，以免被當成固定色色塊或其底色對比列。
      const ratio = projectContrast(textOn.color.startsWith('#') ? textOn.color
        : palette.tokens[textOn.color as TokenRole].hex, toRgb(hex)!);
      checks.push({ id: `fixedColors.${id}.textOn`, foreground: textOn.color, background: id, state: 'default',
        usage: 'text', ratio, required: textOn.minContrast, pass: ratio >= textOn.minContrast });
    }
    for (const surface of on) {
      const ratio = projectContrast(hex, projectSurfaceColor(palette, surface));
      checks.push({ id: `fixedColors.${id}`, foreground: id, background: surface, state: 'default', hex,
        usage: minContrast === 4.5 ? 'text' : 'fill', ratio, required: minContrast, pass: ratio >= minContrast });
      for (const role of awayFrom ?? []) {
        const color = displayedOklch(palette, role, surface)!;
        const delta = Math.abs((color.h ?? 0) - (fixed.h ?? 0));
        const pass = fixed.c >= neutralChroma && color.c >= neutralChroma && Math.min(delta, 360 - delta) >= minHueDistance!;
        checks.push({ id: `fixedColors.${id}`, foreground: role, background: surface, pass,
          reason: pass ? undefined : `Hue is too close to ${id} or is neutral.` });
      }
    }
  }
  if (profile.roleSet !== 'admin') return { checks, ...(accentText && { derivedTokens: { accentText } }) };
  const admin = adminRolesFor(palette);
  return { checks: [...checks, ...admin.checks], derivedTokens: { ...admin.derivedTokens, ...(accentText && { accentText }) } };
}

// 檢查匯入或編輯後的色票時，以當前角色色碼重算，不沿用先前產物的結果。
export function inspectProjectPalette(palette: Palette, profile: IntegrationProfile): ProjectPalette {
  const { id, mode, tokenHash } = palette;
  const settings = profile.modes[mode];
  return settings ? { id, mode, tokenHash, status: 'checked', ...projectChecks(palette, settings) }
    : { id, mode, tokenHash, status: 'not-applicable', checks: [] };
}

// 次數相同時依固定碼位排序，診斷不受主機語系影響。
export function checkedProjectDiagnostics(failures: ReadonlyMap<string, number>, rejectedConstraint: number): ProjectDiagnostics {
  return { status: 'checked', rejectedConstraint, failures: [...failures]
    .sort(([left, l], [right, r]) => r - l || (left === right ? 0 : left < right ? -1 : 1))
    .map(([id, count]) => ({ id, count })) };
}

// 報告身分以正規化設定及當前 palette 識別建立，保持 base JSON 不變。
export function projectReport(profile: IntegrationProfile, palettes: Palette[], diagnostics: IntegrationReport['diagnostics'] = {}): IntegrationReport {
  return { schemaVersion: 1, profileHash: canonicalHash(profile), palettes: palettes.map((palette) => inspectProjectPalette(palette, profile)), diagnostics };
}
