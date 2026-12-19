import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { checkDesignColors, contrastRatio, explore, exploreThemes } from '../../packages/color-engine/src/index.ts';
import { renderDesign, renderPairDesign } from '../../packages/palette-export/src/index.ts';
import { tokenRoles } from '../../packages/palette-schema/src/index.ts';
import type { ThemePair } from '../../packages/palette-schema/src/index.ts';
import { DesignMarkdownError, designMarkdownLimit, readDesignMarkdown } from '../../packages/palette-schema/src/design-markdown.ts';

const fixture = (name: string) => readFile(new URL(`../fixtures/design-markdown/${name}`, import.meta.url));
const bytes = (text: string) => new TextEncoder().encode(text);
const [dark] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
const pair = (exploreThemes({ schemaVersion: 1, mode: 'both', pairing: 'paired', seed: '20261205', count: 1 }) as { pairs: ThemePair[] }).pairs[0];

// 以錯誤原因與行號比對，訊息文字可調整而不影響契約。
function failure(input: Uint8Array) {
  try {
    readDesignMarkdown(input);
  } catch (error) {
    expect(error).toBeInstanceOf(DesignMarkdownError);
    return { reason: (error as DesignMarkdownError).reason, line: (error as DesignMarkdownError).line };
  }
  throw new Error('expected the document to be rejected');
}

describe('DESIGN.md 前置色彩欄位', () => {
  it('依原行號列出 colors 欄位、建議角色與出處；其他前置欄位不解讀', async () => {
    const document = readDesignMarkdown(await fixture('front-matter.md'));
    expect(document.source).toBe('Night Ledger brand guide');
    expect(document.license).toBe('CC-BY-4.0');
    expect(document.exported).toBe(false);
    expect(document.colors.filter(({ source }) => source === 'front-matter').map(({ line, name, hex, role, mode }) => [line, name, hex, role, mode])).toEqual([
      [8, 'primary', '#6b5bd6', 'accent', undefined],
      [9, 'on-primary', '#ffffff', 'onAccent', undefined],
      [10, 'primary-hover', '#8577ea', 'accentHover', undefined],
      [11, 'ink', '#f2f3f4', 'text', undefined],
      [12, 'ink-muted', '#c4c8d0', 'textMuted', undefined],
      [13, 'canvas', '#050506', 'background', undefined],
      [14, 'surface-1', '#101113', 'surface', undefined],
      [15, 'hairline', '#24262b', 'borderSubtle', undefined],
      [16, 'inverse-ink', '#ffffff', undefined, undefined],
    ]);
    // 本文「Colors」段的條列仍會讀取，與前置欄位同值同角色時各自保留。
    expect(document.colors.at(-1)).toMatchObject({ line: 33, name: 'Primary', hex: '#6b5bd6', role: 'accent', source: 'list' });
    expect(document.skipped.map(({ line, reason }) => [line, reason])).toEqual([
      [4, 'context'], [17, 'format'], [18, 'format'], [29, 'context'],
    ]);
  });

  it('前置欄位 mode 明確標示時套用到前置色彩', () => {
    const document = readDesignMarkdown(bytes('---\nmode: light\ncolors:\n  canvas: "#fafafa"\n---\n'));
    expect(document.colors).toEqual([{ line: 4, name: 'canvas', hex: '#fafafa', role: 'background', mode: 'light', source: 'front-matter' }]);
  });
});

describe('DESIGN.md 條列', () => {
  it('只讀色彩段落中單一六位 HEX 的條列，同色多名各自保留', async () => {
    const document = readDesignMarkdown(await fixture('list.md'));
    expect(document.source).toBeUndefined();
    expect(document.colors.map(({ line, name, hex, mode, source }) => [line, name, hex, mode, source])).toEqual([
      [12, 'Harbor Green', '#1fd660', undefined, 'list'],
      [13, 'Near Black', '#121212', undefined, 'list'],
      [14, 'Dark Surface', '#181818', undefined, 'list'],
      [18, 'White', '#ffffff', undefined, 'list'],
      [19, 'Silver', '#b3b3b3', undefined, 'list'],
      [20, 'Separator', '#b3b3b3', undefined, 'list'],
    ]);
    expect(document.skipped.map(({ line, reason }) => [line, reason])).toEqual([
      [5, 'context'], [6, 'context'], [21, 'format'], [22, 'several'], [24, 'context'], [27, 'code'], [30, 'html'], [34, 'context'],
    ]);
    expect(document.skipped[0].excerpt).toBe('- Charcoal layers (`#121212`, `#181818`) let artwork lead.');
  });
});

describe('DESIGN.md 色表與程式碼', () => {
  const pick = (text: string) => readDesignMarkdown(bytes(text)).colors.map(({ name, hex, role, mode }) => [name, hex, role, mode]);

  it('有無外側管線的同一份色表結果相同，底線原名保留', () => {
    const rows = [['Role', 'HEX'], ['---', '---'], ['brand_primary', '#6b5bd6'], ['canvas', '#050506'], ['**ink**', '`#f2f3f4`']];
    const piped = rows.map((cells) => `| ${cells.join(' | ')} |`).join('\n');
    const bare = rows.map((cells) => cells.join(' | ')).join('\n');
    const expected = [['brand_primary', '#6b5bd6', undefined, undefined], ['canvas', '#050506', 'background', undefined], ['ink', '#f2f3f4', 'text', undefined]];
    expect(pick(`## Notes\n\n${piped}\n`)).toEqual(expected);
    expect(pick(`## Notes\n\n${bare}\n`)).toEqual(expected);
  });

  it('含管線的普通敘述與缺分隔列的文字不當成色表', () => {
    const text = '## Colors\n\nUse Role | HEX to describe #123456 colors.\nInk | #101010\n\n- Ink (`#101010`)\n';
    const document = readDesignMarkdown(bytes(text));
    expect(document.colors.map(({ line, source }) => [line, source])).toEqual([[6, 'list']]);
    expect(document.skipped.map(({ line, reason }) => [line, reason])).toEqual([[3, 'context'], [4, 'context']]);
  });

  it('色彩段落中空行後的四空格縮排程式碼列為略過，正常條列照常匯入', () => {
    const text = [
      '## Colors', '',
      'CSS example:', '',
      '    --ink: #ff0000;', '    --canvas: #00ff00;', '',
      '- Ink (`#101010`)', '- Canvas (`#050506`)', '',
      // 段落的延續行即使縮排也不是程式碼；列表項目後的縮排屬於該項目，巢狀條列照常讀取。
      'Paragraph line', '    continues with #0000ff here', '',
      '- Item with continuation', '',
      '    - Nested accent (`#6b5bd6`)', '',
    ].join('\n');
    const document = readDesignMarkdown(bytes(text));
    expect(document.colors.map(({ line, hex }) => [line, hex])).toEqual([[8, '#101010'], [9, '#050506'], [16, '#6b5bd6']]);
    expect(document.skipped.map(({ line, reason }) => [line, reason])).toEqual([[5, 'code'], [6, 'code'], [12, 'context']]);
  });
});

describe('第三期匯出回讀', () => {
  it('單模式匯出依 Mode 欄位讀回全部角色，用途說明視為診斷不重複讀取', () => {
    const text = renderDesign(dark);
    const lines = text.split('\n');
    const document = readDesignMarkdown(bytes(text));
    expect(document.exported).toBe(true);
    expect(document.colors).toEqual(tokenRoles.map((role) => ({
      line: lines.indexOf(`| ${role} | ${dark.tokens[role].hex} | ${dark.tokens[role].oklch} |`) + 1,
      name: role, hex: dark.tokens[role].hex, role, mode: 'dark', source: 'table',
    })));
    expect(document.skipped.length).toBeGreaterThan(0);
    expect(document.skipped.every(({ reason }) => reason === 'diagnostic')).toBe(true);
    // 同一個 HEX 對應多個角色時不合併。
    const black = document.colors.filter(({ hex }) => hex === '#000000').map(({ role }) => role);
    expect(black).toEqual(tokenRoles.filter((role) => dark.tokens[role].hex === '#000000'));
    expect(black.length).toBeGreaterThan(1);
  });

  it('雙模式匯出依模式標題分開兩張色表，角色對照段落不讀取', () => {
    const document = readDesignMarkdown(bytes(renderPairDesign(pair)));
    for (const mode of ['dark', 'light'] as const) {
      expect(document.colors.filter((color) => color.mode === mode).map(({ role, hex }) => [role, hex]))
        .toEqual(tokenRoles.map((role) => [role, pair[mode].tokens[role].hex]));
    }
    expect(document.colors).toHaveLength(tokenRoles.length * 2);
    expect(document.skipped.some(({ excerpt }) => excerpt.startsWith('- `accent`: dark'))).toBe(true);
  });
});

describe('受限解析邊界', () => {
  it('大小上限含 256 KiB 本身，超過一位元組即拒絕且不解碼', () => {
    const head = '## Colors\n\n- Ink (`#101010`)\n\n';
    const exact = bytes(head + 'x'.repeat(designMarkdownLimit - head.length));
    expect(exact.length).toBe(designMarkdownLimit);
    expect(readDesignMarkdown(exact).colors).toHaveLength(1);
    expect(failure(bytes(head + 'x'.repeat(designMarkdownLimit - head.length + 1)))).toEqual({ reason: 'too-large', line: undefined });
  });

  it('無效 UTF-8 拒絕，開頭的 BOM 可接受', () => {
    expect(failure(new Uint8Array([0x23, 0x20, 0xff, 0xfe, 0x0a]))).toEqual({ reason: 'encoding', line: undefined });
    expect(readDesignMarkdown(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('---\ncolors:\n  ink: "#111111"\n---\n')])).colors[0].line).toBe(3);
  });

  it.each([
    ['mode 尾隨文字', '---\nmode: "dark"oops"\ncolors:\n  ink: "#111111"\n---', 2],
    ['source 尾隨文字', '---\nsource: "broken"text"\ncolors:\n  ink: "#111111"\n---', 2],
    ['license 尾隨文字', "---\nlicense: 'MIT'oops'\ncolors:\n  ink: '#111111'\n---", 2],
    ['colors 尾隨文字', '---\ncolors:\n  ink: "#111111"\n  primary: "#abcdef"oops"\n---', 4],
    ['未結束', '---\ncolors:\n  ink: "#111111"\n', 1],
    ['標籤', '---\ncolors:\n  ink: !!str "#111111"\n---\n', 3],
    ['別名', '---\ncolors:\n  base: &ink "#111111"\n  text: *ink\n---\n', 3],
    ['巢狀', '---\ncolors:\n  dark:\n    canvas: "#111111"\n---\n', 3],
    ['序列', '---\ncolors:\n  - "#111111"\n---\n', 3],
    ['定位字元', '---\ncolors:\n\tink: "#111111"\n---\n', 3],
    ['頂層非鍵值', '---\n- colors\n---\n', 2],
    ['流式物件', '---\ncolors: { ink: "#111111" }\n---\n', 2],
    ['重複 mode', '---\nmode: dark\ncolors:\n  ink: "#111111"\nmode: light\n---\n', 5],
    ['mode 引號未閉合', '---\nmode: "dark\ncolors:\n  ink: "#111111"\n---\n', 2],
    ['source 引號未閉合', '---\nsource: \'Brand guide\ncolors:\n  ink: "#111111"\n---\n', 2],
    ['license 引號未閉合', '---\nlicense: "MIT\ncolors:\n  ink: "#111111"\n---\n', 2],
    ['colors 純量', '---\ncolors: "#111111"\n---\n', 2],
  ])('損壞或超出文法的前置區塊（%s）指出行號', (_, text, line) => {
    expect(failure(bytes(text))).toEqual({ reason: 'front-matter', line });
  });

  it('前置純量保留合法跳脫引號及引號內的井號', () => {
    const doc = readDesignMarkdown(bytes(`---
mode: dark
source: "Guide \\"A\\" #1" # note
license: 'It''s MIT'
colors:
  primary: '#abcdef' # note
---`));
    expect(doc).toMatchObject({ source: 'Guide "A" #1', license: "It's MIT", colors: [{ mode: 'dark', hex: '#abcdef' }] });
  });

  it.each(['```', '~~~'])('圍欄 %s 只在合法結尾後恢復解析', (fence) => {
    const doc = readDesignMarkdown(bytes(['# Colors', fence + 'markdown', fence + 'more', '- primary: #111111',
      fence.slice(1), '- text: #222222', '    ' + fence, '- surface: #333333', '   ' + fence + fence[0] + '  ', '- text: #abcdef'].join('\n')));
    expect(doc.colors.map(c => c.line)).toEqual([10]);
    expect(doc.skipped.map(c => [c.line, c.reason])).toEqual([[4, 'code'], [6, 'code'], [8, 'code']]);
  });

  it('清單內的圍欄縮排以清單內容為基準', () => {
    const doc = readDesignMarkdown(bytes('# Colors\n- primary: #111111\n\n    ~~~\n    - text: #999999\n    ~~~\n- text: #222222'));
    expect(doc.colors.map(c => c.hex)).toEqual(['#111111', '#222222']);
  });

  it('程式碼圍欄中斷色表，後續敘述不沿用欄位', () => {
    const doc = readDesignMarkdown(bytes('Role | HEX\n- | -\nbrand | #123456\n~~~\nexample\n~~~\nNote | #999999'));
    expect(doc.colors.map(c => c.hex)).toEqual(['#123456']);
  });

  it.each(['', '|'])('外管線「%s」與短對齊分隔列、奇偶跳脫', (pipe) => {
    const rows = ['Role | HEX', ':- | -:', 'brand \\| primary | #112233', 'name\\\\|#445566'];
    const doc = readDesignMarkdown(bytes(['# Dark', ...rows.map(row => pipe + row + pipe), '', 'Label | #777777'].join('\n')));
    expect(doc.colors).toMatchObject([
      { name: 'brand | primary', mode: 'dark', line: 4, hex: '#112233' },
      { name: 'name\\', mode: 'dark', line: 5, hex: '#445566' },
    ]);
  });

  it('其他前置欄位的空值與損壞純量分開處理：缺值不報錯，未解讀的鍵仍只略過', () => {
    const document = readDesignMarkdown(bytes('---\nsource:\nlicense: ""\ntitle: "unclosed\ncolors:\n  ink: "#111111"\n---\n'));
    expect(document.source).toBeUndefined();
    expect(document.license).toBeUndefined();
    expect(document.colors).toHaveLength(1);
  });

  it('明列無法辨識的模式時不沿用標題模式，原名 constructor 等不預填角色', () => {
    const text = [
      '## Dark', '',
      '| Role | HEX | Mode |', '| --- | --- | --- |',
      '| canvas | #111111 | unknown |',
      '| ink | #eeeeee | |',
      '| constructor | #222222 | dark |',
      '| toString | #333333 | dark |',
      '| __proto__ | #444444 | dark |',
      '| canvas | #121212 | dark |',
      '',
    ].join('\n');
    const document = readDesignMarkdown(bytes(text));
    expect(document.colors.map(({ line, name, hex, mode, role }) => [line, name, hex, mode, role])).toEqual([
      [5, 'canvas', '#111111', undefined, 'background'],
      [6, 'ink', '#eeeeee', 'dark', 'text'],
      [7, 'constructor', '#222222', 'dark', undefined],
      [8, 'toString', '#333333', 'dark', undefined],
      [9, '__proto__', '#444444', 'dark', undefined],
      [10, 'canvas', '#121212', 'dark', 'background'],
    ]);
    for (const color of document.colors) expect(color.role === undefined || tokenRoles.includes(color.role)).toBe(true);
    // 同模式同角色的不同色值各自保留，交由介面標示衝突，不以後者覆蓋前者。
    expect(document.colors.filter(({ role, mode }) => role === 'background' && mode === 'dark').map(({ hex }) => hex)).toEqual(['#121212']);
    expect(document.colors.filter(({ role }) => role === 'background')).toHaveLength(2);
  });

  it('同模式同角色的不同色值各自保留，不互相覆蓋', () => {
    const document = readDesignMarkdown(bytes('## Dark\n\n### Colors\n\n- Canvas (`#111111`)\n- Background (`#121212`)\n'));
    expect(document.colors.map(({ hex, role, mode }) => [hex, role, mode])).toEqual([['#111111', 'background', 'dark'], ['#121212', 'background', 'dark']]);
  });

  it('非六位色碼、HTML 與腳本都不算可用色；全數不可用時拒絕', () => {
    const text = [
      '## Colors', '',
      '- Short (`#fff`)', '- Alpha (`#ffffff80`)',
      '<script>', "document.body.style.background = '#ff0000';", '</script>',
      '<div style="color:#00ff00">', '- Hidden (`#0000ff`)', '</div>',
      '- Entity &#123456; only', '',
    ].join('\n');
    expect(failure(bytes(text))).toEqual({ reason: 'no-colors', line: undefined });
    expect(failure(bytes(''))).toEqual({ reason: 'no-colors', line: undefined });
  });

  it('HTML 區塊與腳本行列為略過，不影響其後的條列', () => {
    const text = '## Colors\n\n<script>\nconst c = "#ff0000";\n</script>\n\n<!-- #00ff00\n-->\n- Ink (`#101010`)\n';
    const document = readDesignMarkdown(bytes(text));
    expect(document.colors.map(({ line, hex }) => [line, hex])).toEqual([[9, '#101010']]);
    expect(document.skipped.map(({ line, reason }) => [line, reason])).toEqual([[4, 'html'], [7, 'html']]);
  });
});

describe('原色色對檢查', () => {
  const key = ({ foreground, background }: { foreground: string; background: string }) => `${foreground}/${background}`;

  it('只檢查兩端都已映射的色對，缺少的底色列為未驗證', () => {
    const check = checkDesignColors({ text: '#f2f3f4', surface: '#101113' });
    expect(check.checked.map(key)).toEqual(['text/surface']);
    expect(check.checked[0]).toMatchObject({ required: 4.5, pass: true, ratio: contrastRatio('#f2f3f4', '#101113') });
    // text 也須在 background、surfaceRaised、surfaceHover 上檢查，缺底色時只能標為未驗證。
    expect(check.unverified.filter(({ foreground }) => foreground === 'text').map(({ background, missing }) => [background, missing]))
      .toEqual([['background', ['background']], ['surfaceRaised', ['surfaceRaised']], ['surfaceHover', ['surfaceHover']]]);
    expect(check.status).toBe('partial');
  });

  it('有按鈕底色與文字色但缺 hover、active 時，只報告預設狀態', () => {
    const check = checkDesignColors({ accent: '#6b5bd6', onAccent: '#ffffff' });
    expect(check.checked.map(key)).toEqual(['onAccent/accent']);
    expect(check.unverified.map(key)).toEqual(expect.arrayContaining(['onAccent/accentHover', 'onAccent/accentActive', 'accent/surface']));
    expect(check.unverified.find(({ background }) => background === 'accentHover')!.missing).toEqual(['accentHover']);
    expect(check.status).toBe('partial');
  });

  it('未通過與未驗證分開報告；門檻為 0 的裝飾色對不列入', () => {
    const check = checkDesignColors({ text: '#777777', background: '#888888', borderSubtle: '#999999' });
    expect(check.checked.map(key)).toEqual(['text/background']);
    expect(check.checked[0].pass).toBe(false);
    expect(check.unverified.some(({ foreground }) => foreground === 'borderSubtle')).toBe(false);
    expect(check.status).toBe('fail');
  });

  it('全部必要色對都有值且通過時才是 pass', () => {
    expect(checkDesignColors(Object.fromEntries(tokenRoles.map((role) => [role, dark.tokens[role].hex]))).status).toBe('pass');
    expect(checkDesignColors({})).toEqual({ checked: [], unverified: [], status: 'partial' });
  });
});
