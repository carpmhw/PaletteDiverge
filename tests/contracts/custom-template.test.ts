import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { explore, exploreThemes } from '../../packages/color-engine/src/index.ts';
import { exportMappedCss } from '../../packages/palette-export/src/index.ts';
import { ContractError } from '../../packages/palette-schema/src/index.ts';
import { parseCustomTemplate, renderPreview } from '../../packages/preview-components/src/index.ts';

const request = { schemaVersion: 1, mode: 'dark', seed: '20261205', count: 12 } as const;
const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;

// 取出每個 iframe 的 srcdoc 並還原屬性跳脫，得到 iframe 實際載入的文件。
const frames = (html: string) => [...html.matchAll(/<iframe [^>]*srcdoc="([^"]*)"/g)]
  .map(([, value]) => value.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));

const rejected = (html: string) => {
  try {
    parseCustomTemplate(html);
  } catch (error) {
    expect(error).toBeInstanceOf(ContractError);
    expect((error as ContractError).code).toBe('INVALID_INPUT');
    return (error as ContractError).message;
  }
  throw new Error('Template was accepted.');
};

test.each([
  ['<script', '<p>ok</p>\n<script>alert(1)</script>', '<p>ok</p>\n<SCRIPT>alert(1)</SCRIPT>'],
  ['event handler', '<p>ok</p>\n<button onclick="x()">Go</button>', '<p>ok</p>\n<img src="data:," ONERROR="x()">'],
  ['<link', '<p>ok</p>\n<link rel="stylesheet" href="a.css">', '<p>ok</p>\n<LINK rel="icon" href="a.ico">'],
  ['<iframe', '<p>ok</p>\n<iframe src="a.html"></iframe>', '<p>ok</p>\n<IFRAME></IFRAME>'],
  ['<object', '<p>ok</p>\n<object data="a.swf"></object>', '<p>ok</p>\n<OBJECT></OBJECT>'],
  ['<embed', '<p>ok</p>\n<embed src="a.swf">', '<p>ok</p>\n<EMBED>'],
  ['@import', '<p>ok</p>\n<style>@import "a.css";</style>', '<p>ok</p>\n<style>@IMPORT "a.css";</style>'],
  ['external src', '<p>ok</p>\n<img src="https://example.com/a.png">', '<p>ok</p>\n<IMG SRC="HTTP://example.com/a.png">'],
  ['external href', '<p>ok</p>\n<a href="//example.com/">x</a>', '<p>ok</p>\n<A HREF=\'HTTPS://example.com/\'>x</A>'],
  ['external url(', '<p>ok</p>\n<style>b { background: url(https://example.com/a.png); }</style>', '<p>ok</p>\n<style>b { background: URL( "//example.com/a.png"); }</style>'],
])('範本檢查拒絕 %s（含大寫變體），訊息帶行號', (_, lower, upper) => {
  for (const html of [lower, upper]) expect(rejected(html)).toMatch(/^Template line 2: /);
});

test('多行標籤的事件屬性回報屬性所在行', () => {
  expect(rejected('<p>ok</p>\n<button\n  type="button"\n  onclick="x()">Go</button>')).toMatch(/^Template line 4: /);
});

test('data: 與 # 錨點、一般文字與本機路徑可以通過，原樣回傳', () => {
  const html = '<!doctype html><html><head><style>:root { --gap: 1rem; } body { background: url(data:image/png;base64,AAAA); }</style></head>\n'
    + '<body><a href="#list">Jump</a><img src="data:image/gif;base64,R0lGOD" alt=""><p>Turn on = off; scripts are described here.</p>'
    + '<p id="list">Equipment online</p></body></html>';
  expect(parseCustomTemplate(html)).toBe(html);
});

test('範本以 UTF-8 位元組計算上限 512 KB', () => {
  const limit = 512 * 1024;
  expect(parseCustomTemplate('a'.repeat(limit))).toHaveLength(limit);
  expect(rejected('a'.repeat(limit + 1))).toContain('512 KB');
  // 中文每字 3 位元組：字元數未超過上限，位元組數已超過。
  expect(rejected('設'.repeat(limit / 3 + 1))).toContain('512 KB');
});

test('srcdoc 依序含 CSP、該組變數與範本內容，屬性跳脫後內容不變', () => {
  const { palettes } = explore(request);
  const template = '<!-- note --><p class="x">a "b" & </iframe> <!-- \'c\'</p>';
  const html = renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: template });
  const docs = frames(html);
  expect(docs).toHaveLength(12);
  // 屬性值內不得出現未跳脫的雙引號，否則屬性會提前結束。
  expect(html).toContain('a &quot;b&quot; &amp; </iframe>');
  for (const [index, doc] of docs.entries()) {
    const tokens = palettes[index].tokens;
    expect(doc.startsWith(`${csp}<style>:root{`)).toBe(true);
    expect(doc.endsWith(`}</style>${template}`)).toBe(true);
    expect(doc).toContain(`--background: ${tokens.background.hex};`);
    expect(doc).toContain(`--accent: ${tokens.accent.hex};`);
    // 自訂範本一律提供後台角色，即使未指定 admin 版型。
    expect(doc).toMatch(/--navBackground: #[0-9a-f]{6,8};/);
    expect(doc).toMatch(/--surfaceSunken: #[0-9a-f]{6,8};/);
  }
  expect(html).toContain('sandbox="allow-same-origin"');
  expect(html).not.toContain('class="sample"');
  // 每個 iframe 的 title 帶面板標題，讓輔助科技能分辨。
  const titles = [...html.matchAll(/<iframe [^>]*title="([^"]*)"/g)].map(([, title]) => title);
  expect(titles).toHaveLength(12);
  expect(new Set(titles).size).toBe(12);
  expect(titles[2]).toMatch(/^Palette 3 template preview$/);
});

test('有映射時加入匯出的專案變數；無法匯出的組只給角色變數並照常顯示原因', () => {
  const mapping = JSON.parse(readFileSync(new URL('../fixtures/css-mapping-admin.json', import.meta.url), 'utf8'));
  const { palettes } = explore(request);
  const html = renderPreview(palettes, false, undefined, { layout: 'review', mapping, customTemplate: '<p>x</p>' });
  const docs = frames(html);
  const articles = html.split('<article ').slice(1);
  let exported = 0;
  for (const [index, palette] of palettes.entries()) {
    let variables: { name: string; hex: string }[] | undefined;
    try {
      [{ variables }] = exportMappedCss(palette, mapping).reviews;
    } catch {
      expect(articles[index]).toContain('Cannot export: ');
      expect(docs[index]).not.toContain(`${mapping.modes.dark.variables[0].name}:`);
      continue;
    }
    exported++;
    for (const { name, hex } of variables) expect(docs[index]).toContain(`${name}: ${hex};`);
  }
  expect(exported).toBeGreaterThan(0);
});

test('配對每側各一個 iframe，各帶該側的變數', () => {
  const result = exploreThemes({ schemaVersion: 1, mode: 'both', seed: '20261205', count: 2 });
  if (!('pairs' in result)) throw new Error('Expected dual themes.');
  const docs = frames(renderPreview(result.pairs, false, undefined, { layout: 'review', customTemplate: '<p>x</p>' }));
  expect(docs).toHaveLength(4);
  expect(docs[1]).toContain(`--background: ${result.pairs[0].light.tokens.background.hex};`);
});

test('固定色在名稱行下列成色票，id 經跳脫', () => {
  const profile = JSON.parse(readFileSync(new URL('../fixtures/project-integration-admin.json', import.meta.url), 'utf8'));
  profile.modes.dark.fixedColors[1].id = '<tape>';
  const result = explore({ ...request, integration: profile });
  const html = renderPreview(result.palettes, false, undefined,
    { layout: 'review', project: result.integration!.palettes, customTemplate: '<p>x</p>' });
  const [first] = html.split('<article ').slice(1);
  const heading = first.match(/<div class="review-heading">(.*?)<\/div><div class="review-panel">/s)![1];
  expect(heading).toContain('<p class="meta fixed-colors">');
  expect(heading).toContain('&lt;tape&gt;');
  expect(heading).toContain('style="background-color:#f6e27a"');
  expect(html).not.toContain('<tape>');
});

test('自訂範本只在離線 review 版面生效，審閱 script 隨之調整 iframe 高度', () => {
  const { palettes } = explore({ ...request, count: 3 });
  const customTemplate = '<p>x</p>';
  expect(renderPreview(palettes, false, undefined, { customTemplate })).toBe(renderPreview(palettes));
  expect(renderPreview(palettes, true, undefined, { layout: 'review', customTemplate })).toBe(renderPreview(palettes, true));
  const plain = renderPreview(palettes, false, undefined, { layout: 'review' });
  expect(plain).not.toContain('template-frame');
  expect(plain).not.toContain('ResizeObserver');
  const html = renderPreview(palettes, false, undefined, { layout: 'review', customTemplate });
  expect(html).toContain('ResizeObserver');
  expect(html).toContain('scrollHeight');
});

test('範本 iframe 以設計寬度輸出並包在 .template-frame 內，預設 1280', () => {
  const { palettes } = explore({ ...request, count: 3 });
  const widths = (html: string) => [...html.matchAll(/<div class="template-frame"><iframe [^>]*width="(\d+)"/g)].map(([, width]) => width);
  expect(widths(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<p>x</p>' }))).toEqual(['1280', '1280', '1280']);
  expect(widths(renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<p>x</p>', templateWidth: 390 }))).toEqual(['390', '390', '390']);
});

test('使用自訂範本時審閱面板不分欄，內建範本仍分欄', () => {
  const { palettes } = explore({ ...request, count: 3 });
  expect(renderPreview(palettes, false, undefined, { layout: 'review' })).toContain('> .review-panel { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }');
  const html = renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<p>x</p>' });
  expect(html).not.toContain('> .review-panel { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }');
  expect(html).not.toContain('72rem');
});

test('沒帶自訂範本時 templateWidth 不影響輸出', () => {
  const { palettes } = explore({ ...request, count: 3 });
  for (const options of [{}, { layout: 'review' as const }, { layout: 'review' as const, template: 'admin' as const }]) {
    expect(renderPreview(palettes, false, undefined, { ...options, templateWidth: 390 })).toBe(renderPreview(palettes, false, undefined, options));
  }
});

test('只有自訂範本保留捲軸空間並提供原尺寸檢視', () => {
  const { palettes } = explore({ ...request, count: 3 });
  const plain = renderPreview(palettes, false, undefined, { layout: 'review' });
  const custom = renderPreview(palettes, false, undefined, { layout: 'review', customTemplate: '<p>x</p>' });
  for (const marker of ['scrollbar-gutter: stable', 'Open at full size']) {
    expect(custom).toContain(marker);
    expect(plain).not.toContain(marker);
  }
});
