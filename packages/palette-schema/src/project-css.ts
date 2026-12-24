import { suggestDesignRole } from './design-markdown.ts';
import { ContractError } from './index.ts';
import type { Mode, TokenRole } from './index.ts';

// 專案 CSS 是未受信任資料：只切分語法並讀取自訂變數，不套用層疊、不執行、不跟隨 @import 或 url()。
// 支援範圍：下列選擇器中的 `--name`，值為 6／8 位 HEX 或同作用域的單純 var(--name)；
// 其餘自訂變數與含 HEX 的一般屬性都附原因列為略過，不靜默丟棄。
export const projectCssLimit = 256 * 1024;

// 作用域以正規化後的選擇器表示；:root 可能同時供兩種模式使用，模式留待使用者確認。
export const projectCssScopes = [
  ':root', '.dark', ':root.dark', '[data-theme="dark"]', '[data-theme="light"]', ':root[data-theme="dark"]', ':root[data-theme="light"]',
] as const;
export type ProjectCssScope = typeof projectCssScopes[number];
// selector／at-rule：不在支援的作用域；property：一般屬性內的 HEX；format：HEX 位數不符或混有其他內容；
// function：色彩函數、運算或帶預設值的 var()；external：外部資源；value：其他值；
// syntax：未關閉或無法辨識的語法，以及因選擇器清單無效而被瀏覽器整條捨棄的規則；
// 其餘五項為引用無法解析的原因，unresolved 表示引用對象本身不是支援的色值。
export const projectCssSkipReasons = [
  'selector', 'at-rule', 'property', 'format', 'function', 'external', 'value', 'syntax',
  'undefined', 'cross-scope', 'ambiguous', 'cycle', 'unresolved',
] as const;
export type ProjectCssSkipReason = typeof projectCssSkipReasons[number];
export type ProjectCssEntry = {
  line: number; column: number; scope: ProjectCssScope; name: string; value: string; hex: string;
  reference?: string; ambiguous?: true; mode?: Mode; role?: TokenRole;
};
export type ProjectCssSkip = { line: number; column: number; reason: ProjectCssSkipReason; name?: string; scope?: ProjectCssScope; excerpt: string };
export type ProjectCssDocument = { entries: ProjectCssEntry[]; skipped: ProjectCssSkip[] };

export class ProjectCssError extends ContractError {
  readonly reason: 'too-large' | 'encoding' | 'no-colors';
  readonly skipped: readonly ProjectCssSkip[];

  // 找不到色值時一併帶回略過清單，使用者才知道是寫法不支援而不是檔案沒有顏色。
  constructor(reason: ProjectCssError['reason'], message: string, skipped: readonly ProjectCssSkip[] = []) {
    super('INVALID_INPUT', message);
    this.reason = reason;
    this.skipped = skipped;
  }
}

// 規則確定只套用到哪些作用域。descendants 表示選到的是作用域之內的元素：主題可以巢狀時，它們也可能位於另一種模式的區塊裡。
export type ScopeReach = { scopes: ProjectCssScope[]; descendants: boolean };
type Declaration = { at: number; scope: ProjectCssScope; name: string; value: string; hex?: string; target?: string;
  unsupported?: ProjectCssSkipReason; plain: string; important: boolean; shared: boolean; within?: ScopeReach };
type Block = { at: number; scopes: ProjectCssScope[]; reason?: 'selector' | 'at-rule' | 'syntax'; theme?: string; themeOptions?: string; shared?: boolean;
  // styled：自身或外層已是樣式規則；within：即使不支援，仍能確定只套用到這些作用域之內的元素。
  styled?: boolean; within?: ScopeReach };
// Tailwind 的 @theme 宣告；options 是 @theme 之後的選項文字，inline 會改變別名的解析位置。
export type ThemeDeclaration = { line: number; column: number; options: string; name: string; value: string; target?: string };
// 支援作用域內的每一筆自訂變數；無法得知色值時附原因。比對用途需要作用域，略過清單只保證位置與原因。
// value 不含 !important；important 也包含以跳脫字元寫成、這裡無法讀出色值的情況；target 是 var() 引用的名稱；shared 表示同一條規則也套用到不支援的選擇器（例如 body），那些元素會重新宣告這個值，within 是能確定的範圍。
export type ScopedDeclaration = { line: number; column: number; scope: ProjectCssScope; name: string; value: string; target?: string; important: boolean; shared: boolean; within?: ScopeReach } & ({ hex: string } | { reason: ProjectCssSkipReason });

type NamedPlace = { line: number; column: number; name: string };
// 不支援的區塊裡的宣告；within 是能確定的作用域，缺少時表示無法判定會影響哪一種模式。
export type BlockedDeclaration = NamedPlace & { reason: 'selector' | 'at-rule' | 'syntax'; value: string; within?: ScopeReach };
export type ProjectCssScan = ProjectCssDocument & {
  declarations: ScopedDeclaration[]; theme: ThemeDeclaration[]; blocked: BlockedDeclaration[];
  // 以 @property 登錄（可能不繼承）或在 @apply 中以 [--name:…] 改寫的名稱；channels 是把變數當成色彩通道的寫法，例如 hsl(var(--primary))。
  indirect: (NamedPlace & { within?: ScopeReach })[]; channels: NamedPlace[];
};

// 註解、字串、未加引號的 url() 與跳脫字元；依此順序一次掃過，才不會把字串裡的 /* 當成註解。
const lexical = /\/\*[\s\S]*?(?:\*\/|$)|"[^"\\\n\r\f]*(?:\\(?:\r\n|[\s\S])[^"\\\n\r\f]*)*"?|'[^'\\\n\r\f]*(?:\\(?:\r\n|[\s\S])[^'\\\n\r\f]*)*'?|(?<![\w-])url\(\s*(?!["'\s])[^)\\]*(?:\\[\s\S][^)\\]*)*\)?|\\[\s\S]/gi;
const closers: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
// 比對遮蔽後的內容，字串裡提到的 url( 不算外部資源。
const external = /(?<![\w-])(?:url\0|(?:url|src|(?:-webkit-)?image-set)\()/i;
const nameSyntax = /^--(?:[\w-]|[^\p{ASCII}\p{Cc}])+$/u;

const cssEscape = /\\(?:([\da-f]{1,6})(?:\r\n|[ \t\n\r\f])?|([^\da-f\n\r\f]))/gi;
// 還原識別字中的跳脫字元，瀏覽器以還原後的名稱比對；超出範圍的碼位依 CSS 規定換成替代字元。
// 只用在名稱，不替換整份檔案，字串與註解的內容因此不會變成宣告；結果仍須通過 nameSyntax。
const unescapeCss = (name: string) => name.replace(cssEscape, (_, hex?: string, char?: string) => {
  const code = Number.parseInt(hex ?? '', 16);
  return char ?? (code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '\ufffd');
});

const isSpace = (char: string) => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';

// 只略去 CSS 定義的空白；JS 的 trim 還會去掉 NBSP 與全形空白，但瀏覽器把它們當成內容，色值因此無效。
// 逐字掃描而不用正規式，長串空白才不會變成平方時間。
function trimCss(value: string) {
  let [from, to] = [0, value.length];
  while (from < to && isSpace(value[from])) from += 1;
  while (to > from && isSpace(value[to - 1])) to -= 1;
  return value.slice(from, to);
}

// 值只有單純的 var(--name) 時回傳引用的名稱；帶預設值或混有其他內容時，實際結果不只取決於這個名稱。
function referenceOf(value: string): string | undefined {
  const name = unescapeCss(trimCss(value.match(/^var\(([\s\S]*)\)$/i)?.[1] ?? ''));
  return nameSyntax.test(name) ? name : undefined;
}

// 不帶參數的偽類與偽元素，以 Chromium 160 與 Firefox 162 實測。清單中只要有一個無效，瀏覽器就捨棄整條規則，因此必須分辨未知名稱。
const pseudoClasses = new Set(`active active-view-transition any-link autofill buffering checked default defined disabled empty enabled first-child first-of-type focus focus-visible
  focus-within fullscreen host hover in-range indeterminate invalid last-child last-of-type link modal muted only-child only-of-type open optional out-of-range paused
  picture-in-picture placeholder-shown playing popover-open read-only read-write required root scope seeking stalled target user-invalid user-valid valid visited volume-locked
  -webkit-autofill`.split(/\s+/));
const legacyElements = new Set(['before', 'after', 'first-line', 'first-letter']);
const pseudoElements = new Set([...legacyElements, ...'selection placeholder marker backdrop file-selector-button cue target-text details-content view-transition'.split(' ')]);
// 只有部分瀏覽器接受，或已列入標準但尚未普及的名稱：規則是否生效因瀏覽器而異，保守略過，不能說成語法錯誤。
const unevenPseudos = new Set(`blank corner-present current decrement double-button end future has-slotted heading horizontal increment interest-source interest-target local-link no-button
  past single-button start target-after target-before target-current vertical window-inactive xr-overlay
  checkmark column grammar-error interest-button picker-icon scroll-marker scroll-marker-group search-text slider-fill slider-thumb slider-track spelling-error`.split(/\s+/));
// 依序為：組合符、類型或通用選擇器、類別／ID／巢狀符號、屬性、偽類或偽元素。先把跳脫與字串換成固定內容，識別字才不會有多種切法；
// 跳脫換成底線，標準偽類名稱都不含底線，因此可看出名稱曾經跳脫。屬性的 s 旗標只有部分瀏覽器支援，不採信。
const selectorEscapes = /"(?:[^"\\\n\r\f]|\\[\s\S])*"|'(?:[^'\\\n\r\f]|\\[\s\S])*'|\\(?:[\da-f]{1,6}(?:\r\n|[ \t\n\r\f])?|[^\da-f\n\r\f])/gi;
const selectorToken = new RegExp(String.raw`(W*[>+~]W*|W+)|((?:\*\|)?(?:I|\*))|([.#]I|&)|(\[W*IW*(?:[~|^$*]?=W*(?:I|"")W*(?:iW*)?)?\])|(::?)(I)`
  .replaceAll('W', String.raw`[ \t\n\r\f]`).replaceAll('I', String.raw`(?:--|-?[a-z_\u0080-\uffff])[\w\u0080-\uffff-]*`), 'iy');

// 判定清單中的一個選擇器會不會讓整條規則失效。只有空成員與未知偽類能確定是語法錯誤；
// 其他對不上文法的寫法（含括號函式、各瀏覽器不一的前綴）無法可靠判定，回報 selector 讓呼叫端保守略過。
function selectorProblem(selector: string): 'syntax' | 'selector' | undefined {
  if (!selector) return 'syntax';
  const source = selector.replace(selectorEscapes, (match) => match.startsWith('\\') ? '_' : '""');
  let state: 'start' | 'compound' | 'element' = 'start';
  selectorToken.lastIndex = 0;
  while (selectorToken.lastIndex < source.length) {
    const match = selectorToken.exec(source);
    // 偽元素之後能接什麼各瀏覽器不一，一律不猜。
    if (!match || state === 'element') return 'selector';
    const [, combinator, type, , , colons, pseudo] = match;
    if (combinator ? state === 'start' : type && state !== 'start') return 'selector';
    state = combinator ? 'start' : 'compound';
    if (!pseudo) continue;
    if (source[selectorToken.lastIndex] === '(') return 'selector';
    const name = pseudo.toLowerCase();
    if (colons === '::' ? pseudoElements.has(name) || name.startsWith('-webkit-') : legacyElements.has(name)) state = 'element';
    else if (colons === '::' || !pseudoClasses.has(name)) return name.startsWith('-') || unevenPseudos.has(name) || name.includes('_') ? 'selector' : 'syntax';
  }
  return state === 'start' ? 'selector' : undefined;
}

// 單一選擇器須完全符合支援的寫法；後代、群組函式與其他類別都不猜測其模式。
function scopeOf(selector: string): ProjectCssScope | undefined {
  const [, root = '', rest] = selector.match(/^(:root)?(.*)$/is)!;
  const theme = rest.match(/^\[[ \t\n\r\f]*data-theme[ \t\n\r\f]*=[ \t\n\r\f]*(["']?)(dark|light)\1[ \t\n\r\f]*\]$/)?.[2];
  const scope = `${root && ':root'}${theme ? `[data-theme="${theme}"]` : rest}`;
  return projectCssScopes.find((entry) => entry === scope);
}

// 選到的元素必定位於哪個作用域之內，例如 .dark .card 只影響深色。兄弟、否定、函式或再次切換主題的寫法可能離開該作用域，一律不猜。
const leavesScope = /[(+~\\]|data-theme|light|:root/i;
function scopeAround(selector: string): ProjectCssScope | undefined {
  const [, ancestor, rest] = selector.match(/^([^ \t\n\r\f>]+)([ \t\n\r\f>][\s\S]*)$/) ?? [];
  return scopeOf(selector) ?? (ancestor && !leavesScope.test(rest) ? scopeOf(ancestor) : undefined);
}

const scopeMode = (scope: ProjectCssScope): Mode | undefined => scope.includes('dark') ? 'dark' : scope.includes('light') ? 'light' : undefined;

// 同一作用域內解析引用。以待解析數量逐步結算而不遞迴，長引用鏈不會溢位；結算不到的就是循環。
function resolveScope(declarations: readonly Declaration[], definedElsewhere: (name: string) => boolean) {
  const byName = Map.groupBy(declarations, ({ name }) => name);
  const outcomes = new Map<string, { hex: string } | { reason: ProjectCssSkipReason }>();
  const resolve = ({ hex, target }: Declaration): { hex: string } | { reason: ProjectCssSkipReason } => {
    if (hex) return { hex };
    if (!target) return { reason: 'unresolved' };
    if (!byName.has(target)) return { reason: definedElsewhere(target) ? 'cross-scope' : 'undefined' };
    return outcomes.get(target) ?? { reason: 'cycle' };
  };
  const pending = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const [name, group] of byName) {
    const targets = group.flatMap(({ target }) => target && byName.has(target) ? [target] : []);
    pending.set(name, targets.length);
    for (const target of targets) {
      const names = dependents.get(target);
      if (names) names.push(name);
      else dependents.set(target, [name]);
    }
  }
  const ready = [...pending].filter(([, count]) => count === 0).map(([name]) => name);
  for (let name = ready.pop(); name !== undefined; name = ready.pop()) {
    const results = byName.get(name)!.map(resolve);
    const failed = results.find((result) => 'reason' in result);
    // 只有歧義往下傳遞原因；其他失敗對引用者而言都是「對象無法解析」。同名多值不推斷層疊後的勝者。
    outcomes.set(name, failed ? { reason: 'reason' in failed && failed.reason === 'ambiguous' ? 'ambiguous' : 'unresolved' }
      : new Set(results.map((result) => 'hex' in result && result.hex)).size > 1 ? { reason: 'ambiguous' } : results[0]);
    for (const dependent of dependents.get(name) ?? []) {
      const count = pending.get(dependent)! - 1;
      pending.set(dependent, count);
      if (count === 0) ready.push(dependent);
    }
  }
  return { resolve, settled: (name: string) => 'hex' in (outcomes.get(name) ?? {}) };
}

// 沒有任何支援的色值時丟出錯誤，不回傳空清單。
export function readProjectCss(input: Uint8Array): ProjectCssDocument {
  const { entries, skipped } = scanProjectCss(input);
  if (entries.length === 0) throw new ProjectCssError('no-colors', 'No supported color variables were found.', skipped);
  return { entries, skipped };
}

// 先檢查大小與編碼，再切分語法。比對框架檔案時直接使用這個入口：檔案沒有色值也是有效的比對結果，
// @theme 的宣告另外列出，但仍維持在略過清單中，既有健檢輸出不變。
export function scanProjectCss(input: Uint8Array): ProjectCssScan {
  if (input.length > projectCssLimit) throw new ProjectCssError('too-large', 'The CSS file exceeds 256 KiB.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(input);
  } catch {
    throw new ProjectCssError('encoding', 'The CSS file is not valid UTF-8 text.');
  }
  const lineStarts = [0, ...Array.from(text.matchAll(/\r\n|[\r\n\f]/g), (match) => match.index + match[0].length)];
  // 二分搜尋所在行；行與欄都從 1 起算，與編輯器一致。
  const position = (at: number) => {
    let [low, high] = [0, lineStarts.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle] <= at) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: at - lineStarts[low] + 1 };
  };
  const skips: { at: number; skip: ProjectCssSkip }[] = [];
  // 摘錄移除控制字元並截短，JSON 與終端輸出都不會帶出整段原文。
  const skip = (at: number, reason: ProjectCssSkipReason, source: string, extra: Pick<ProjectCssSkip, 'name' | 'scope'> = {}) => skips.push({
    at, skip: { ...position(at), reason, ...extra, excerpt: source.slice(0, 200).replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 80) },
  });

  // clean 去掉註解；mask 再以 NUL 遮住字串、url 內容與跳脫字元。三者等長，因此可共用位置：以 mask 找結構，從 clean 取內容。
  const blank = (match: string) => match.replace(/[^\n\r\f]/g, ' ');
  const clean = text.replace(lexical, (match, at: number) => {
    const comment = match.startsWith('/*');
    const closed = comment ? match.length > 3 && match.endsWith('*/')
      : /^["']/.test(match) ? match.length > 1 && match.endsWith(match[0]) : match.startsWith('\\') || match.endsWith(')');
    if (!closed) skip(at, 'syntax', match);
    return comment ? blank(match) : match;
  });
  const mask = clean.replace(lexical, (match) => (/^url/i.test(match) ? 'url' : '').padEnd(match.length, '\0'));

  const declarations: Declaration[] = [];
  const blocks: Block[] = [];
  const theme: ThemeDeclaration[] = [];
  const blocked: BlockedDeclaration[] = [];
  const indirect: ProjectCssScan['indirect'] = [];
  const nested: { at: number; closer: string }[] = [];
  let start = 0;
  // 目前段落已確認是自訂變數時，記下它的起點。
  let customAt = -1;
  // 不支援的區塊裡也定義過的名稱：引用它們的變數是跨作用域，不是未定義。
  const outside = new Set<string>();
  // 略過開頭空白後的位置。
  const trimmedStart = (from: number, to: number) => {
    let at = from;
    while (at < to && isSpace(clean[at])) at += 1;
    return at;
  };

  // 處理以分號或區塊結尾結束的一段：匯入規則、一般屬性或自訂變數。
  const statement = (from: number, to: number) => {
    const at = trimmedStart(from, to);
    const source = trimCss(clean.slice(at, to));
    // 檔尾多出的分號或右括號之後沒有規則，不影響任何顏色；多出的右括號已另行標出。
    if (/^[;} \t\n\r\f]*$/.test(source)) return;
    if (source.startsWith('@')) {
      if (/^@import\b/i.test(source)) skip(at, 'external', source);
      // 任意屬性寫法會由 Tailwind 展開成同一條規則內的宣告；字串內的文字已遮蔽，不算。
      if (/^@apply\b/i.test(source)) {
        const within = blocks.at(-1)?.within;
        for (const { index, 1: name } of source.matchAll(/\[((?=--|-?\\)(?:\\[\s\S]|[^\]:;{}\\]){1,256}):/g)) {
          if (mask[at + index] !== '\0') indirect.push({ ...position(at + index), name: unescapeCss(name), ...(within && { within }) });
        }
      }
      return;
    }
    const block = blocks.at(-1);
    // 跳脫的冒號屬於名稱，不是分隔位置。
    const colon = source.match(/^[^\\:]*(?:\\[\s\S][^\\:]*)*(?=:)/)?.[0].length ?? -1;
    if (!block || colon < 0) {
      skip(at, 'syntax', source);
      return;
    }
    const property = trimCss(source.slice(0, colon));
    const name = unescapeCss(property);
    const value = trimCss(source.slice(colon + 1));
    const masked = mask.slice(at + colon + 1, at + source.length);
    // --color-*: initial 這類重設不是合法的自訂變數名稱，須在名稱檢查之前記下。
    if (block.theme !== undefined && name.startsWith('--')) {
      const target = referenceOf(value);
      theme.push({ ...position(at), options: block.theme, name, value, ...(target && { target }) });
    }
    if (!name.startsWith('--')) {
      if (/#[\da-f]{3,8}(?![\w-])/i.test(masked)) skip(at, 'property', source, /^-?[a-z_][\w-]{0,79}$/i.test(property) ? { name: property } : {});
      return;
    }
    if (!nameSyntax.test(name)) {
      skip(at, 'syntax', source);
      return;
    }
    if (block.reason) {
      // 被瀏覽器捨棄的規則等於沒有定義過這個名稱。
      if (block.reason !== 'syntax') outside.add(name);
      skip(at, block.reason, source, { name });
      blocked.push({ ...position(at), name, reason: block.reason, value, ...(block.within && { within: block.within }) });
      return;
    }
    // 從最後一個驚嘆號判斷，不以正規式回頭比對空白，長串空白才不會變成平方時間。
    const bang = value.lastIndexOf('!');
    const plain = bang >= 0 && /^![ \t\n\r\f]*important$/i.test(value.slice(bang)) ? trimCss(value.slice(0, bang)) : value;
    const hex = plain.match(/^#(?:[\da-f]{6}|[\da-f]{8})$/i)?.[0].toLowerCase();
    const reference = referenceOf(plain);
    const unsupported = hex || reference ? undefined
      : external.test(masked) ? 'external' : masked.includes('(') ? 'function' : /#[\da-f]{3,8}(?![\w-])/i.test(masked) ? 'format' : 'value';
    if (unsupported) skip(at, unsupported, source, { name });
    for (const scope of block.scopes) {
      declarations.push({ at, scope, name, value, ...(hex && { hex: hex.length === 9 && hex.endsWith('ff') ? hex.slice(0, 7) : hex }), ...(reference && { target: reference }), ...(unsupported && { unsupported }),
        plain, important: value.includes('!'), shared: Boolean(block.shared), ...(block.within && { within: block.within }) });
    }
  };

  // 切開選擇器清單並逐一判定。函式與屬性內的逗號不是清單分隔；字串內的逗號已由 mask 遮住。
  const readSelectors = (at: number, to: number) => {
    const selectors: string[] = [];
    const problems: ReturnType<typeof selectorProblem>[] = [];
    let cursor = at;
    let depth = 0;
    // 註解已換成空白，夾在選擇器中間時會被誤認為後代組合符；這種寫法不猜，頭尾的註解則不影響。
    const add = (end: number) => {
      const selector = trimCss(clean.slice(cursor, end));
      const from = trimmedStart(cursor, end);
      selectors.push(selector);
      problems.push(text.slice(from, from + selector.length) === selector ? selectorProblem(selector) : 'selector');
      cursor = end + 1;
    };
    for (const { 0: char, index } of mask.slice(at, to).matchAll(/[()[\],]/g)) {
      if (char === ',') {
        if (!depth) add(at + index);
      } else depth += closers[char] ? 1 : -1;
    }
    add(to);
    const scopes = selectors.map(scopeOf);
    const around = selectors.map(scopeAround).filter((scope) => scope !== undefined);
    return { selectors, problems, scopes, supported: [...new Set(scopes.filter((scope) => scope !== undefined))],
      ...(!problems.some(Boolean) && around.length === selectors.length && { within: { scopes: [...new Set(around)], descendants: scopes.includes(undefined) } }) };
  };

  // 記下新區塊屬於哪些作用域；外層不支援時，內層一律沿用外層的原因。
  const open = (from: number, to: number) => {
    const at = trimmedStart(from, to);
    const prelude = trimCss(clean.slice(at, to));
    const parent = blocks.at(-1);
    if (parent || prelude.startsWith('@')) {
      // @media、@layer 等不改變選擇器對應的模式；巢狀選擇器預設選到外層的後代，仍在同一作用域之內。
      const nested = parent?.within && !leavesScope.test(prelude) ? { ...parent.within, descendants: true } : undefined;
      const within = prelude.startsWith('@') ? parent?.within : parent?.styled ? nested : readSelectors(at, to).within;
      const property = prelude.match(/^@property[ \t\n\r\f]+([\s\S]+)$/i)?.[1];
      if (property) indirect.push({ ...position(at), name: unescapeCss(property) });
      // Tailwind 也接受包在其他 at-rule 裡的 @theme。
      const options = prelude.match(/^@theme(?![\w-])([\s\S]*)$/)?.[1];
      // 外層 @media theme(…) 的選項會套用到內層的 @theme。
      const themeOptions = [parent?.themeOptions, prelude.match(/^@media\b[^(]*\btheme\(([^)]*)\)/i)?.[1]].filter(Boolean).join(' ');
      blocks.push({ at, scopes: [], reason: parent?.reason ?? (prelude.startsWith('@') ? 'at-rule' : 'selector'), ...(options !== undefined && { theme: trimCss(`${themeOptions} ${options}`) }), ...(themeOptions && { themeOptions }),
        styled: parent?.styled || !prelude.startsWith('@'), ...(within && { within }) });
      return;
    }
    const { selectors, problems, scopes, supported, within } = readSelectors(at, to);
    // 先判定整條規則是否有效，才挑出支援的作用域；否則會採信瀏覽器已捨棄的宣告。
    if (problems.includes('syntax')) {
      skip(at, 'syntax', prelude);
      blocks.push({ at, scopes: [], reason: 'syntax', styled: true });
      return;
    }
    if (problems.includes('selector')) {
      blocks.push({ at, scopes: [], reason: 'selector', styled: true });
      return;
    }
    // :host 只在 shadow DOM 內有作用，常與 :root 並列，不影響一般頁面。
    const shared = selectors.some((selector, index) => !scopes[index] && selector !== ':host');
    blocks.push({ at, scopes: supported, shared, styled: true, within: shared ? within : { scopes: supported, descendants: false }, ...(!supported.length && { reason: 'selector' as const }) });
    if (supported.length && scopes.includes(undefined)) skip(at, 'selector', selectors.filter((_, index) => !scopes[index]).join(', '));
  };

  for (const { 0: char, index } of mask.matchAll(/[{}()[\];]/g)) {
    if (nested.length) {
      if (closers[char]) nested.push({ at: index, closer: closers[char] });
      else if (char === nested.at(-1)!.closer) nested.pop();
    } else if (char === '(' || char === '[') nested.push({ at: index, closer: closers[char] });
    else if (char === ';') {
      // 頂層只有 at-rule 以分號結束；其他分號屬於下一條規則的選擇器，瀏覽器會因此丟棄整條規則。
      start = trimmedStart(start, index);
      if (blocks.length || clean[start] === '@') {
        statement(start, index);
        start = index + 1;
      }
    } else if (char === '{') {
      // 自訂變數的值可以含大括號，不能當成巢狀規則。
      // 同一段落的名稱只還原一次，值內有大量大括號時才不會變成平方時間。
      const name = blocks.length && start !== customAt && mask.slice(start, index).match(/^[^:]*(?=:)/)?.[0];
      if (name && unescapeCss(trimCss(clean.slice(start, start + name.length))).startsWith('--')) customAt = start;
      if (start === customAt) nested.push({ at: index, closer: '}' });
      else {
        open(start, index);
        start = index + 1;
      }
    } else if (char === '}') {
      if (blocks.length) {
        statement(start, index);
        blocks.pop();
        start = index + 1;
      } else skip(index, 'syntax', clean.slice(start, index + 1)); // 多出的右括號同樣併入下一條規則的選擇器。
    }
  }
  // 依 CSS 規則在檔尾自動關閉，但要標出最外層未關閉的位置。
  const unclosed = nested[0] ?? blocks[0];
  if (unclosed) skip(unclosed.at, 'syntax', clean.slice(unclosed.at, unclosed.at + 200));
  if (blocks.length || !unclosed) statement(start, clean.length);

  const scopesByName = new Map<string, Set<ProjectCssScope>>();
  for (const { name, scope } of declarations) scopesByName.set(name, (scopesByName.get(name) ?? new Set()).add(scope));
  const resolvers = new Map([...Map.groupBy(declarations, ({ scope }) => scope)].map(([scope, group]) => [scope, resolveScope(group, (name) => scopesByName.has(name) || outside.has(name))]));
  const scoped: ScopedDeclaration[] = [];
  const entries = declarations.flatMap((declaration): ProjectCssEntry[] => {
    const { at, scope, name, value, target, unsupported, plain, important, shared, within } = declaration;
    const { resolve, settled } = resolvers.get(scope)!;
    const result = unsupported ? { reason: unsupported } : resolve(declaration);
    scoped.push({ ...position(at), scope, name, value: plain, ...(target && { target }), important, shared, ...(within && { within }), ...result });
    // 不支援的值已在切分時列出；這裡只保留它們，讓引用者得知對象無法解析。
    if (unsupported) return [];
    if ('reason' in result) {
      skip(at, result.reason, `${name}: ${value}`, { name, scope });
      return [];
    }
    const mode = scopeMode(scope);
    const role = suggestDesignRole(name.slice(2));
    return [{ ...position(at), scope, name, value, hex: result.hex, ...(target && { reference: target }), ...(!settled(name) && { ambiguous: true as const }),
      ...(mode && { mode }), ...(role && { role }) }];
  });
  const skipped = skips.sort((left, right) => left.at - right.at).map((entry) => entry.skip);
  // 位置以遮蔽後的內容判斷，字串裡的說明文字不會被當成實際用法；名稱再從原文取出並還原。
  // rgb(from var(--x) …) 接受完整色值，不在通道之列。
  const channels = [...mask.matchAll(/(?<![\w-])(?:hsla?|rgba?|hwb|lab|lch|oklab|oklch)\([ \t\n\r\f]{0,64}var\([ \t\n\r\f]{0,64}/gi)].flatMap(({ index, 0: usage }) => {
    const [name] = clean.slice(index + usage.length, index + usage.length + 1024).match(/^(?:\\[\da-f]{1,6}[ \t\n\r\f]?|\\[^\n\r\f]|[^\\ \t\n\r\f,()])*/i)!;
    return [{ ...position(index), name: unescapeCss(name) }];
  });
  return { entries, skipped, declarations: scoped, theme, blocked, indirect, channels };
}
