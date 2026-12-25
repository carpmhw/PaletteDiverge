import { afterEach, describe, expect, test, vi } from 'vitest';
import { ProjectCssError, projectCssLimit, readProjectCss } from '../../packages/palette-schema/src/project-css.ts';

const read = (css: string) => readProjectCss(new TextEncoder().encode(css));
const failure = (input: Uint8Array): ProjectCssError => {
  try {
    readProjectCss(input);
  } catch (error) {
    if (error instanceof ProjectCssError) return error;
    throw error;
  }
  throw new Error('expected ProjectCssError');
};
// 只留位置與結果，方便一次核對多列。
const brief = (css: string) => read(css).entries.map(({ line, scope, name, hex }) => [line, scope, name, hex]);
const skips = (css: string) => read(css).skipped.map(({ line, reason, name }) => [line, reason, name]);
const ok = ':root{--ok:#010203}\n';

afterEach(() => vi.unstubAllGlobals());

describe('輸入限制', () => {
  test('剛好 256 KiB 可讀，多一個位元組即拒絕', () => {
    const css = new TextEncoder().encode(ok.padEnd(projectCssLimit, ' '));
    expect(projectCssLimit).toBe(256 * 1024);
    expect(readProjectCss(css).entries).toHaveLength(1);
    expect(failure(new Uint8Array([...css, 32])).reason).toBe('too-large');
  });

  test('非 UTF-8 拒絕；BOM 與非 ASCII 名稱可讀', () => {
    expect(failure(new Uint8Array([0x3a, 0xff, 0xfe])).reason).toBe('encoding');
    expect(brief('\ufeff:root{--主色:#ABCDEF}')).toEqual([[1, ':root', '--主色', '#abcdef']]);
  });

  test('沒有支援的色值時拒絕，並附上略過原因', () => {
    const error = failure(new TextEncoder().encode(':root {\n  --bg: oklch(0.2 0 0);\n}'));
    expect(error.reason).toBe('no-colors');
    expect(error.skipped).toMatchObject([{ line: 2, reason: 'function', name: '--bg' }]);
    expect(failure(new Uint8Array()).reason).toBe('no-colors');
  });
});

describe('語法切分與行號', () => {
  test('支援的選擇器標出模式，:root 的模式留待確認', () => {
    const css = [
      ':root { --a: #111111; }', '.dark { --a: #222222; }', '[data-theme="dark"] { --a: #333333; }', "[data-theme='light'] { --a: #444444; }",
      '[data-theme=light] { --a: #555555; }', ':root.dark { --a: #666666; }', ':root[data-theme="dark"] { --a: #777777; }', ':root[data-theme="light"] { --a: #888888; }',
    ].join('\n');
    expect(read(css).entries.map(({ line, scope, mode }) => [line, scope, mode])).toEqual([
      [1, ':root', undefined], [2, '.dark', 'dark'], [3, '[data-theme="dark"]', 'dark'], [4, '[data-theme="light"]', 'light'],
      [5, '[data-theme="light"]', 'light'], [6, ':root.dark', 'dark'], [7, ':root[data-theme="dark"]', 'dark'], [8, ':root[data-theme="light"]', 'light'],
    ]);
  });

  test('註解、字串、url 與跳脫字元內的括號和分號不影響切分', () => {
    const css = `/* :root { --no: #000000; } */
:root {
  --quote: "} ; --no: #000000; /* ";
  --image: url(data:image/svg+xml;utf8,<svg>{};</svg>);
  --a: /* 說明 } */ #112233; /* --no: #000000; */
  --b: #445566
}`;
    expect(brief(css)).toEqual([[5, ':root', '--a', '#112233'], [6, ':root', '--b', '#445566']]);
    expect(skips(css)).toEqual([[3, 'value', '--quote'], [4, 'external', '--image']]);
    expect(brief(':root{--x: a\\;b; --a:#112233}')).toEqual([[1, ':root', '--a', '#112233']]);
  });

  test('CRLF、CR 與換頁都算一次換行，欄位從 1 起算', () => {
    expect(read(':root {\r\n  --a: #111111;\r  --b: #222222;\f--c: #333333;\n}').entries.map(({ line, column }) => [line, column]))
      .toEqual([[2, 3], [3, 3], [4, 1]]);
  });

  test('值內的大括號與未關閉的區塊不會吃掉後續宣告；未關閉處標出行號', () => {
    expect(brief(':root { --set: { color: #000000; }; --a: #112233; }')).toEqual([[1, ':root', '--a', '#112233']]);
    expect(brief(':root {\n --a: #112233')).toEqual([[2, ':root', '--a', '#112233']]);
    expect(skips(':root {\n --a: #112233')).toEqual([[1, 'syntax', undefined]]);
    expect(skips(`${ok}/* 未關閉`)).toEqual([[2, 'syntax', undefined]]);
    expect(skips(`${ok}:root{--b: "abc\n; --c: #111111}`)).toContainEqual([2, 'syntax', undefined]);
    expect(skips(`${ok}}`)).toEqual([[2, 'syntax', undefined]]);
  });

  test('選擇器清單逐一套用；不支援的部分另外列出，函式與字串內的逗號不拆', () => {
    expect(brief(':root, [data-theme="light"], :root { --a: #112233; }')).toEqual([
      [1, ':root', '--a', '#112233'], [1, '[data-theme="light"]', '--a', '#112233']]);
    expect(brief(`:root, .card { --a: #112233; }`)).toHaveLength(1);
    expect(skips(':root, .card { --a: #112233; }')).toEqual([[1, 'selector', undefined]]);
    for (const selector of [':is(.x, .dark, .y)', '[title="x, .dark, y"]', '.dark .card', ':root .dark', '.light', '.Dark']) {
      expect(skips(`${ok}${selector} { --a: #112233; }`), selector).toEqual([[2, 'selector', '--a']]);
    }
  });

  test('清單有空成員或無效偽類時排除整條規則，標出選擇器與宣告的位置，後續規則不受影響', () => {
    for (const selector of ['.dark,', ',.dark', '.dark,,:root', '.dark, /* 空 */ ,:root', ',', '.dark, :unknown', '.dark, ::unknown', '.dark:unknown', '.dark, .card:nth-child', '.dark, .a:hover:first']) {
      const css = `${ok}${selector} {\n  --text:#ffffff;\n}\n.dark{--background:#000000;--copy:var(--text)}`;
      expect(brief(css), selector).toEqual([[1, ':root', '--ok', '#010203'], [5, '.dark', '--background', '#000000']]);
      // 規則已失效，引用它的變數等於未定義，而不是定義在其他作用域。
      expect(skips(css), selector).toEqual([[2, 'syntax', undefined], [3, 'syntax', '--text'], [5, 'undefined', '--copy']]);
    }
    expect(skips(`${ok}{--a:#112233}`)).toEqual([[2, 'syntax', undefined], [2, 'syntax', '--a']]);
    expect(read(`${ok}.dark,\n:unknown{--a:#112233}`).skipped[0]).toMatchObject({ line: 2, column: 1, excerpt: '.dark, :unknown' });
    expect(failure(new TextEncoder().encode('.dark, {--text:#ffffff}')).skipped.map(({ reason }) => reason)).toEqual(['syntax', 'syntax']);
  });

  test('合法但不支援的成員只略過自己，保留清單中支援的作用域', () => {
    for (const other of ['.card', 'section > a', '.a ~ .b + #c', '*', '*|a', '&.x', '[title="a, b"]', "[title='}, :unknown' i]", '[data-x]', '[lang|=en]', '.sm\\:x', '.\\32 xl\\:x', '.a\\,b',
      ':host', '.a:HOVER::before', '.a:before', 'input:user-invalid', '::-webkit-scrollbar', '::selection', 'video:buffering', ':volume-locked', ':active-view-transition', '.主題', '.--x', '/* a, b */ .a /* :unknown */']) {
      expect(brief(`:root, ${other} {--a:#112233}`), other).toEqual([[1, ':root', '--a', '#112233']]);
      expect(skips(`:root, ${other} {--a:#112233}`), other).toEqual([[1, 'selector', undefined]]);
    }
  });

  test('無法可靠判定的選擇器保守略過整條規則，但不說成語法錯誤', () => {
    for (const other of ['.1x', '#1', '.a >', '> .a', 'a||b', '[x=1]', '::before .x', '50%', '::-moz-selection', ':--custom', ':is(.a, .b)', ':unknown(.a, .b)', '#b/**/*', '.a /* , */ .b',
      '::checkmark', 'select::picker-icon', ':target-current', ':past', ':heading', '::spelling-error', ':-webkit-full-screen', '[x=a s]', ':\\68over']) {
      expect(brief(`${ok}.dark, ${other} {--a:#112233}`), other).toHaveLength(1);
      expect(skips(`${ok}.dark, ${other} {--a:#112233}`), other).toEqual([[2, 'selector', '--a']]);
    }
    // 函式內的逗號不拆；函式外的空成員仍判為無效。
    expect(skips(`${ok}.dark, :is(.a, .b), {--a:#112233}`)).toEqual([[2, 'syntax', undefined], [2, 'syntax', '--a']]);
  });

  test('大量跳脫、引號與逗號的選擇器以線性時間處理', () => {
    const started = performance.now();
    for (const selector of [`.${'\\abcdef'.repeat(30_000)}!`, `[x${' '.repeat(200_000)}!]`, '.a,'.repeat(80_000), `[${'"'.repeat(100_001)}]`, `.${'a'.repeat(200_000)}!`, '.a '.repeat(80_000), ':hover'.repeat(40_000)]) {
      expect(brief(`${ok}.dark,${selector}{--a:#112233}`).length).toBeGreaterThan(0);
    }
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  test('條件規則、巢狀規則與一般屬性只回報，不當成變數', () => {
    const css = `${ok}@media (prefers-color-scheme: dark) {
  :root { --a: #112233; }
}
:root {
  .card { --b: #112233; }
  color: #445566;
  margin: 0;
  background: url(#abcdef);
  --c: #778899;
}`;
    expect(brief(css)).toEqual([[1, ':root', '--ok', '#010203'], [10, ':root', '--c', '#778899']]);
    expect(skips(css)).toEqual([[3, 'at-rule', '--a'], [6, 'selector', '--b'], [7, 'property', 'color']]);
  });

  test('頂層多出的分號或右括號會讓瀏覽器丟棄下一條規則，不列為有效顏色', () => {
    for (const stray of [';', 'foo;', ';;']) {
      expect(brief(`${ok}${stray}.dark{--a:#112233}\n.dark{--b:#445566}`), stray).toEqual([[1, ':root', '--ok', '#010203'], [3, '.dark', '--b', '#445566']]);
      expect(skips(`${ok}${stray}.dark{--a:#112233}`), stray).toEqual([[2, 'selector', '--a']]);
      expect(skips(`${ok}${stray}@media print{:root{--a:#112233}}`), stray).toEqual([[2, 'selector', '--a']]);
    }
    expect(skips(`${ok}}.dark{--a:#112233}`)).toEqual([[2, 'syntax', undefined], [2, 'selector', '--a']]);
    // 檔尾只剩分號時沒有規則受影響。
    expect(skips(`${ok};`)).toEqual([]);
    expect(brief(`@charset "utf-8";${ok}`)).toHaveLength(1);
  });

  test('只有 CSS 定義的空白會被略去；全形空白與 NBSP 會讓色值與選擇器失效', () => {
    for (const space of ['\u3000', '\u00a0', '\v']) {
      expect(skips(`${ok}:root{--a:${space}#112233}`), JSON.stringify(space)).toEqual([[2, 'format', '--a']]);
      expect(skips(`${ok}${space}.dark{--a:#112233}`), JSON.stringify(space)).toEqual([[2, 'selector', '--a']]);
    }
    expect(brief(':root{--a:\t\f\r\n #112233 \t}')).toHaveLength(1);
  });

  test('一般屬性只在名稱合法時附上，不把原文或控制字元帶進名稱', () => {
    expect(skips(`${ok}:root{\u001bc\u001b[31m]color\nFAKE 0 of 9 failed:#445566;-webkit-text-fill-color:#445566}`)).toEqual([[2, 'property', undefined], [3, 'property', '-webkit-text-fill-color']]);
  });

  test('長串空白以線性時間處理', () => {
    const gap = ' '.repeat(250_000);
    expect(skips(`${ok}:root{--a:x${gap}y;--b:#112233${' '.repeat(100)}! important}`)).toEqual([[2, 'value', '--a']]);
    expect(skips(`${ok}:root{--a:var(${gap}y z)}`)).toEqual([[2, 'function', '--a']]);
  });

  test('大量頂層分號與空白不會變成平方時間', () => {
    const started = performance.now();
    expect(brief(`${ok}${' '.repeat(120_000)}${';'.repeat(120_000)}`)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test('深層巢狀括號與大量未關閉字元不會溢位', () => {
    expect(brief(`${ok}:root{--a:${'('.repeat(200_000)}`)).toHaveLength(1);
    expect(brief(`${ok}${'a{'.repeat(100_000)}`)).toHaveLength(1);
  });
});

describe('色值與引用', () => {
  test('支援 6／8 位 HEX，完全不透明的 8 位正規化；其他寫法標明原因', () => {
    const css = ':root{\n--a:#ABCDEF;\n--b:#ABCDEFFF;\n--c:#abcdef80;\n--d:#112233 !important;\n--e:#abc;\n--f:rgb(1 2 3);\n--g:calc(1px + 2px);\n--h:red;\n--i:#112233 #445566;\n--j:;\n--k:var(--a, #000000);\n--l:url("x.css")\n}';
    expect(read(css).entries.map(({ name, value, hex }) => [name, value, hex])).toEqual([
      ['--a', '#ABCDEF', '#abcdef'], ['--b', '#ABCDEFFF', '#abcdef'], ['--c', '#abcdef80', '#abcdef80'], ['--d', '#112233 !important', '#112233']]);
    expect(skips(css)).toEqual([[6, 'format', '--e'], [7, 'function', '--f'], [8, 'function', '--g'], [9, 'value', '--h'], [10, 'format', '--i'],
      [11, 'value', '--j'], [12, 'function', '--k'], [13, 'external', '--l']]);
  });

  test('同作用域的單純引用可跨規則與先後順序解析，保留引用名稱', () => {
    const { entries } = read(':root{--a:var( --b )}\n:root{--b:var(--c)}\n:root{--c:#112233}');
    expect(entries.map(({ name, hex, reference }) => [name, hex, reference])).toEqual([['--a', '#112233', '--b'], ['--b', '#112233', '--c'], ['--c', '#112233', undefined]]);
  });

  test('循環、跨作用域、未定義、歧義與指向不支援值的引用各有原因', () => {
    const css = `:root{
--a:var(--b);
--b:var(--a);
--self:var(--self);
--into:var(--a);
--missing:var(--none);
--x:#111111;
--x:#222222;
--which:var(--x);
--after:var(--which);
--rgb:rgb(1 2 3);
--dead:var(--rgb);
--same:#333333;
--same:#333333ff;
--fine:var(--same);
}
.dark{
--y:var(--x);
}`;
    expect(skips(css)).toEqual([[2, 'cycle', '--a'], [3, 'cycle', '--b'], [4, 'cycle', '--self'], [5, 'cycle', '--into'], [6, 'undefined', '--missing'],
      [9, 'ambiguous', '--which'], [10, 'ambiguous', '--after'], [11, 'function', '--rgb'], [12, 'unresolved', '--dead'], [18, 'cross-scope', '--y']]);
    expect(read(css).entries.map(({ line, name, hex, ambiguous }) => [line, name, hex, ambiguous])).toEqual([
      [7, '--x', '#111111', true], [8, '--x', '#222222', true], [13, '--same', '#333333', undefined], [14, '--same', '#333333', undefined], [15, '--fine', '#333333', undefined]]);
  });

  test('引用對象只定義在不支援的區塊時，標為其他作用域而不是未定義', () => {
    expect(skips(`${ok}:root{--b:var(--c)}\n@media print{:root{--c:#445566}}`)).toEqual([[2, 'cross-scope', '--b'], [3, 'at-rule', '--c']]);
  });

  test('一萬層引用鏈不會溢位', () => {
    const depth = 10_000;
    const css = `:root{${Array.from({ length: depth }, (_, index) => `--a${index}:var(--a${index + 1});`).join('')}--a${depth}:#112233}`;
    const { entries } = read(css);
    expect(entries).toHaveLength(depth + 1);
    expect(entries.every(({ hex }) => hex === '#112233')).toBe(true);
  });

  test('constructor、__proto__ 等名稱照一般變數處理，不合法名稱略過', () => {
    expect(brief(':root{--constructor:#112233;--__proto__:#445566}')).toHaveLength(2);
    expect(skips(`${ok}:root{--constructor:var(--toString);--a\\20 b:#112233}`)).toEqual([[2, 'undefined', '--constructor'], [2, 'syntax', undefined]]);
  });

  test('跳脫的名稱依 CSS 規則還原：終止空白、位數、大小寫與宣告位置', () => {
    for (const [source, name] of [['\\2d -primary', '--primary'], ['\\2D\\2d primary', '--primary'], ['\\00002dx-b', undefined], ['-\\-primary', '--primary'], ['--\\70rimary', '--primary'], ['--\\000070rimary', '--primary'],
      ['--\\70\trimary', '--primary'], ['--\\70\r\nrimary', '--primary'], ['--primar\\79 ', '--primary'], ['--\\50rimary', '--Primary'], ['--\\4e3b色', '--主色'], ['--\\0', '--\ufffd'], ['--\\p', '--p']] as const) {
      const css = `${ok}:root{\n  ${source}:#112233;}`;
      expect(read(css).entries.slice(1).map(({ line, column, name, hex }) => [line, column, name, hex]), source).toEqual(name ? [[3, 3, name, '#112233']] : []);
    }
    // 還原後含空白、冒號、控制字元等內容的名稱不列為變數，也不帶出原文。
    for (const source of ['--a\\20 b', '--a\\3a b', '--a\\:b', '--a\\1b b', '--a\\ b', '--a\\\nb']) expect(skips(`${ok}:root{${source}:#112233}`), source).toEqual([[2, 'syntax', undefined]]);
  });

  test('引用與宣告以還原後的名稱對應；註解與字串中的跳脫不算宣告', () => {
    const css = `:root{--b\\61se:#112233;--a:var( \\2d -base );--c:var(--b\\61 se)}\n.x::after{content:"\\2d -base:#445566;"}\n/* :root{\\2d -base:#445566} */`;
    expect(read(css).entries.map(({ name, hex, reference }) => [name, hex, reference])).toEqual([['--base', '#112233', undefined], ['--a', '#112233', '--base'], ['--c', '#112233', '--base']]);
    expect(read(css).skipped).toEqual([]);
    expect(brief(':root { \\2d -set: { color: #000000; }; --a: #112233; }')).toEqual([[1, ':root', '--a', '#112233']]);
  });

  test('大量跳脫字元的名稱以線性時間處理', () => {
    const started = performance.now();
    for (const css of [`:root{${'\\2d '.repeat(60_000)}:#112233}`, `:root{--a:var(${'\\2d '.repeat(60_000)})}`, `:root{${'\\2d -a:#112233;'.repeat(15_000)}}`,
      `:root{--${'\\61 '.repeat(30_000)}:${'{}'.repeat(60_000)}}`, `:root{${' '.repeat(120_000)}--a:${'{}'.repeat(60_000)}}`]) expect(brief(`${ok}${css}`).length).toBeGreaterThan(0);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  test('依名稱建議角色，猜不到時留空', () => {
    expect(read(':root{--color-text:#112233;--primary-hover:#112233;--mystery:#112233}').entries.map(({ role }) => role)).toEqual(['text', 'accentHover', undefined]);
  });
});

test('外部資源只列為略過，解析過程不發出任何請求', () => {
  const request = vi.fn(() => { throw new Error('network'); });
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket']) vi.stubGlobal(name, request);
  const css = '@import url("https://example.invalid/a.css");\n@import "b.css";\n:root{--a:#112233;--b:url(https://example.invalid/b.png);--c:image-set("c.png" 1x)}';
  expect(skips(css)).toEqual([[1, 'external', undefined], [2, 'external', undefined], [3, 'external', '--b'], [3, 'external', '--c']]);
  expect(request).not.toHaveBeenCalled();
});

test('摘錄截短並移除控制字元，避免干擾終端輸出', () => {
  const [skip] = read(`${ok}:root{--a:\u001b[31m${'x'.repeat(200)}}`).skipped;
  expect(skip.excerpt).not.toMatch(/\p{Cc}/u);
  expect(skip.excerpt.length).toBeLessThanOrEqual(80);
});
