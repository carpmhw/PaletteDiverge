import { describe, expect, it } from 'vitest';
import { buildPalette, canonicalHash, exploreThemes } from '../../packages/color-engine/src/index.ts';
import { historySchema } from '../../packages/palette-schema/src/index.ts';
import type { Palette, ThemePair } from '../../packages/palette-schema/src/index.ts';
import { projectVersionSchema, searchVersions, snapshotSchema, versionFacts } from '../../packages/palette-schema/src/workspace.ts';
import type { ProjectVersion, Snapshot } from '../../packages/palette-schema/src/workspace.ts';
import { captureSnapshot, restoreSnapshot } from '../../apps/explorer/src/snapshot.ts';
import type { SnapshotState } from '../../apps/explorer/src/snapshot.ts';

const singles = exploreThemes({ schemaVersion: 1, mode: 'dark', seed: 'workspace', candidates: 64, count: 3 }) as { palettes: Palette[] };
const pairs = exploreThemes({ schemaVersion: 1, mode: 'both', seed: 'workspace', candidates: 64, count: 1 }) as { pairs: ThemePair[] };
const [first, second, third] = singles.palettes;
const pair = pairs.pairs[0];
const time = '2026-12-24T00:00:00.000Z';
const projectId = '6f1c1f0e-6f0e-4c8e-9a51-2f6b0a1c0001';
// 以明確欄位建立版本；只有顏色與模式取自實際色票。
const version = (index: number, theme: Palette | ThemePair, changes: Partial<ProjectVersion> = {}): ProjectVersion => projectVersionSchema.parse({
  schemaVersion: 1, id: `6f1c1f0e-6f0e-4c8e-9a51-2f6b0a1c1${String(index).padStart(3, '0')}`, projectId, createdAt: time, updatedAt: time,
  name: `版本 ${index}`, tags: [], favorite: false, note: '', ...versionFacts(theme), ...changes,
});
const recolor = (palette: Palette, accent: string) => buildPalette({ ...palette, strategy: 'manual' }, { ...palette.tokens, accent: { ...palette.tokens.accent, hex: accent } });

describe('專案版本搜尋', () => {
  const violet = recolor(first, '#a7b8fa');
  const versions = [
    version(1, violet, { name: 'Checkout primary', tags: ['Web', '結帳'], favorite: true, style: { id: 'dark-glass', name: '暗色玻璃' } }),
    version(2, second, { name: 'Checkout backup', tags: ['web'] }),
    version(3, pair, { name: '後台', tags: ['Admin'], favorite: true }),
  ];
  const names = (filter: Parameters<typeof searchVersions>[1]) => searchVersions(versions, filter).map(({ name }) => name);

  it('主色 HEX 不分大小寫，可省略井號或只輸入開頭', () => {
    for (const accent of ['#a7b8fa', '#A7B8FA', 'A7b8Fa', ' #a7B ']) expect(names({ accent }), accent).toEqual(['Checkout primary']);
    expect(names({ accent: '#a7b8fb' })).toEqual([]);
  });

  it('雙主題任一側的主色都可找到', () => {
    expect(names({ accent: pair.light.tokens.accent.hex.toUpperCase() })).toContain('後台');
  });

  it('條件取交集；空白條件不限制', () => {
    expect(names({})).toEqual(['Checkout primary', 'Checkout backup', '後台']);
    expect(names({ name: ' checkout ', tag: 'WEB' })).toEqual(['Checkout primary', 'Checkout backup']);
    expect(names({ name: 'checkout', tag: 'web', favorite: true })).toEqual(['Checkout primary']);
    expect(names({ favorite: true })).toEqual(['Checkout primary', '後台']);
    expect(names({ style: 'dark-glass' })).toEqual(['Checkout primary']);
    expect(names({ name: 'checkout', style: 'dark-glass', accent: '#000000' })).toEqual([]);
  });

  it('深色與淺色條件包含雙主題，雙主題條件只留配對', () => {
    expect(names({ mode: 'dark' })).toHaveLength(3);
    expect(names({ mode: 'light' })).toEqual(['後台']);
    expect(names({ mode: 'both' })).toEqual(['後台']);
  });
});

describe('探索快照', () => {
  const integration = { schemaVersion: 1 as const, modes: { dark: { fixedColors: [{ id: 'secret-project-rule', hex: '#d71920', on: ['background' as const], minContrast: 3 as const }] } } };
  const base: SnapshotState = {
    settings: { seed: 'workspace', candidates: 64, count: 3, harmony: 'any' }, mode: 'dark', pairing: 'paired',
    locks: { accent: '#a7b8fa', background: '' }, anchors: ['#112233'], attribution: { source: 'Local swatches', license: 'CC0-1.0' },
    excludeRejected: true, palettes: singles.palettes, inspected: 1, compared: [0, 2], baseline: 2, requirements: {},
    generation: { request: { schemaVersion: 1, mode: 'dark', seed: 'workspace', candidates: 64, count: 3, strategy: 'diverse', harmony: 'any', gamut: 'srgb', minDistance: 0.06 }, count: 3 },
  };
  const captured = (changes: Partial<SnapshotState> = {}) => captureSnapshot({ ...base, ...changes }, time)!;
  const stored = (changes: Partial<SnapshotState> = {}) => JSON.parse(JSON.stringify(captured(changes))) as Record<string, unknown>;

  it('還原模式、生成參數、鎖色、候選、選取與比較', () => {
    const restored = restoreSnapshot(stored());
    if (restored.status !== 'ready') throw new Error(restored.status);
    expect(restored.snapshot.settings).toEqual({ mode: 'dark', pairing: 'paired', seed: 'workspace', candidates: 64, count: 3, harmony: 'any',
      locks: { accent: '#a7b8fa' }, anchors: ['#112233'], attribution: { source: 'Local swatches', license: 'CC0-1.0' }, excludeRejected: true });
    expect(restored.candidates).toEqual(singles.palettes);
    expect(restored.snapshot).toMatchObject({ inspected: 1, compared: [0, 2], baseline: 2, batch: { count: 3, omitted: [] } });
  });

  it('專案設定與歷史排除只留核對識別，不寫入內容', () => {
    const snapshot = captured({ integration, generation: { ...base.generation!, request: { ...base.generation!.request, integration, exclude: [third.fingerprint] } } });
    expect(snapshot.external).toEqual({ project: { hash: canonicalHash(integration), modes: ['dark'] } });
    expect(snapshot.batch!.omitted).toEqual(['integration', 'exclude']);
    expect(Object.keys(snapshot.batch!.request).sort()).toEqual(['candidates', 'count', 'gamut', 'harmony', 'minDistance', 'mode', 'schemaVersion', 'seed', 'strategy']);
    expect(JSON.stringify(snapshot).includes('secret-project-rule')).toBe(false);
  });

  const other = { schemaVersion: 1 as const, modes: { dark: { maxChroma: { accent: 0.2 } } } };
  const usedA = { ...base.generation!, request: { ...base.generation!.request, integration } };
  const hashes = { a: canonicalHash(integration), b: canonicalHash(other) };
  const ready = (input: unknown) => {
    const restored = restoreSnapshot(input);
    if (restored.status !== 'ready') throw new Error(restored.status);
    return restored.snapshot;
  };
  // 恢復後、尚未補回任何檔案的狀態；批次沿用保存的內容。
  const resumed = (snapshot: Snapshot): Partial<SnapshotState> => ({ requirements: snapshot.external, integration: undefined, generation: snapshot.batch });
  // 目前版本的快照改寫成 v1：沒有批次的專案設定識別。
  const legacy = (changes: Partial<SnapshotState> = {}) => {
    const snapshot = stored(changes) as { batch?: Record<string, unknown> };
    if (snapshot.batch) delete snapshot.batch.project;
    return { ...snapshot, schemaVersion: 1 };
  };

  it('用 A 生成、改載 B 後保存：分別保留目前與批次的識別，未補回就再保存也不變', () => {
    const snapshot = ready(stored({ integration: other, generation: usedA }));
    expect(snapshot).toMatchObject({ schemaVersion: 2, external: { project: { hash: hashes.b, modes: ['dark'] } }, batch: { project: { hash: hashes.a }, omitted: ['integration'] } });
    const again = ready(stored(resumed(snapshot)));
    expect(again).toEqual(snapshot);
    // 明確放棄 B 之後，批次仍可辨識為使用 A。
    expect(ready(stored({ ...resumed(snapshot), requirements: {} }))).toMatchObject({ external: {}, batch: { project: { hash: hashes.a } } });
    expect(JSON.stringify(snapshot)).not.toMatch(/secret-project-rule|maxChroma/);
  });

  it('批次未使用專案設定時不留識別，之後才載入的設定只列為目前設定', () => {
    const snapshot = ready(stored({ integration }));
    expect(snapshot.external.project?.hash).toBe(hashes.a);
    expect(snapshot.batch).not.toHaveProperty('project');
  });

  it('v1 可讀取且標明批次設定未知，不以目前雜湊補猜；再次保存仍為未知', () => {
    const input = legacy({ integration, generation: usedA });
    const before = structuredClone(input);
    const snapshot = ready(input);
    expect(input).toEqual(before);
    expect(snapshot).toMatchObject({ schemaVersion: 2, external: { project: { hash: hashes.a } }, batch: { project: 'unknown', omitted: ['integration'] } });
    expect(ready(stored(resumed(snapshot)))).toEqual(snapshot);
    expect(ready(legacy()).batch).not.toHaveProperty('project');
    expect(ready(legacy({ generation: undefined }))).not.toHaveProperty('batch');
  });

  it('批次識別與省略清單不一致，或 v1 夾帶新欄位時視為損壞', () => {
    const used = stored({ integration, generation: usedA }) as { batch: Record<string, unknown> };
    for (const damaged of [
      { ...used, batch: { ...used.batch, project: undefined } }, { ...used, batch: { ...used.batch, omitted: [] } }, { ...used, batch: { ...used.batch, project: { hash: 'x' } } },
      { ...used, batch: { ...used.batch, project: { hash: hashes.a, path: '/home/me/project.json' } } }, { ...used, schemaVersion: 1 },
    ]) expect(restoreSnapshot(JSON.parse(JSON.stringify(damaged)))).toEqual({ status: 'damaged' });
  });

  it('文件風格目標視為外部限制；檔名、出處與文件原色都不寫入', () => {
    const styleProfile = { schemaVersion: 1 as const, modes: { dark: { textContrast: 12.3456 } } };
    const attribution = { source: '/home/me/secret/DESIGN.md', license: 'MIT' };
    const snapshot = captured({ attribution, style: { fileName: 'secret-brand.md', strategy: 'similar', mode: 'dark', locks: {}, anchors: [], attribution, styleProfile, originals: { dark: { text: '#fafbfc' } } },
      generation: { ...base.generation!, originals: { dark: { text: '#fafbfc' } }, request: { ...base.generation!.request, styleProfile } } });
    expect(snapshot.external).toEqual({ design: { hash: canonicalHash(styleProfile) } });
    expect(snapshot.batch!.omitted).toEqual(['styleProfile']);
    const text = JSON.stringify(snapshot);
    for (const secret of ['secret', 'DESIGN.md', '12.3456', '#fafbfc']) expect(text.includes(secret), secret).toBe(false);
  });

  it('出處來自文件或像路徑時不保存，授權仍保留', () => {
    for (const source of ['/home/me/brand.json', '~/brand.json', './brand.json', 'C:\\brand.json', 'file:///brand.json']) {
      expect(captured({ attribution: { source, license: 'MIT' } }).settings.attribution, source).toEqual({ source: 'Missing', license: 'MIT' });
    }
    const attribution = { source: 'Brand guide', license: 'MIT' };
    expect(captured({ attribution, style: { fileName: 'brand.md', strategy: 'adjust', mode: 'dark', locks: {}, anchors: [], attribution, originals: {} } }).settings.attribution).toEqual({ source: 'Missing', license: 'MIT' });
    expect(captured({ attribution: { source: 'https://example.com/colors', license: 'MIT' } }).settings.attribution?.source).toBe('https://example.com/colors');
  });

  it('相對路徑同樣不保存；恢復舊快照時也遮蔽，一般名稱與公開網址照常保留', () => {
    const paths = ['assets/private/colors.json', 'client\\personal\\file.ase', ' brand/colors.json ', 'C:/brand.json', '\\\\server\\share\\a.json', 'FILE:brand.json', 'https:\\\\server\\a.json', 'https://example.com/a from assets/b.json', 'https://', 'ftp://example.com/a'];
    for (const source of paths) {
      const attribution = { source, license: 'CC0' };
      expect(captured({ attribution }).settings, source).toMatchObject({ attribution: { source: 'Missing', license: 'CC0' }, anchors: ['#112233'] });
      const old = legacy() as unknown as { settings: Record<string, unknown> };
      expect(ready({ ...old, settings: { ...old.settings, attribution } }).settings, source).toMatchObject({ attribution: { source: 'Missing', license: 'CC0' }, anchors: ['#112233'] });
    }
    for (const source of ['Local swatches', '品牌色票', 'colors.json', 'Missing', 'https://example.com/colors?a=1#b', 'HTTP://example.com']) {
      expect(ready(stored({ attribution: { source, license: 'CC0' } })).settings.attribution, source).toEqual({ source, license: 'CC0' });
    }
  });

  it('尚未補回的外部限制在再次保存時沿用，不會悄悄消失', () => {
    const requirements = { project: { hash: 'a'.repeat(64), modes: ['light' as const] }, design: { hash: 'b'.repeat(64) } };
    expect(captured({ requirements }).external).toEqual(requirements);
    // 載入了不同的專案設定但尚未解除要求時，仍以原要求為準。
    expect(captured({ requirements, integration }).external.project).toEqual(requirements.project);
  });

  it('生成欄位尚未填妥時不保存', () => {
    expect(captureSnapshot({ ...base, settings: { ...base.settings, candidates: NaN } }, time)).toBeUndefined();
    expect(captureSnapshot({ ...base, settings: { ...base.settings, seed: '' } }, time)).toBeUndefined();
    expect(captureSnapshot({ ...base, locks: { accent: '#12' } }, time)).toBeUndefined();
  });

  it('未知版本與損壞分開說明', () => {
    for (const schemaVersion of [0, 3, 9, '2', null]) expect(restoreSnapshot({ ...stored(), schemaVersion })).toEqual({ status: 'version' });
    for (const damaged of [undefined, null, 'text', {}, { ...stored(), extra: 1 }, { ...stored(), inspected: 9 }, { ...stored(), compared: [0, 0] },
      { ...stored(), compared: [7] }, { ...stored(), baseline: 1 }]) {
      expect(restoreSnapshot(damaged), JSON.stringify(damaged)?.slice(0, 40)).toEqual({ status: 'damaged' });
    }
  });

  it('色值與雜湊不符視為損壞；舊的對比結論一律重算', () => {
    const altered = structuredClone(stored()) as { candidates: Palette[] };
    altered.candidates[0].tokens.text.hex = altered.candidates[0].tokens.background.hex;
    expect(restoreSnapshot(altered)).toEqual({ status: 'damaged' });
    const stale = structuredClone(stored()) as { candidates: Palette[] };
    stale.candidates[0].contrast = [];
    const restored = restoreSnapshot(stale);
    expect(restored.status === 'ready' && restored.candidates[0]).toEqual(first);
  });

  it('雙主題候選同樣可還原', () => {
    const restored = restoreSnapshot(stored({ palettes: [pair], inspected: 0, compared: [], baseline: undefined, generation: undefined }));
    expect(restored.status === 'ready' && restored.candidates).toEqual([pair]);
  });

  it('快照與版本格式不能當成歷史 v1', () => {
    expect(snapshotSchema.safeParse(stored()).success).toBe(true);
    expect(historySchema.safeParse(stored()).success).toBe(false);
  });
});
