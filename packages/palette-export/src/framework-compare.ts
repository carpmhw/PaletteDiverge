import { hashSource } from '@palettediverge/color-engine';
import type { Mode } from '@palettediverge/palette-schema';
import { scanProjectCss } from '@palettediverge/palette-schema/project-css';
import type { ProjectCssScope, ProjectCssSkipReason, ScopedDeclaration } from '@palettediverge/palette-schema/project-css';
import { checkPairs } from './framework.ts';
import type { FrameworkExport, PairCheck } from './framework.ts';

// channels：變數存放色彩通道，或仍以 hsl(var(--x)) 之類的寫法引用，與完整 HEX 不相容；
// overridden：:root 以相同或更高的優先權蓋過這一側；other-scope：同名變數另外寫在本格式不使用的作用域，且值不同。
export type UnresolvedReason = ProjectCssSkipReason | 'channels' | 'overridden' | 'other-scope';
type Place = { line: number; column: number };
type Row = { name: string; scope: ProjectCssScope; expected: string };
export type ComparedSide = {
  same: (Row & Place)[];
  changed: (Row & Place & { actual: string })[];
  missing: Row[];
  unresolved: (Row & Place & { reason: UnresolvedReason })[];
  // 檔案原有、不在提案中的變數；只列出，不建議刪除。
  extra: (Place & { name: string; scope: ProjectCssScope; value: string; hex?: string })[];
  checks: PairCheck[];
  unverified: { foreground: string; background: string; required: number }[];
};
export type FrameworkComparison = ReturnType<typeof compareFrameworkCss>;

const channelValue = /^-?[\d.]+(?:deg|%)?[\s,]+-?[\d.]+%?[\s,]+-?[\d.]+(?:deg|%)?(?:\s*\/.*)?$/;
const normalize = (hex: string) => hex.length === 9 && hex.endsWith('ff') ? hex.slice(0, 7) : hex;
// 壓縮工具會把 #ffffff 寫成 #fff；兩者同色，不列為無法解析。
const short = /^#[\da-f]{3,4}$/i;
const expand = (hex: string) => normalize(`#${[...hex.slice(1).toLowerCase()].map((digit) => digit.repeat(2)).join('')}`);
// 摘錄移除控制字元並截短；檔案內容不受信任，也不該整段進入報告。
const excerpt = (value: string) => value.slice(0, 200).replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 80);
const after = (left: Place, right: Place) => left.line - right.line || left.column - right.column;

// 逐模式、逐作用域比對提案與本機 CSS。同一結果用於匯出前的基準差異（missing 即將新增、extra 僅基準存在）
// 與套用後的核對。只讀取單一檔案的靜態宣告；凡是無法確定瀏覽器會採用哪個值的項目都列為未解析，不併入相同或缺少。
export function compareFrameworkCss(expected: FrameworkExport, input: Uint8Array) {
  const { framework, defaultMode, reviews, aliases, uncoveredModes } = expected;
  const { declarations: scanned, skipped, theme, indirect, channels } = scanProjectCss(input);
  const declarations = scanned.map((entry): ScopedDeclaration => {
    const { line, column, scope, name, value, important, shared } = entry;
    return 'reason' in entry && entry.reason === 'format' && short.test(value) ? { line, column, scope, name, value, important, shared, hex: expand(value) } : entry;
  });
  const byKey = Map.groupBy(declarations, ({ scope, name }) => `${scope} ${name}`);
  const byName = Map.groupBy(declarations, ({ name }) => name);
  const find = (scope: string, name: string) => byKey.get(`${scope} ${name}`) ?? [];
  // 不支援的區塊（@layer、@media、其他選擇器）沒有可靠的模式，只知道名稱在那裡出現過；
  // 與其他選擇器共用的規則、@property 與 @apply 同樣會讓部分元素得到別的值。
  const outside = Map.groupBy([
    ...skipped.flatMap(({ line, column, name, scope, reason, excerpt: source }) => name && !scope && (reason === 'at-rule' || reason === 'selector' || reason === 'syntax')
      ? [{ line, column, name, reason, value: source.slice(source.indexOf(':') + 1).trim() }] : []),
    ...declarations.filter(({ shared }) => shared).map(({ line, column, name }) => ({ line, column, name, reason: 'selector' as const, value: '' })),
    ...indirect.map((place) => ({ ...place, reason: 'at-rule' as const, value: '' })),
  ], ({ name }) => name);
  const modeOf = (scope: ProjectCssScope): Mode => scope.includes('dark') ? 'dark' : scope.includes('light') ? 'light' : defaultMode;
  const elsewhere: (Place & { name: string; reason: UnresolvedReason; scope?: ProjectCssScope })[] = [];
  const reported = new Set<string>();

  const sides: Partial<Record<Mode, ComparedSide>> = {};
  for (const { mode, scopes, variables, pairs } of reviews) {
    const side: ComparedSide = { same: [], changed: [], missing: [], unresolved: [], extra: [], checks: [], unverified: [] };
    // 同一側的作用域之外，加上 :root 的寫法優先權更高，會取代本格式的值，必須一併核對。
    const stronger = new Map<ProjectCssScope, ProjectCssScope>(scopes.filter((scope) => scope !== ':root').map((scope) => [scope, `:root${scope as Exclude<typeof scope, `:root${string}`>}`]));
    const own = new Set<ProjectCssScope>([...scopes, ...stronger.values()]);
    const observed = new Map<string, Set<string | undefined>>();
    // 單一名稱在這個作用域的有效值。:root 與 .dark、[data-theme] 優先權相同，後寫或帶 !important 就會蓋掉這一側，值再正確也不會顯示。
    const settle = (scope: ProjectCssScope, name: string): Place & ({ hex: string } | { reason: UnresolvedReason }) | undefined => {
      const strong = stronger.has(scope) ? find(stronger.get(scope)!, name) : [];
      const found = [...find(scope, name), ...strong];
      const last = found.at(-1);
      if (!last) return undefined;
      const { line, column } = last;
      const failed = found.find((entry): entry is ScopedDeclaration & { reason: ProjectCssSkipReason } => 'reason' in entry);
      if (failed) return { line: failed.line, column: failed.column, reason: channelValue.test(failed.value) ? 'channels' : failed.reason };
      const hex = 'hex' in last ? last.hex : '';
      if (found.some((entry) => 'hex' in entry && entry.hex !== hex)) return { line, column, reason: 'ambiguous' };
      // 先找出這一側實際生效的宣告（!important 優先，其次是 :root 開頭的寫法），再與 :root 比較。
      const weighted = found.some((entry) => entry.important) ? found.filter((entry) => entry.important) : found;
      const winner = weighted.at(-1)!;
      const covering = scope === ':root' ? undefined : find(':root', name).find((entry) => !('hex' in entry && entry.hex === hex)
        && (entry.important === winner.important ? !strong.includes(winner) && after(entry, winner) > 0 : entry.important));
      return covering ? { line: covering.line, column: covering.column, reason: 'overridden' } : { line, column, hex };
    };
    // var() 的結果還取決於引用的變數，沿途任何一個可能被改寫就無法確定。以走訪清單處理，長引用鏈不會溢位。
    const uncertain = (scope: ProjectCssScope, name: string): (Place & { reason: UnresolvedReason }) | undefined => {
      const visited = new Set([name]);
      for (const current of visited) {
        const entries = [scope, stronger.get(scope)].flatMap((own) => own ? find(own, current) : []);
        for (const { target } of entries) if (target) visited.add(target);
        if (current === name) continue;
        const value = settle(scope, current);
        if (value && 'reason' in value) return value;
        const [other] = outside.get(current) ?? [];
        if (other) return other;
        const foreign = byName.get(current)!.find((entry) => modeOf(entry.scope) === mode && !own.has(entry.scope) && !(value && 'hex' in entry && entry.hex === value.hex));
        if (foreign) return { line: foreign.line, column: foreign.column, reason: 'other-scope' };
      }
      return undefined;
    };
    for (const scope of scopes) for (const { variable: name, name: target, hex } of variables) {
      const row = { name, scope, expected: normalize(hex) };
      const known = observed.get(target) ?? new Set();
      observed.set(target, known);
      const value = settle(scope, name);
      const [other] = outside.get(name) ?? [];
      const problem = value ? 'reason' in value ? value : uncertain(scope, name)
        : other && { line: other.line, column: other.column, reason: channelValue.test(other.value) ? 'channels' as const : other.reason };
      if (problem) {
        if (!value) reported.add(name);
        side.unresolved.push({ ...row, line: problem.line, column: problem.column, reason: problem.reason });
        known.add(undefined);
      } else if (!value || 'reason' in value) {
        side.missing.push(row);
        known.add(undefined);
      } else {
        known.add(value.hex);
        const place = { line: value.line, column: value.column };
        if (value.hex === row.expected) side.same.push({ ...row, ...place });
        else side.changed.push({ ...row, ...place, actual: value.hex });
      }
    }
    const wanted = new Map(variables.map(({ variable, hex }) => [variable, normalize(hex)]));
    for (const { line, column, scope, name, value, ...result } of declarations) {
      if (modeOf(scope) !== mode) continue;
      const hex = 'hex' in result ? result.hex : undefined;
      if (!wanted.has(name)) side.extra.push({ line, column, scope, name, value: excerpt(value), ...(hex && { hex }) });
      else if (!own.has(scope) && hex !== wanted.get(name)) elsewhere.push({ line, column, scope, name, reason: 'other-scope' });
    }
    // 只有每個作用域都讀到同一個值時才重算，否則不知道畫面上是哪一個顏色。
    const colors = new Map([...observed].flatMap(([target, values]) => {
      const [only] = values;
      return values.size === 1 && only ? [[target, only] as const] : [];
    }));
    Object.assign(side, checkPairs(pairs, colors));
    sides[mode] = side;
  }

  // Tailwind 依出現順序合併 @theme，後者取代前者，但 default 不取代一般宣告；initial 會清掉整個命名空間，先前的別名不再存在。
  const option = ({ options }: typeof theme[number], name: string) => options.split(/\s+/).includes(name);
  const declared = new Map<string, typeof theme[number]>();
  const removed = new Map<string, typeof theme[number]>();
  for (const entry of theme) {
    if (entry.name.endsWith('-*')) {
      const prefix = entry.name.slice(0, -2);
      for (const name of declared.keys()) if (name.startsWith(prefix)) {
        declared.delete(name);
        removed.set(name, entry);
      }
      continue;
    }
    const current = declared.get(entry.name);
    if (!current || !option(entry, 'default') || option(current, 'default')) declared.set(entry.name, entry);
  }
  const aliasResult = { same: [] as string[], missing: [] as { name: string; expected: string }[],
    changed: [] as (Place & { name: string; expected: string; actual: string; inline: boolean })[] };
  // shadcn/ui 的別名由模板提供，不在輸出內：有寫就必須指向同名變數，沒寫則可能在其他檔案，不列為缺少。
  const templated = framework === 'shadcn' ? reviews[0].variables.map(({ name, variable }) => ({ name: `--color-${name}`, value: `var(${variable})` })) : [];
  for (const { name, value } of [...aliases, ...templated]) {
    const found = declared.get(name) ?? (framework === 'shadcn' ? removed.get(name) : undefined);
    if (!found) {
      if (framework === 'tailwind-v4') aliasResult.missing.push({ name, expected: value });
    } else if (option(found, 'inline') && `var(${found.value.match(/^var\(([\s\S]*)\)$/)?.[1].trim()})` === value) aliasResult.same.push(name);
    else aliasResult.changed.push({ line: found.line, column: found.column, name, expected: value, actual: excerpt(found.value), inline: option(found, 'inline') });
  }

  const names = new Set(reviews.flatMap(({ variables }) => variables.map(({ variable }) => variable)));
  for (const [name, entries] of outside) {
    if (names.has(name) && !reported.has(name)) elsewhere.push(...entries.map(({ line, column, reason }) => ({ line, column, name, reason })));
  }
  // Tailwind 先查 --background-color-*、--text-color-*、--fill-* 等專用命名空間，同名時會取代共用的 --color-*。
  for (const { line, column, name, value } of declared.values()) {
    const target = name.match(/^--(?:[a-z-]+-color|fill|stroke)-(.+)$/)?.[1];
    const alias = target && [...aliases, ...templated].find((entry) => entry.name === `--color-${target}`);
    if (alias && value !== alias.value) elsewhere.push({ line, column, name, reason: 'at-rule' });
  }
  // 變數已換成 HEX 後，通道寫法才是真正會失效的地方，因此不論目前的值為何都要指出。
  elsewhere.push(...channels.filter(({ name }) => names.has(name)).map((place) => ({ ...place, reason: 'channels' as const })));
  // 沒有名稱的語法問題可能影響後面任何一條規則；@theme 內的命名空間重設是 Tailwind 的正常寫法，不算在內。
  const handled = new Set(theme.map(({ line, column }) => `${line}:${column}`));
  const syntax = skipped.filter(({ reason, name, line, column }) => reason === 'syntax' && !name && !handled.has(`${line}:${column}`)).map(({ line, column }) => ({ line, column }));
  const all = Object.values(sides);
  const total = (key: keyof ComparedSide) => all.reduce((sum, side) => sum + side[key].length, 0);
  const [same, changed, missing, unresolved] = [total('same'), total('changed'), total('missing'), total('unresolved')];
  return {
    schemaVersion: 1 as const, framework, source: { sha256: hashSource(input) }, sides, aliases: aliasResult, elsewhere: elsewhere.sort(after), syntax,
    // 檔案中有值、但這次沒有輸出的模式；未核對，不代表沒有問題。
    notCompared: uncoveredModes.filter((mode) => declarations.some(({ scope }) => modeOf(scope) === mode)),
    summary: {
      same, changed, missing, unresolved, extra: total('extra'), aliasesChanged: aliasResult.changed.length, aliasesMissing: aliasResult.missing.length,
      checked: total('checks'), failed: all.reduce((sum, { checks }) => sum + checks.filter(({ pass }) => !pass).length, 0), unverified: total('unverified'),
      channels: [...all.flatMap(({ unresolved: rows }) => rows), ...elsewhere].some(({ reason }) => reason === 'channels'),
      // 只有每個預期值與別名都讀到且相符才成立；額外變數不影響，但仍會列出。
      matched: !changed && !missing && !unresolved && !aliasResult.changed.length && !aliasResult.missing.length && !elsewhere.length && !syntax.length,
    },
  };
}
