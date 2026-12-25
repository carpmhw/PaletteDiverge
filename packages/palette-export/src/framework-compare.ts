import { hashSource } from '@palettediverge/color-engine';
import type { Mode } from '@palettediverge/palette-schema';
import { scanProjectCss } from '@palettediverge/palette-schema/project-css';
import type { ProjectCssScope, ProjectCssSkipReason, ScopedDeclaration, ThemeDeclaration } from '@palettediverge/palette-schema/project-css';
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
// Tailwind 4 先查這些專用命名空間，同名時會取代共用的 --color-*；其他名稱由網站自訂，不影響工具類。
export const specialAlias = /^--(?:(?:accent|background|border|box-shadow|caret|divide|drop-shadow|outline|placeholder|ring|ring-offset|text|text-decoration|text-shadow)-color|fill|stroke)-(.+)$/;
// --text-*: initial 只重設字級，Tailwind 會保留這些同字首的色彩名稱。
const keptByTextReset = /^--text-(?:color|decoration-color|shadow)/;
const after = (left: Place, right: Place) => left.line - right.line || left.column - right.column;

// 逐模式、逐作用域比對提案與本機 CSS。同一結果用於匯出前的基準差異（missing 即將新增、extra 僅基準存在）
// 與套用後的核對。只讀取單一檔案的靜態宣告；凡是無法確定瀏覽器會採用哪個值的項目都列為未解析，不併入相同或缺少。
export function compareFrameworkCss(expected: FrameworkExport, input: Uint8Array) {
  const { framework, defaultMode, reviews, uncoveredModes } = expected;
  const { declarations: scanned, skipped, theme, blocked, indirect, channels } = scanProjectCss(input);
  const declarations = scanned.map((entry): ScopedDeclaration => {
    const { line, column, scope, name, value, important, shared, within } = entry;
    return 'reason' in entry && entry.reason === 'format' && short.test(value) ? { line, column, scope, name, value, important, shared, within, hex: expand(value) } : entry;
  });
  const byKey = Map.groupBy(declarations, ({ scope, name }) => `${scope} ${name}`);
  const byName = Map.groupBy(declarations, ({ name }) => name);
  const find = (scope: string, name: string) => byKey.get(`${scope} ${name}`) ?? [];
  const modeOf = (scope: ProjectCssScope): Mode => scope.includes('dark') ? 'dark' : scope.includes('light') ? 'light' : defaultMode;
  // 不支援的區塊（@layer、@media、其他選擇器）是否生效無法得知；與其他選擇器共用的規則、@property 與 @apply 同樣會讓部分元素得到別的值。
  // within 能確定時只影響那些模式；:root 也套用在切換後的根元素，與缺少 within 相同，兩種模式都算。
  // Tailwind 輸出可在一種主題內嵌套另一種，後代元素因此可能屬於任一模式；shadcn 的淺色只在根元素宣告，沒有這種情況。
  const outside = Map.groupBy([
    ...blocked,
    ...declarations.filter(({ shared }) => shared).map(({ line, column, name, within }) => ({ line, column, name, reason: 'selector' as const, value: '', within })),
    ...indirect.map((place) => ({ ...place, reason: 'at-rule' as const, value: '' })),
  ], ({ name }) => name);
  const outsideFor = (mode: Mode, name: string) => outside.get(name)?.find(({ within }) => !within || (within.descendants && framework === 'tailwind-v4') || within.scopes.some((scope) => scope === ':root' || modeOf(scope) === mode));
  const elsewhere: (Place & { name: string; reason: UnresolvedReason; scope?: ProjectCssScope })[] = [];
  // reported：已在未解析清單中說明原因；shadowed：至少一側仍讀到值，但可能被別處改寫，須另外列出位置。
  const reported = new Set<string>();
  const shadowed = new Set<string>();

  // Tailwind 依出現順序合併 @theme，後者取代前者，但 default 不取代一般宣告；initial 會移除單一名稱或整個命名空間，先前的別名不再存在。
  const option = ({ options }: ThemeDeclaration, name: string) => options.split(/\s+/).includes(name);
  const declared = new Map<string, ThemeDeclaration>();
  const removed = new Map<string, ThemeDeclaration>();
  for (const entry of theme) {
    if (entry.name.endsWith('-*')) {
      const prefix = entry.name.slice(0, -2);
      for (const name of declared.keys()) if (name.startsWith(prefix) && !(prefix === '--text' && keptByTextReset.test(name))) {
        declared.delete(name);
        removed.set(name, entry);
      }
      continue;
    }
    const current = declared.get(entry.name);
    if (current && option(entry, 'default') && !option(current, 'default')) continue;
    if (/^initial(?:\s*!\s*important)?$/.test(entry.value)) {
      declared.delete(entry.name);
      if (current) removed.set(entry.name, entry);
    } else declared.set(entry.name, entry);
  }
  // 少了 inline，別名會在根元素就定值，巢狀主題因此顯示另一側的顏色；即使引用的變數正確也不算相符。
  const switches = (entry: ThemeDeclaration, variable: string) => option(entry, 'inline') && entry.target === variable;
  // 工具類實際顯示的顏色無法由變數得知的目標；別名對全部模式生效，相關色對在每一側都不下結論。
  const detached = new Set<string>();
  const aliasResult = { same: [] as string[], missing: [] as { name: string; expected: string }[],
    changed: [] as (Place & { name: string; expected: string; actual: string; inline: boolean })[] };
  // 各模式的目標名稱相同。shadcn/ui 的別名由模板提供，不在輸出內：有寫就必須指向同名變數，沒寫則可能在其他檔案，不列為缺少。
  const targets = new Map(reviews[0].variables.map(({ name, variable }) => [name, variable]));
  for (const [target, variable] of targets) {
    const name = `--color-${target}`;
    const wanted = `var(${variable})`;
    const found = declared.get(name) ?? (framework === 'shadcn' ? removed.get(name) : undefined);
    if (!found && framework === 'shadcn') continue;
    if (found && switches(found, variable)) {
      aliasResult.same.push(name);
      continue;
    }
    detached.add(target);
    if (found) aliasResult.changed.push({ line: found.line, column: found.column, name, expected: wanted, actual: excerpt(found.value), inline: option(found, 'inline') });
    else aliasResult.missing.push({ name, expected: wanted });
  }
  // 專用別名與共用別名標準相同。
  for (const entry of declared.values()) {
    const target = entry.name.match(specialAlias)?.[1];
    const variable = target && targets.get(target);
    if (!variable || switches(entry, variable)) continue;
    detached.add(target);
    elsewhere.push({ line: entry.line, column: entry.column, name: entry.name, reason: 'at-rule' });
  }
  // 變數已換成 HEX 後，通道寫法才是真正會失效的地方，因此不論目前的值為何都要指出。
  const targetOf = new Map([...targets].map(([target, variable]) => [variable, target]));
  const names = new Set(targets.values());
  const misused = channels.filter(({ name }) => names.has(name));
  elsewhere.push(...misused.map((place) => ({ ...place, reason: 'channels' as const })));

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
        const other = outsideFor(mode, current);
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
      const other = outsideFor(mode, name);
      if (value && other) shadowed.add(name);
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
    // 宣告的值相符，但其他宣告或用法可能讓畫面顯示別的顏色。
    const doubtful = new Set(misused.map(({ name }) => name));
    const wanted = new Map(variables.map(({ variable, hex }) => [variable, normalize(hex)]));
    for (const { line, column, scope, name, value, ...result } of declarations) {
      if (modeOf(scope) !== mode) continue;
      const hex = 'hex' in result ? result.hex : undefined;
      if (!wanted.has(name)) side.extra.push({ line, column, scope, name, value: excerpt(value), ...(hex && { hex }) });
      // 與提案或檔案中的實際值任一不同，兩個作用域同時生效時就會顯示另一個顏色。
      else if (!own.has(scope) && (hex !== wanted.get(name) || [...observed.get(targetOf.get(name)!)!].some((actual) => actual && actual !== hex))) {
        elsewhere.push({ line, column, scope, name, reason: 'other-scope' });
        doubtful.add(name);
      }
    }
    // 只有每個作用域都讀到同一個值、又沒有別處可能改寫時才重算；其餘色對列為未驗證，不留下錯誤的通過或失敗證據。
    const colors = new Map([...observed].flatMap(([target, values]) => {
      const [only] = values;
      const variable = targets.get(target)!;
      return values.size === 1 && only && !detached.has(target) && !doubtful.has(variable) && !outsideFor(mode, variable) ? [[target, only] as const] : [];
    }));
    Object.assign(side, checkPairs(pairs, colors));
    sides[mode] = side;
  }

  for (const [name, entries] of outside) {
    if (names.has(name) && (!reported.has(name) || shadowed.has(name))) elsewhere.push(...entries.map(({ line, column, reason }) => ({ line, column, name, reason })));
  }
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
