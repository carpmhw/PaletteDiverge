import { contrastRatio, formatRatio, opaque } from '@palettediverge/color-engine';
import { ContractError } from '@palettediverge/palette-schema';
import type { DerivedRole, IntegrationProfile, Mode, Palette, ThemePair, TokenRole } from '@palettediverge/palette-schema';
import { shadcnOptional } from '@palettediverge/palette-schema/framework-mapping';
import type { FrameworkMapping } from '@palettediverge/palette-schema/framework-mapping';
import type { ProjectCssScope } from '@palettediverge/palette-schema/project-css';
import { resolveVariables } from './roles.ts';
import type { RolePair } from './roles.ts';

export type PairCheck = { foreground: string; background: string; required: number; ratio: number; pass: boolean };
export type FrameworkReview = {
  mode: Mode;
  scopes: ProjectCssScope[];
  // name 是映射中的目標名稱，variable 是寫進 CSS 的自訂變數。
  variables: { name: string; variable: string; role?: TokenRole | DerivedRole; hex: string }[];
  adminSource?: 'profile' | 'derived';
  unmapped: string[];
  // shadcn/ui 的選用變數沒有對應時，網站會保留原值。
  absentTargets: string[];
  pairs: RolePair[];
  checks: PairCheck[];
  unverified: { foreground: string; background: string; required: number }[];
  // 沒有任何相鄰色對的變數（例如邊框或固定色）；只列出來源，對比未檢查。
  unpaired: string[];
};
export type FrameworkExport = ReturnType<typeof exportFrameworkCss>;

// 各模式寫入的作用域。預設側另外寫入 :root，網站沒有主題屬性時才有值；shadcn/ui 的淺色固定為 :root。
export function frameworkScopes({ framework, defaultMode }: Pick<FrameworkMapping, 'framework' | 'defaultMode'>, mode: Mode): ProjectCssScope[] {
  if (framework === 'shadcn') return [mode === 'dark' ? '.dark' : ':root'];
  return [...(mode === defaultMode ? [':root' as const] : []), `[data-theme="${mode}"]`];
}

// 依名稱慣例與角色列出相鄰色對。shadcn/ui 的名稱已表明相鄰關係，且多個名稱共用同一角色，改用角色交叉會列出不相鄰的組合。
export function frameworkPairs(framework: FrameworkMapping['framework'], variables: readonly { name: string; role?: string }[], rolePairs: readonly RolePair[]): RolePair[] {
  const names = new Set(variables.map(({ name }) => name));
  const pairs = new Map<string, RolePair>();
  const add = (foreground: string, background: string, required: number) => {
    if (!names.has(foreground) || !names.has(background) || foreground === background) return;
    const key = `${foreground}/${background}`;
    pairs.set(key, { foreground, background, required: Math.max(required, pairs.get(key)?.required ?? 0) });
  };
  add('foreground', 'background', 4.5);
  for (const name of names) if (name.endsWith('-foreground')) add(name, name.slice(0, -'-foreground'.length), 4.5);
  // 次要文字也直接放在頁面、卡片與選單上；焦點環則必須在這些表面看得見。
  for (const surface of ['background', 'card', 'popover']) {
    add('muted-foreground', surface, 4.5);
    add('ring', surface, 3);
  }
  add('sidebar-ring', 'sidebar', 3);
  if (framework === 'tailwind-v4') {
    const byRole = Map.groupBy(variables, ({ role }) => role);
    for (const { foreground, background, required } of rolePairs) {
      for (const front of byRole.get(foreground) ?? []) for (const back of byRole.get(background) ?? []) add(front.name, back.name, required);
    }
  }
  return [...pairs.values()];
}

// 以實際色碼重算。底色半透明時，看得到的顏色取決於它疊在哪裡，框架變數沒有這項資訊，因此列為未驗證而不假設。
export function checkPairs(pairs: readonly RolePair[], colors: ReadonlyMap<string, string>) {
  const checks: PairCheck[] = [];
  const unverified: RolePair[] = [];
  for (const pair of pairs) {
    const [front, back] = [colors.get(pair.foreground), colors.get(pair.background)];
    if (!front || !back || !opaque(back)) {
      unverified.push(pair);
      continue;
    }
    const ratio = contrastRatio(front, back);
    checks.push({ ...pair, ratio, pass: ratio >= pair.required });
  }
  return { checks, unverified };
}

const titles = { 'tailwind-v4': 'Tailwind CSS v4', shadcn: 'shadcn/ui' } as const;

// 依確認過的映射輸出框架色彩變數。全部模式都通過才回傳 CSS；單一色票只輸出自己的一側，不從另一側補值。
export function exportFrameworkCss(theme: Palette | ThemePair, mapping: FrameworkMapping, profile?: IntegrationProfile) {
  const { framework, defaultMode } = mapping;
  // 選擇器優先權相同，後寫的生效；預設側先寫，明確指定的另一側才不會被 :root 蓋過。
  const palettes = 'pairId' in theme ? [theme[defaultMode], theme[defaultMode === 'dark' ? 'light' : 'dark']] : [theme];
  const reviews = palettes.map((palette): FrameworkReview => {
    const mode = palette.mode;
    const settings = mapping.modes[mode];
    if (!settings) throw new ContractError('INVALID_INPUT', `Framework mapping does not cover ${mode}.`);
    const failed = palette.contrast.filter(({ pass }) => !pass);
    if (failed.length) {
      throw new ContractError('VALIDATION_FAILED', `Required color pairs failed for ${mode}: ${failed.map(({ foreground, background }) => `${foreground} / ${background}`).join(', ')}. CSS was not exported.`);
    }
    const { variables, adminSource, unmapped, pairs: rolePairs } = resolveVariables(palette, settings.variables, profile, true);
    const pairs = frameworkPairs(framework, variables, rolePairs);
    const result = checkPairs(pairs, new Map(variables.map(({ name, hex }) => [name, hex])));
    const low = result.checks.filter(({ pass }) => !pass);
    if (low.length) {
      throw new ContractError('VALIDATION_FAILED', `Framework color pairs failed for ${mode}: ${low.map(({ foreground, background, ratio, required }) =>
        `${foreground} / ${background} ${formatRatio(ratio)} < ${required}`).join(', ')}. CSS was not exported.`);
    }
    return {
      mode, scopes: frameworkScopes(mapping, mode),
      variables: variables.map(({ name, role, hex }) => ({ name, variable: framework === 'shadcn' ? `--${name}` : `--${mapping.prefix}-${name}`, ...(role && { role }), hex })),
      ...(adminSource && { adminSource }), unmapped, pairs, ...result,
      unpaired: variables.filter(({ name }) => !pairs.some(({ foreground, background }) => foreground === name || background === name)).map(({ name }) => name),
      absentTargets: framework === 'shadcn' ? shadcnOptional.filter((name) => !variables.some((variable) => variable.name === name)) : [],
    };
  });
  // inline 讓工具類直接引用語意變數；少了它，別名會在 :root 就定值，巢狀的 data-theme 無法切換。
  const aliases = framework === 'tailwind-v4' ? reviews[0].variables.map(({ name, variable }) => ({ name: `--color-${name}`, value: `var(${variable})` })) : [];
  const block = (selector: string, lines: readonly string[]) => `${selector} {\n${lines.map((line) => `  ${line}`).join('\n')}\n}\n`;
  const css = [
    `/* PaletteDiverge · ${titles[framework]} · framework mapping v1${framework === 'shadcn' ? '\n   Full HEX values: not compatible with older templates that wrap variables in hsl(). */' : ' */'}\n${
      reviews.map(({ scopes, variables }) => block(scopes.join(',\n'), variables.map(({ variable, hex }) => `${variable}: ${hex};`))).join('\n')}`,
    ...(aliases.length ? [block('@theme inline', aliases.map(({ name, value }) => `${name}: ${value};`))] : []),
  ].join('\n');
  // 未輸出的模式只列出，不代為補值；Tailwind 別名對全部模式生效，該模式若沒有同名變數就沒有顏色。
  const uncoveredModes = (['dark', 'light'] as const).filter((mode) => !reviews.some((review) => review.mode === mode));
  return { framework, defaultMode, css, reviews, aliases, uncoveredModes };
}
