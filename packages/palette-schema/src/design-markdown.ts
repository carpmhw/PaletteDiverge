import { tokenRoles } from './index.ts';
import type { Mode, TokenRole } from './index.ts';

// 外部 DESIGN.md 是未受信任資料：只逐行辨識三種明確寫法，不做 YAML 反序列化、不渲染、不跟隨連結。
// 支援格式：
// 1. 檔首 YAML 前置區塊的 `colors:` 單層鍵值（`name: "#rrggbb"`）；其他頂層鍵只略過不解讀。
// 2. Markdown 表格（須有分隔列，外側管線可省略）：表頭含 HEX／sRGB／Color／Value 欄位，名稱取 Role／Name／Token 欄，模式可取 Mode 欄。
// 3. 標題含 Color／Palette／色彩等字樣段落中的條列，每行恰好一個六位 HEX。
// 模式只取前置 `mode:`、`Dark`／`Light` 標題、`- Mode: dark` 欄位或表格 Mode 欄，不從描述推斷。
export const designMarkdownLimit = 256 * 1024;

export type DesignColorSource = 'front-matter' | 'table' | 'list';
export type DesignColor = { line: number; name: string; hex: string; mode?: Mode; role?: TokenRole; source: DesignColorSource };
// format：不是不透明六位 HEX；several：同一行多個色值；context：不在色彩欄位、色表或色彩段落條列中；
// diagnostic：本工具匯出的用途說明與角色對照；code：程式碼區塊；html：HTML 或腳本。
export type DesignSkipReason = 'format' | 'several' | 'context' | 'diagnostic' | 'code' | 'html';
export type DesignSkip = { line: number; reason: DesignSkipReason; excerpt: string };
export type DesignDocument = { colors: DesignColor[]; skipped: DesignSkip[]; source?: string; license?: string; exported: boolean };

export class DesignMarkdownError extends Error {
  readonly reason: 'too-large' | 'encoding' | 'front-matter' | 'no-colors';
  readonly line?: number;

  // 原因代碼供介面翻譯；前置區塊錯誤附上行號，讓使用者能回到原檔修正。
  constructor(reason: DesignMarkdownError['reason'], message: string, line?: number) {
    super(message);
    this.reason = reason;
    if (line !== undefined) this.line = line;
  }
}

// 前後不得緊鄰英數或 &，避免把 HTML 實體或識別字的一部分當成色碼。
const hexToken = /(?<![&\w])#[0-9a-f]{3,8}(?![\w-])/gi;
const sixDigit = /^#[0-9a-f]{6}$/i;
const modeWord = (value: string): Mode | undefined => {
  const word = value.trim().toLowerCase();
  return word === 'dark' || word === '深色' ? 'dark' : word === 'light' || word === '淺色' ? 'light' : undefined;
};
const kebab = (value: string) => value.replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z\d]+/g, '-').replace(/^-+|-+$/g, '');
const roleByKebab = new Map<string, TokenRole>(tokenRoles.map((role) => [kebab(role), role]));
// 常見設計文件命名到 token 角色的建議；只是預設值，使用者仍可在草稿中改掉。inverse-* 等反相色刻意不建議。
const roleAliases: Record<string, TokenRole> = {
  canvas: 'background', bg: 'background', 'surface-1': 'surface', card: 'surface', 'surface-2': 'surfaceRaised',
  primary: 'accent', brand: 'accent', 'on-primary': 'onAccent', 'primary-hover': 'accentHover', 'primary-active': 'accentActive',
  'primary-pressed': 'accentActive', 'primary-focus': 'focusRing', secondary: 'accentSecondary', 'on-secondary': 'onAccentSecondary',
  ink: 'text', foreground: 'text', 'ink-muted': 'textMuted', 'text-secondary': 'textMuted', 'ink-disabled': 'textDisabled',
  hairline: 'borderSubtle', border: 'borderSubtle', 'hairline-strong': 'borderInteractive', 'border-strong': 'borderInteractive',
  focus: 'focusRing', error: 'danger', negative: 'danger', positive: 'success',
};

// 名稱先轉成 kebab 形式，再去掉 semantic-／color- 前綴比對；比不到時不給建議，避免猜錯角色。
// 別名只查自有鍵，constructor 等原型屬性不得成為角色。
export function suggestDesignRole(name: string): TokenRole | undefined {
  const key = kebab(name).replace(/^(semantic|colors?|token)-/, '');
  return roleByKebab.get(key) ?? (Object.hasOwn(roleAliases, key) ? roleAliases[key] : undefined);
}

// 條列名稱取色碼前、第一個括號或冒號前的文字並去掉 Markdown 標記；前面沒有文字時改取色碼後到第一個分隔符為止。
function listName(item: string, hex: string) {
  const clean = (value: string) => value.replace(/[*`[\]()]/g, '').replace(/^[\s:–—-]+|[\s:–—,-]+$/g, '').trim();
  const at = item.indexOf(hex);
  const before = item.slice(0, at);
  return (clean(before.split(/\(|:\s/)[0]) || clean(before) || clean(item.slice(at + hex.length).split(/[:,;]| [-–—] /)[0]) || hex).slice(0, 80);
}

// 閉合引號後只容許註解，避免把後續文字吞進欄位。單引號以重複字元跳脫，雙引號用反斜線。
function scalar(raw: string) {
  const value = raw.trim();
  if (value.startsWith("'")) return value.match(/^'((?:[^']|'')*)'(?:\s+#.*)?$/)?.[1].replaceAll("''", "'");
  if (value.startsWith('"')) return value.match(/^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/)?.[1].replace(/\\(["\\])/g, '$1');
  if (/^[&*!{[|>]/.test(value)) return undefined;
  return value.replace(/\s+#.*$/, '');
}

// 逐對消耗跳脫字元，只有奇數個反斜線才會讓管線成為欄位內容；外側分隔符不算空欄。
function tableCells(row: string) {
  const cells: string[] = [];
  let cell = '';
  for (let i = row.startsWith('|') ? 1 : 0; i < row.length; i++) {
    const char = row[i];
    if (char === '\\' && (row[i + 1] === '\\' || row[i + 1] === '|')) cell += row[++i];
    else if (char === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += char;
  }
  if (cell) cells.push(cell.trim());
  return cells;
}

// 先檢查大小與編碼，再逐行掃描；失敗一律丟出 DesignMarkdownError，不回傳部分結果。
export function readDesignMarkdown(input: Uint8Array): DesignDocument {
  if (input.length > designMarkdownLimit) throw new DesignMarkdownError('too-large', 'The document exceeds 256 KiB.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(input);
  } catch {
    throw new DesignMarkdownError('encoding', 'The document is not valid UTF-8 text.');
  }
  const lines = text.split(/\r?\n/);
  const colors: DesignColor[] = [];
  const skipped: DesignSkip[] = [];
  const skip = (index: number, reason: DesignSkipReason) => skipped.push({ line: index + 1, reason, excerpt: lines[index].trim().slice(0, 80) });
  const tokens = (line: string) => line.match(hexToken) ?? [];
  const result: DesignDocument = { colors, skipped, exported: lines.some((line) => /^\|\s*Role\s*\|\s*sRGB\s*\|\s*OKLCH\s*\|$/.test(line.trim())) };

  let start = 0;
  if (lines[0] === '---') {
    const end = lines.findIndex((line, index) => index > 0 && (line === '---' || line === '...'));
    if (end < 0) throw new DesignMarkdownError('front-matter', 'The front matter is not closed with ---.', 1);
    start = end + 1;
    const broken = (index: number, message: string) => new DesignMarkdownError('front-matter', message, index + 1);
    let key = '';
    let frontMode: Mode | undefined;
    let modeDeclared = false;
    const frontColors: DesignColor[] = [];
    let indent = '';
    for (let index = 1; index < end; index += 1) {
      const line = lines[index];
      if (/^\s*(#.*)?$/.test(line)) continue;
      if (/^\s*\t/.test(line)) throw broken(index, 'Front matter indentation must use spaces.');
      const nested = line.match(/^( +)(\S.*)$/);
      if (!nested) {
        const top = line.match(/^([A-Za-z_][\w.-]*)\s*:(.*)$/);
        if (!top) throw broken(index, 'Front matter lines must be key: value pairs.');
        key = top[1];
        indent = '';
        const value = top[2].trim();
        if (key === 'colors' && value && !value.startsWith('#')) throw broken(index, 'colors must list one name: "#rrggbb" pair per line.');
        if (/^[&*!{[]/.test(value)) throw broken(index, 'Tags, aliases and flow collections are not supported.');
        // mode、source、license 會被解讀，損壞的引號須拒絕；空值只代表未提供。其他鍵不解讀，照舊略過。
        const plain = scalar(value);
        const read = key === 'mode' || key === 'source' || key === 'license';
        if (read && plain === undefined) throw broken(index, `${key} must be a plain or closed quoted value.`);
        if (key === 'mode') {
          if (modeDeclared) throw broken(index, 'mode is declared more than once.');
          modeDeclared = true;
          frontMode = modeWord(plain!);
        }
        if ((key === 'source' || key === 'license') && plain) result[key] = plain.slice(0, 200);
        if (key !== 'colors' && tokens(line).length) skip(index, 'context');
        continue;
      }
      // 非 colors 的巢狀內容（字型、間距、元件）只略過；colors 底下必須是同一層的單純鍵值。
      if (key !== 'colors') {
        if (tokens(line).length) skip(index, 'context');
        continue;
      }
      if (indent && nested[1] !== indent) throw broken(index, 'Nested colors are not supported.');
      indent = nested[1];
      const entry = nested[2].match(/^("[^"]+"|'[^']+'|[\w.-]+)\s*:(.*)$/);
      if (!entry || !entry[2].trim()) throw broken(index, 'Nested colors are not supported.');
      const value = scalar(entry[2]);
      if (value === undefined) throw broken(index, 'Color values must be plain or properly quoted scalars.');
      const name = entry[1].replace(/^["']|["']$/g, '').slice(0, 80);
      if (!sixDigit.test(value)) {
        skip(index, 'format');
        continue;
      }
      const role = suggestDesignRole(name);
      frontColors.push({ line: index + 1, name, hex: value.toLowerCase(), ...(role && { role }), source: 'front-matter' });
    }
    colors.push(...frontColors.map((color) => (frontMode ? { ...color, mode: frontMode } : color)));
  }

  // 標題堆疊記錄每段的模式、是否為色彩段落與是否為匯出診斷；子標題沿用上層設定。
  type Section = { level: number; mode?: Mode; palette: boolean; diagnostic: boolean };
  const sections: Section[] = [{ level: 0, palette: false, diagnostic: false }];
  let fence: { marker: string; base: number } | undefined;
  let html: RegExp | undefined;
  let table: { hex: number; name: number; mode: number } | undefined;
  // 縮排程式碼依 CommonMark 簡化：只在空行、標題或文件開頭之後開始（不能打斷段落），
  // 在列表內須比項目內容再多縮排四格，否則屬於該項目的延續或巢狀條列。
  let code = false;
  let listContent: number | undefined;
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    const found = tokens(line);
    if (fence) {
      const closing = line.match(/^( *)(`{3,}|~{3,})[ \t]*$/);
      if (closing && closing[1].length >= fence.base && closing[1].length <= fence.base + 3
        && closing[2].startsWith(fence.marker)) fence = undefined;
      else if (found.length) skip(index, 'code');
      continue;
    }
    if (html) {
      if (found.length) skip(index, 'html');
      if (html.test(trimmed)) html = undefined;
      continue;
    }
    const indent = line.match(/^[ \t]*/)![0].replace(/\t/g, '    ').length;
    const previous = index === start ? '' : lines[index - 1].trim();
    const opensBlock = previous === '' || /^#{1,6}(\s|$)/.test(previous);
    if (code && trimmed && indent < 4) code = false;
    if (code || (trimmed && opensBlock && indent >= (listContent ?? 0) + 4)) {
      code = true;
      if (found.length) skip(index, 'code');
      continue;
    }
    const marker = line.match(/^(\s*)([-*+]|\d+[.)])(\s+)\S/);
    if (marker) listContent = marker[1].length + marker[2].length + marker[3].length;
    else if (trimmed && previous === '' && indent < (listContent ?? 0)) listContent = undefined;
    const opening = trimmed.match(/^(`{3,}|~{3,})/);
    // 清單項目的內容起點是圍欄的縮排基準；離開色表後不得沿用先前的欄位。
    const base = listContent && indent >= listContent ? listContent : 0;
    if (opening && indent <= base + 3) {
      table = undefined;
      fence = { marker: opening[1], base };
      continue;
    }
    // HTML 區塊依 CommonMark：script／style／pre／textarea 與註解到結束標記為止，其他標籤到空行為止。
    if (/^<[a-z/!]/i.test(trimmed)) {
      if (found.length) skip(index, 'html');
      const raw = trimmed.match(/^<(script|style|pre|textarea)\b/i)?.[1];
      const comment = trimmed.startsWith('<!--');
      const closing = comment ? /-->/ : raw ? new RegExp(`</${raw}>`, 'i') : /^$/;
      // 開頭與結束標記在同一行時不進入區塊。
      if (!(comment || raw) || !closing.test(trimmed.slice(4))) html = closing;
      continue;
    }
    const current = sections.at(-1)!;
    const heading = trimmed.match(/^(#{1,6})\s+(.*?)\s*#*$/);
    if (heading) {
      table = undefined;
      listContent = undefined;
      const level = heading[1].length;
      while (sections.at(-1)!.level >= level) sections.pop();
      const parent = sections.at(-1)!;
      const title = heading[2].replace(/^\d+(\.\d+)*\.?\s+/, '');
      const titleMode = title.match(/^(dark|light|深色|淺色)(\s*(mode|theme|模式|主題))?$/i);
      sections.push({
        level,
        mode: titleMode ? modeWord(titleMode[1]) : parent.mode,
        palette: parent.palette || /colou?r|palette|色彩|配色|色票/i.test(title),
        diagnostic: parent.diagnostic || (result.exported && /^(color usage|role comparison)$/i.test(title)),
      });
      if (found.length) skip(index, 'context');
      continue;
    }
    if (!found.length) {
      const field = trimmed.match(/^[-*+]\s+(?:mode|theme)\s*:\s*(\S+)$/i);
      if (field && modeWord(field[1])) current.mode = modeWord(field[1]);
      if (!trimmed.includes('|')) table = undefined;
      else if (!table) {
        // 表頭在分隔列之前，外側管線可有可無；分隔列須含管線且欄數與表頭相同，
        // 避免把含管線的普通敘述當成表格。只有找到色值欄位的表格才算色表。
        const separator = lines[index + 1]?.trim() ?? '';
        if (!separator.includes('|')) continue;
        const markers = tableCells(separator);
        const headers = tableCells(trimmed).map((cell) => cell.toLowerCase());
        if (markers.length === headers.length && markers.every(marker => /^:?-+:?$/.test(marker))) {
          const column = (pattern: RegExp) => headers.findIndex((cell) => pattern.test(cell));
          const hex = column(/^(hex|srgb|colou?r|value|色值|色碼)$/);
          if (hex >= 0) {
            const name = column(/^(role|name|token|角色|名稱)$/);
            table = { hex, name: name >= 0 ? name : hex === 0 ? 1 : 0, mode: column(/^(mode|theme|模式)$/) };
            index += 1;
          }
        }
      }
      continue;
    }
    if (/<\/?[a-z][^>]*>/i.test(line)) {
      skip(index, 'html');
      continue;
    }
    if (current.diagnostic) {
      skip(index, 'diagnostic');
      continue;
    }
    if (table && !trimmed.includes('|')) table = undefined;
    if (table) {
      const cells = tableCells(trimmed).map((cell) => cell.replace(/^`|`$/g, ''));
      const hex = cells[table.hex] ?? '';
      if (!sixDigit.test(hex)) {
        skip(index, 'format');
        continue;
      }
      // 底線可能是原名的一部分（如 brand_primary），只去掉強調與程式碼標記。
      const name = (cells[table.name] ?? '').replace(/[*`]/g, '').trim().slice(0, 80) || hex;
      // Mode 欄有值就以它為準，無法辨識時保留未知交給使用者決定；只有空白才沿用標題模式。
      const cell = table.mode >= 0 ? (cells[table.mode] ?? '').trim() : '';
      const mode = cell ? modeWord(cell) : current.mode;
      const role = suggestDesignRole(name);
      colors.push({ line: index + 1, name, hex: hex.toLowerCase(), ...(role && { role }), ...(mode && { mode }), source: 'table' });
      continue;
    }
    const item = trimmed.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (!item || !current.palette) {
      skip(index, 'context');
      continue;
    }
    if (found.length > 1) {
      skip(index, 'several');
      continue;
    }
    // 走到這裡時本行恰好一個色值。
    const hex = found[0]!;
    if (!sixDigit.test(hex)) {
      skip(index, 'format');
      continue;
    }
    const name = listName(item[1]!, hex);
    const role = suggestDesignRole(name);
    colors.push({ line: index + 1, name, hex: hex.toLowerCase(), ...(role && { role }), ...(current.mode && { mode: current.mode }), source: 'list' });
  }
  if (colors.length === 0) throw new DesignMarkdownError('no-colors', 'No opaque #RRGGBB colors were found in a supported format.');
  return result;
}
