import { converter } from 'culori';
import { chartRoles, inkRoles } from '@palettediverge/palette-schema';
import type { AdminRole, DerivedRole, IntegrationProfile, IntegrationReport, ModeIntegration, Palette, ProjectCheck, ProjectDiagnostics, ProjectPalette, ProjectSurface, TokenRole } from '@palettediverge/palette-schema';
import { contrastSources, opaque, paint, previewPairs, projectContrast, projectSurfaceColor, validateTokens, visibleLayers } from './contrast.ts';
import { canonicalHash } from './reproducibility.ts';
import { adminRolesFor, fitHue } from './admin-roles.ts';
import { mapToGamut } from './generation.ts';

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
  // split 時主色若在每個宣告底色都達 4.5，本身就能作文字：accentText 直接沿用主色，
  // 不經 fitHue 重新推導（否則會漂移一個色階）；只要有一個底色不合格就照舊推導。
  const accentPasses = profile.accentUsage === 'split'
    && profile.textUsage!.accent!.every((name) => projectContrast(palette.tokens.accent.hex, projectSurfaceColor(palette, name)) >= 4.5);
  for (const [role, surfaces] of Object.entries(profile.textUsage ?? {})) {
    const foreground = role as keyof Palette['tokens'];
    for (const surface of surfaces) {
      const ratio = projectContrast(palette.tokens[foreground].hex, projectSurfaceColor(palette, surface));
      // split 的主色若未全數合格只作填色：仍記錄比值供審閱，但不因此淘汰候選。
      const fillOnly = role === 'accent' && profile.accentUsage === 'split' && !accentPasses;
      checks.push({ id: `textUsage.${role}.${surface}`, foreground, background: surface, state: 'default',
        usage: fillOnly ? 'fill' : 'text', ratio, required: 4.5, pass: fillOnly || ratio >= 4.5,
        ...(fillOnly && { reason: 'Fill only; use accentText for text.' }) });
    }
  }
  let accentText: string | undefined;
  if (profile.accentUsage === 'split') {
    const surfaces = profile.textUsage!.accent!.map((name) => [name, projectSurfaceColor(palette, name)] as const);
    accentText = accentPasses ? palette.tokens.accent.hex : fitHue(toOklch(palette.tokens.accent.hex)!,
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
  const derived: Partial<Record<DerivedRole, string>> = { ...(accentText && { accentText }) };
  if (profile.onText) {
    let ink = profile.onText;
    if (ink === 'tinted') {
      const background = toOklch(projectSurfaceColor(palette, 'background'))!;
      ink = mapToGamut({ mode: 'oklch', l: 0.18, c: Math.min(background.c, 0.03), h: background.h }).hex;
    }
    for (const inkRole of inkRoles) {
      const onRole = inkRole.replace('inkOn', 'on') as TokenRole;
      // 借用固定預覽的色對與合成規則：只暫換該 on* 色碼，色票本身不動。
      const pairsFor = (hex: string) => validateTokens({ ...palette.tokens, [onRole]: { ...palette.tokens[onRole], hex } }, palette.mode)
        .filter(({ foreground }) => foreground === onRole);
      let hex = ink;
      let pairs = pairsFor(hex);
      // 同一角色的所有狀態共用一個文字色，任一狀態不足就整組退回。
      if (!pairs.every(({ pass }) => pass)) {
        hex = palette.tokens[onRole].hex;
        pairs = pairsFor(hex);
        checks.push({ id: `onText.${inkRole}`, foreground: inkRole, pass: true, reason: `Fell back to ${onRole}.` });
      }
      derived[inkRole] = hex;
      for (const { background, state, ratio, required, pass } of pairs) {
        checks.push({ id: `onText.${inkRole}.${background}`, foreground: inkRole, background, state,
          usage: 'text', ratio, required: required as 4.5, pass });
      }
    }
  }
  if (profile.roleSet === 'admin') {
    const admin = adminRolesFor(palette);
    checks.push(...admin.checks);
    return { checks, derivedTokens: { ...admin.derivedTokens, ...derived } };
  }
  return { checks, ...(Object.keys(derived).length > 0 && { derivedTokens: derived }) };
}

// 取出一列檢查的實際色碼，供診斷引用。固定色 ID 由使用者命名，可能與角色同名或以 .textOn 結尾，
// 因此只看列的結構：固定色對表面必帶 hex；固定色列有比值卻不帶 hex，就是印在固定色上的文字，底色為該固定色。
export function projectCheckColors({ id, foreground, background, ratio, hex }: ProjectCheck, tokens: Palette['tokens'], profile: ModeIntegration) {
  const fixed = id.startsWith('fixedColors.') && ratio !== undefined && !hex ? profile.fixedColors!.find((entry) => entry.id === background) : undefined;
  return {
    onFixed: Boolean(fixed),
    foregroundHex: hex ?? tokens[foreground as TokenRole]?.hex ?? (fixed && foreground),
    backgroundHex: fixed?.hex ?? tokens[background as TokenRole]?.hex,
  };
}

// 後台衍生角色的推導來源，對應 adminRolesFor 的計算；修改推導時須一併更新，否則局部精修會誤判檢查與選取範圍的關係。
function adminSources(role: string): readonly TokenRole[] | undefined {
  if (role === 'navBackground') return ['background'];
  if (role === 'navTextMuted') return ['textMuted', 'text', 'background'];
  if (role.startsWith('nav')) return ['text', 'background'];
  if (role === 'surfaceSunken') return ['background', 'surface', 'text', 'textMuted'];
  if (role === 'accentSubtle') return ['accent', 'surface', 'text', 'link'];
  const status = /^(success|warning|danger|info)(Subtle|Text|Border)$/.exec(role)?.[1] as TokenRole | undefined;
  return status && [status, 'surface', 'text'];
}

// 一列專案檢查的結果取決於哪些角色，衍生角色會展開為推導來源；用來判斷失敗是否與選取範圍有關。
// 固定色與其 ID 不是角色；沒有比值的色相、彩度規則只有在前景半透明時才受底色影響。
export function projectCheckSources(check: ProjectCheck, tokens: Palette['tokens'], profile: ModeIntegration): ReadonlySet<TokenRole> {
  const { foreground, background, hex, ratio } = check;
  const isRole = (name: string): name is TokenRole => Object.hasOwn(tokens, name);
  const expand = (name: string): readonly TokenRole[] => {
    if (name === 'accentText') return ['accent', ...profile.textUsage!.accent!.flatMap(expand)];
    if (name.startsWith('inkOn')) {
      // 所有狀態共用一個文字色，任一填色不足都會整組退回，因此每一列都取決於全部填色。
      const role = name.replace('inkOn', 'on') as TokenRole;
      return [...previewPairs.filter((pair) => pair.foreground === role).flatMap((pair) => contrastSources(tokens, pair)),
        ...(profile.onText === 'tinted' ? ['background' as const] : [])];
    }
    const derived = adminSources(name);
    if (derived) return derived.flatMap(expand);
    if (name === 'surfaceRaised' || name === 'surfaceHover') return visibleLayers(tokens, [name, 'surface', 'background']);
    if (name === 'surface') return visibleLayers(tokens, [name, 'background']);
    return isRole(name) ? [name] : [];
  };
  const { onFixed } = projectCheckColors(check, tokens, profile);
  const ignoresBackground = onFixed || (ratio === undefined && isRole(foreground) && foreground !== background && opaque(tokens[foreground].hex));
  return new Set([...(hex ? [] : expand(foreground)), ...(background && !ignoresBackground ? expand(background) : [])]);
}

type ChartRole = typeof chartRoles[number];
export type ChartHueAdjustment = { ruleId: string; role: ChartRole; hueBefore: number; hueAfter: number };

// 只在生成階段使用：圖表色落在含圖表角色的避開區時，保留 L、C，把色相移到較近邊界外 5°，
// 不因單一圖表色整組淘汰。鎖定色不動，留給 projectChecks 照舊淘汰；也不處理其他角色與 fixedColors.awayFrom。
// 規則依序套用，移入後續規則的避開區會再被移動；最終是否仍在避開區、對比是否合格由呼叫端重檢。
// 有調整時要求 4 個有彩度的圖表色兩兩相差 ≥ 30°，否則回傳 undefined 讓呼叫端以原色票淘汰。
export function adjustChartHues(tokens: Palette['tokens'], profile: ModeIntegration, locks?: Partial<Record<TokenRole, string>>):
  { tokens: Palette['tokens']; adjusted: ChartHueAdjustment[] } | undefined {
  let next = tokens;
  const adjusted: ChartHueAdjustment[] = [];
  for (const { id, roles, from, to } of profile.avoidHues ?? []) {
    for (const role of chartRoles) {
      if (!roles.includes(role) || locks?.[role]) continue;
      const { l, c, h = 0 } = toOklch(next[role].hex)!;
      const inRange = from < to ? h >= from && h <= to : h >= from || h <= to;
      if (c < neutralChroma || !inRange) continue;
      const hue = (h - from + 360) % 360 <= (to - h + 360) % 360 ? from - 5 : to + 5;
      next = { ...next, [role]: mapToGamut({ mode: 'oklch', l, c, h: (hue + 360) % 360 }) };
      adjusted.push({ ruleId: id, role, hueBefore: h, hueAfter: toOklch(next[role].hex)!.h ?? 0 });
    }
  }
  if (adjusted.length === 0) return { tokens, adjusted };
  const hues = chartRoles.map((role) => toOklch(next[role].hex)!).filter(({ c }) => c >= neutralChroma).map(({ h }) => h ?? 0);
  const separated = hues.every((left, index) => hues.slice(index + 1).every((right) => {
    const delta = Math.abs(left - right);
    return Math.min(delta, 360 - delta) >= 30;
  }));
  return separated ? { tokens: next, adjusted } : undefined;
}

// 只認同一候選、模式與色值的專案結果；編輯過的色票不得沿用舊檢查。
export function findProjectOutcome(palette: Pick<Palette, 'id' | 'mode' | 'tokenHash'>, project?: readonly ProjectPalette[]): ProjectPalette | undefined {
  return project?.find(({ id, mode, tokenHash }) => id === palette.id && mode === palette.mode && tokenHash === palette.tokenHash);
}

// 衍生角色可能只有 accentText 或 inkOn*；後台角色由報告契約保證整組出現，故以 navBackground 代表。
// 型別守衛讓呼叫端不必再斷言後台角色存在。
export function hasProfileAdminRoles(project?: ProjectPalette):
  project is ProjectPalette & { derivedTokens: Record<AdminRole, string> & Partial<Record<DerivedRole, string>> } {
  return Boolean(project?.derivedTokens?.navBackground);
}

// 檢查匯入或編輯後的色票時，以當前角色色碼重算，不沿用先前產物的結果。
// adjusted 只由生成流程傳入，記錄已移動的圖表色；不從色值反推，因為落在邊界附近的色相不一定是調整來的。
export function inspectProjectPalette(palette: Palette, profile: IntegrationProfile, adjusted: readonly ChartHueAdjustment[] = []): ProjectPalette {
  const { id, mode, tokenHash } = palette;
  const settings = profile.modes[mode];
  if (!settings) return { id, mode, tokenHash, status: 'not-applicable', checks: [] };
  const { checks, ...derived } = projectChecks(palette, settings);
  for (const { ruleId, role } of adjusted) {
    const { from, to } = settings.avoidHues!.find((rule) => rule.id === ruleId)!;
    checks.push({ id: `avoidHues.${ruleId}.adjusted`, foreground: role, pass: true, reason: `Hue moved out of ${from}–${to}.` });
  }
  return { id, mode, tokenHash, status: 'checked', checks, ...derived };
}

// 次數相同時依固定碼位排序，診斷不受主機語系影響。
export function checkedProjectDiagnostics(failures: ReadonlyMap<string, number>, rejectedConstraint: number): ProjectDiagnostics {
  return { status: 'checked', rejectedConstraint, failures: [...failures]
    .sort(([left, l], [right, r]) => r - l || (left === right ? 0 : left < right ? -1 : 1))
    .map(([id, count]) => ({ id, count })) };
}

// 報告身分以正規化設定及當前 palette 識別建立，保持 base JSON 不變。
// adjustments 以 palette id（含模式）對應生成時的圖表色調整，讓報告可追溯；validate 不傳入，只做檢查。
export function projectReport(profile: IntegrationProfile, palettes: Palette[], diagnostics: IntegrationReport['diagnostics'] = {},
  adjustments: ReadonlyMap<string, readonly ChartHueAdjustment[]> = new Map()): IntegrationReport {
  return { schemaVersion: 1, profileHash: canonicalHash(profile),
    palettes: palettes.map((palette) => inspectProjectPalette(palette, profile, adjustments.get(palette.id))), diagnostics };
}
