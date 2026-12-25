import { z } from 'zod';
import { ContractError, colorSourceShape, hasOneColorSource, modeSchema, tokenRoles } from './index.ts';
import type { Mode, TokenRole } from './index.ts';

// 框架映射 v1：宣告目標框架、名稱、各模式的來源與預設側。與 CSS 映射 v1 分開版本化，兩者的檔案不能互換；
// 只描述色彩變數，不含字型、圓角或框架安裝。
export const frameworks = ['tailwind-v4', 'shadcn'] as const;
export type Framework = typeof frameworks[number];

// shadcn/ui 內建元件直接引用的變數；少任何一個都會留下舊色，因此缺漏時不輸出。
const shadcnRequired = [
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground', 'primary', 'primary-foreground',
  'secondary', 'secondary-foreground', 'muted', 'muted-foreground', 'accent', 'accent-foreground', 'destructive', 'border', 'input', 'ring',
] as const;
// 只有部分模板或元件使用；未對應時由匯出審閱列為缺漏，不阻擋。
export const shadcnOptional = [
  'destructive-foreground', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5',
  'sidebar', 'sidebar-foreground', 'sidebar-primary', 'sidebar-primary-foreground', 'sidebar-accent', 'sidebar-accent-foreground', 'sidebar-border', 'sidebar-ring',
] as const;
const shadcnNames: readonly string[] = [...shadcnRequired, ...shadcnOptional];

// 名稱會成為 bg-*、text-*、border-* 等工具類的字尾；與內建的非色彩字尾相同時，同一個類別會同時改變字級、邊框或版面。
const reservedNames = new RegExp(`^(?:${[
  'auto|current|inherit|initial|transparent|none|hidden|top|bottom|left|right|center|start|end|justify|(?:top|bottom)-(?:left|right)',
  'contain|cover|fixed|local|scroll|repeat|no-repeat|collapse|separate|solid|dashed|dotted|double|wavy|inner|inset|radial|conic',
  'balance|base|clip|ellipsis|nowrap|pretty|wrap|xs|sm|md|lg|xl|from-font|(?:x|y|t|r|b|l|s|e|be|bs)(?:-.*)?',
  '(?:blend|clip|gradient|origin|repeat|linear|conic|radial|spacing|offset|shadow)-.*',
].join('|')})$`);

// 供契約與測試共用；測試以實際的 Tailwind 類別清單核對沒有遺漏。
export function isReservedTailwindName(name: string): boolean {
  return reservedNames.test(name);
}

// 語意變數寫在 :root 或 data-theme；前綴若等於 Tailwind 的主題命名空間，會改寫字級、間距等內建變數或形成循環引用。
const themeNamespaces = [
  'animate', 'aspect', 'blur', 'breakpoint', 'color', 'container', 'default', 'drop', 'ease', 'font', 'inset', 'leading', 'perspective',
  'radius', 'shadow', 'spacing', 'text', 'tracking', 'tw',
];
const kebab = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const variableSchema = z.strictObject({
  name: z.string().regex(kebab, { message: 'Use a lowercase name without the leading --, such as primary-foreground.' }),
  ...colorSourceShape,
}).refine(hasOneColorSource, { message: 'Provide exactly one source: role or hex.' });
const sideSchema = z.strictObject({
  variables: z.array(variableSchema).min(1).refine(
    (variables) => new Set(variables.map(({ name }) => name)).size === variables.length,
    { message: 'Target names must be unique within a mode.' },
  ),
});
export const frameworkMappingSchema = z.strictObject({
  schemaVersion: z.literal(1),
  framework: z.enum(frameworks),
  // 網站沒有指定主題時顯示的一側；必須明說，不由提供了哪些模式推測。
  defaultMode: modeSchema,
  prefix: z.string().regex(kebab).refine((prefix) => !themeNamespaces.includes(prefix.split('-')[0]),
    { message: 'This prefix overlaps the Tailwind theme variables.' }).optional(),
  modes: z.partialRecord(modeSchema, sideSchema).refine(
    (modes) => Object.keys(modes).length > 0, { message: 'Provide a mapping for at least one mode.' },
  ),
}).superRefine(({ framework, defaultMode, prefix, modes }, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (framework === 'shadcn' && defaultMode !== 'light') issue(['defaultMode'], 'shadcn/ui uses :root for light and .dark for dark, so defaultMode must be light.');
  if (framework === 'shadcn' && prefix) issue(['prefix'], 'shadcn/ui variable names are fixed; remove prefix.');
  const sides = Object.entries(modes).map(([mode, { variables }]) => ({ mode, names: variables.map(({ name }) => name) }));
  // 兩側名稱必須相同：少的那一側會沿用另一側的值，等於拿別的模式補色。
  const expected = [...new Set([...(framework === 'shadcn' ? shadcnRequired : []), ...sides.flatMap(({ names }) => names)])];
  for (const { mode, names } of sides) {
    const missing = expected.filter((name) => !names.includes(name));
    if (missing.length) issue(['modes', mode], `${mode} is missing ${missing.join(', ')}.`);
    for (const [index, name] of names.entries()) {
      if (framework === 'shadcn' && !shadcnNames.includes(name)) issue(['modes', mode, 'variables', index, 'name'], `${name} is not a shadcn/ui color variable.`);
      if (framework === 'tailwind-v4' && isReservedTailwindName(name)) issue(['modes', mode, 'variables', index, 'name'], `${name} conflicts with a built-in Tailwind utility.`);
    }
  }
}).transform((mapping) => mapping.framework === 'tailwind-v4' ? { ...mapping, prefix: mapping.prefix ?? 'pd' } : mapping);
export type FrameworkMapping = z.infer<typeof frameworkMappingSchema>;

// 外部映射檔的唯一入口；錯誤以路徑與模式指明，呼叫端不必再檢查名稱或兩側是否一致。
export function parseFrameworkMapping(input: unknown): FrameworkMapping {
  const parsed = frameworkMappingSchema.safeParse(input);
  if (!parsed.success) throw new ContractError('INVALID_INPUT', z.prettifyError(parsed.error));
  return parsed.data;
}

// 依預覽中的實際用途對應：accent 在 shadcn/ui 是滑過底色而非品牌色。chart-5 沒有對應角色，留給使用者決定。
const shadcnRoles: Record<Exclude<typeof shadcnRequired[number] | typeof shadcnOptional[number], 'chart-5'>, TokenRole> = {
  background: 'background', foreground: 'text', card: 'surface', 'card-foreground': 'text', popover: 'surfaceRaised', 'popover-foreground': 'text',
  primary: 'accent', 'primary-foreground': 'onAccent', secondary: 'accentSecondary', 'secondary-foreground': 'onAccentSecondary',
  muted: 'surfaceRaised', 'muted-foreground': 'textMuted', accent: 'surfaceHover', 'accent-foreground': 'text', destructive: 'danger',
  border: 'borderSubtle', input: 'borderInteractive', ring: 'focusRing', 'destructive-foreground': 'onDanger',
  'chart-1': 'chart1', 'chart-2': 'chart2', 'chart-3': 'chart3', 'chart-4': 'chart4',
  sidebar: 'surface', 'sidebar-foreground': 'text', 'sidebar-primary': 'accent', 'sidebar-primary-foreground': 'onAccent',
  'sidebar-accent': 'surfaceHover', 'sidebar-accent-foreground': 'text', 'sidebar-border': 'borderSubtle', 'sidebar-ring': 'focusRing',
};

// 只是供使用者審閱的起點，不代表目標專案真的這樣使用；兩側採相同對應，預設側有淺色時取淺色。
export function frameworkMappingDraft(framework: Framework, modes: readonly Mode[]): FrameworkMapping {
  const variables = framework === 'shadcn' ? Object.entries(shadcnRoles).map(([name, role]) => ({ name, role }))
    : tokenRoles.map((role) => ({ name: role.replace(/([A-Z]|\d+$)/g, (part) => `-${part.toLowerCase()}`), role }));
  return {
    schemaVersion: 1, framework, defaultMode: framework === 'shadcn' || modes.includes('light') ? 'light' : 'dark',
    ...(framework === 'tailwind-v4' && { prefix: 'pd' }),
    modes: Object.fromEntries(modes.map((mode) => [mode, { variables }])),
  };
}
