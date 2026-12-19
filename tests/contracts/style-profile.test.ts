import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseExplorationRequest, parseStyleProfile, parseThemeRequest } from '../../packages/palette-schema/src/index.ts';

const example = JSON.parse(await readFile(new URL('../../examples/references/style-profile.json', import.meta.url), 'utf8'));
const dark = { backgroundHue: 250, backgroundChroma: 0.01, surfaceLightness: 0.06, borderContrast: 1.4, textContrast: 15, accentChroma: 0.14, accentHueDistance: 120 };

describe('風格特徵 v1 契約', () => {
  it('接受格式範例與分模式的部分目標', () => {
    expect(parseStyleProfile(example).schemaVersion).toBe(1);
    expect(parseStyleProfile({ schemaVersion: 1, modes: { dark } }).modes.dark).toEqual(dark);
    expect(parseStyleProfile({ schemaVersion: 1, modes: { light: { surfaceLightness: -0.04 } } }).modes.light).toEqual({ surfaceLightness: -0.04 });
  });

  it.each([
    ['錯誤版本', { schemaVersion: 2, modes: { dark } }, 'schemaVersion'],
    ['色相越界', { schemaVersion: 1, modes: { dark: { backgroundHue: 360 } } }, 'backgroundHue'],
    ['彩度越界', { schemaVersion: 1, modes: { dark: { accentChroma: 0.5 } } }, 'accentChroma'],
    ['明度差越界', { schemaVersion: 1, modes: { dark: { surfaceLightness: -1.5 } } }, 'surfaceLightness'],
    ['對比越界', { schemaVersion: 1, modes: { dark: { textContrast: 0.5 } } }, 'textContrast'],
    ['色相距離越界', { schemaVersion: 1, modes: { dark: { accentHueDistance: 181 } } }, 'accentHueDistance'],
    ['未知特徵', { schemaVersion: 1, modes: { dark: { fontSize: 16 } } }, 'fontSize'],
    ['空目標', { schemaVersion: 1, modes: { dark: {} } }, 'at least one target'],
    ['沒有模式', { schemaVersion: 1, modes: {} }, 'at least one mode'],
  ])('拒絕%s並指明欄位', (_name, input, field) => {
    expect(() => parseStyleProfile(input)).toThrow(field);
  });

  it('請求的模式必須都有目標；雙主題兩側都要有', () => {
    const profile = { schemaVersion: 1, modes: { dark } };
    const base = { schemaVersion: 1, seed: '1' };
    expect(parseExplorationRequest({ ...base, mode: 'dark', styleProfile: profile }).styleProfile).toEqual(profile);
    expect(() => parseExplorationRequest({ ...base, mode: 'light', styleProfile: profile })).toThrow('Style profile has no targets for light.');
    expect(() => parseThemeRequest({ ...base, mode: 'light', styleProfile: profile })).toThrow('Style profile has no targets for light.');
    expect(() => parseThemeRequest({ ...base, mode: 'both', styleProfile: profile })).toThrow('Style profile has no targets for light.');
    expect(parseThemeRequest({ ...base, mode: 'both', styleProfile: { schemaVersion: 1, modes: { dark, light: dark } } }).styleProfile).toBeDefined();
    expect(parseThemeRequest({ ...base, mode: 'dark' })).not.toHaveProperty('styleProfile');
  });
});

describe('風格特徵與偏差', async () => {
  const { compareStyleMatches, matchStyle, styleFeatureValues, styleProfileFromColors } = await import('../../packages/color-engine/src/index.ts');
  const { explore } = await import('../../packages/color-engine/src/index.ts');
  const catalog = JSON.parse(await readFile(new URL('../../examples/references/catalog.json', import.meta.url), 'utf8'));
  const golden = JSON.parse(await readFile(new URL('../fixtures/style-features-golden.json', import.meta.url), 'utf8'));
  const sourceColors = (style: { colors: { hex: string; role?: string }[] }) =>
    Object.fromEntries(style.colors.filter(({ role }) => role).map(({ role, hex }) => [role, hex]));

  type Style = { id: string; colors: { hex: string; role?: string }[]; versions: { mode: 'dark' | 'light' }[] };
  const features = (styles: Style[]) => Object.fromEntries(styles.map((style) => {
    const { values, skipped } = styleFeatureValues(style.versions[0].mode, sourceColors(style));
    return [style.id, { mode: style.versions[0].mode, values, skipped }];
  }));

  // 第一期金樣凍結的是當時 30 組來源原色：被替換的十組改從相容索引讀舊色，重新取材的十組另存 refreshed。
  it('第一期 30 組來源原色的特徵與略過原因符合凍結金樣，重新取材的十組另有金樣', async () => {
    const legacy = JSON.parse(await readFile(new URL('../../examples/references/legacy-catalog.json', import.meta.url), 'utf8'));
    const replaced = new Set<string>(catalog.legacy.replaced);
    const current = catalog.styles as Style[];
    expect(features([...legacy.styles, ...current.filter(({ id }) => !replaced.has(id))])).toEqual(golden.sources);
    expect(features(current.filter(({ id }) => replaced.has(id)))).toEqual(golden.refreshed);
    // 各情境在樣本中都要出現，金樣才算涵蓋：無彩色背景、缺文字與次要色、深淺兩種表面層次。
    const entries = Object.values(golden.sources) as { mode: string; values: Record<string, number>; skipped: Record<string, string> }[];
    expect(entries.some(({ skipped }) => skipped.backgroundHue === 'neutral')).toBe(true);
    expect(entries.some(({ skipped }) => skipped.textContrast === 'missing')).toBe(true);
    expect(entries.some(({ skipped }) => skipped.accentHueDistance === 'missing')).toBe(true);
    expect(entries.some(({ mode, values }) => mode === 'dark' && values.surfaceLightness > 0)).toBe(true);
    expect(entries.some(({ mode, values }) => mode === 'light' && values.surfaceLightness < 0)).toBe(true);
  });

  it('格式範例即由來源原色計算出的 deep-teal-data 目標', () => {
    const style = catalog.styles.find(({ id }: { id: string }) => id === 'deep-teal-data');
    expect(styleProfileFromColors('dark', sourceColors(style))).toEqual(example.modes.dark);
  });

  it('偏差以固定跨度正規化、單項封頂 1，色相取最短弧並跨越 0°', () => {
    const [palette] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
    const { values } = styleFeatureValues('dark', Object.fromEntries(Object.entries(palette.tokens).map(([role, { hex }]) => [role, hex])));
    const exact = matchStyle({ surfaceLightness: values.surfaceLightness!, textContrast: values.textContrast! }, palette);
    expect(exact).toMatchObject({ evaluated: 2, deviation: 0 });
    const far = matchStyle({ surfaceLightness: values.surfaceLightness! + 0.5, textContrast: 1 }, palette);
    expect(far.features.surfaceLightness!.deviation).toBeCloseTo(0.25, 10);
    expect(far.features.textContrast!.deviation).toBeCloseTo(Math.min(1, (values.textContrast! - 1) / 20), 10);
    const wrap = matchStyle({ backgroundHue: 355 }, { ...palette, tokens: { ...palette.tokens, background: { ...palette.tokens.background, hex: '#3a1520' } } });
    expect(wrap.features.backgroundHue!.actual).toBeLessThan(20);
    expect(wrap.features.backgroundHue!.deviation).toBeCloseTo(((wrap.features.backgroundHue!.actual + 360) - 355) / 180, 10);
  });

  it('無彩色不計色相、未設定的特徵不列入；完全無法比較時說明原因', () => {
    const [palette] = explore({ schemaVersion: 1, mode: 'dark', seed: '20261205', count: 1 }).palettes;
    const neutral = { ...palette, tokens: { ...palette.tokens, background: { ...palette.tokens.background, hex: '#202020' } } };
    const match = matchStyle({ backgroundHue: 250 }, neutral);
    expect(match).toEqual({ evaluated: 0, deviation: null, features: {}, skipped: { backgroundHue: 'neutral' }, reason: 'No target could be compared: backgroundHue (neutral).' });
    expect(Object.keys(matchStyle({ accentChroma: 0.1 }, palette).features)).toEqual(['accentChroma']);
  });

  it('先比可評估項數，再比偏差，同分維持原序', () => {
    const entry = (evaluated: number, deviation: number | null) => ({ evaluated, deviation, features: {}, skipped: {} });
    const ranked = [entry(1, 0), entry(2, 0.3), entry(2, 0.1), entry(2, 0.1), entry(0, null)]
      .map((match, index) => ({ match, index }))
      .sort((left, right) => compareStyleMatches(left.match, right.match) || left.index - right.index)
      .map(({ index }) => index);
    expect(ranked).toEqual([2, 3, 1, 0, 4]);
    expect(compareStyleMatches(entry(2, 0.1), entry(2, 0.1))).toBe(0);
  });
});

describe('逐輪偏好選取', async () => {
  const { distance, explore, matchStyle, compareStyleMatches, inspectProjectPalette } = await import('../../packages/color-engine/src/index.ts');
  const { parseIntegrationProfile } = await import('../../packages/palette-schema/src/index.ts');
  const targets = { surfaceLightness: 0.03, backgroundChroma: 0, textContrast: 12 };
  const base = { schemaVersion: 1, mode: 'dark', seed: '20261205', candidates: 256, count: 6 } as const;
  const profiled = { ...base, styleProfile: { schemaVersion: 1, modes: { dark: targets } } };

  it('第二輪起選最接近目標者而非最遠者，且仍遵守最小距離', async () => {
    const plain = explore(base);
    const styled = explore(profiled);
    expect(styled.palettes).toHaveLength(6);
    // 舊路徑第二組是 max-min 最遠者；啟用後第二組必須是剩餘合格候選中偏差最小的，兩者不同才構成反例。
    expect(styled.palettes[1].id).not.toBe(plain.palettes[1].id);
    const matches = styled.palettes.map((palette) => matchStyle(targets, palette));
    for (let index = 1; index < matches.length; index++) expect(compareStyleMatches(matches[index - 1], matches[index])).toBeLessThanOrEqual(0);
    for (const [index, left] of styled.palettes.entries()) {
      for (const right of styled.palettes.slice(index + 1)) expect(distance(left.fingerprint, right.fingerprint)).toBeGreaterThanOrEqual(0.06);
    }
    expect(styled.style!.palettes.map(({ id }) => id)).toEqual(styled.palettes.map(({ id }) => id));
    expect(styled.style!.palettes[0]).toMatchObject({ evaluated: 3, mode: 'dark', tokenHash: styled.palettes[0].tokenHash });
    // 候選池相同：啟用設定只改變選取，所有被選的色票都在原本的合格候選內，雜湊不因分數改變。
    const { collectCandidates } = await import('../../packages/color-engine/src/exploration.ts');
    const { parseExplorationRequest } = await import('../../packages/palette-schema/src/index.ts');
    const pool = collectCandidates(parseExplorationRequest(base)).eligible.map(({ palette }) => palette.id);
    expect(styled.palettes.every(({ id }) => pool.includes(id))).toBe(true);
    const eligible = collectCandidates(parseExplorationRequest(base)).eligible.map(({ palette }) => palette);
    const second = eligible.filter((palette) => distance(palette.fingerprint, styled.palettes[0].fingerprint) >= 0.06)
      .map((palette, order) => ({ palette, order, match: matchStyle(targets, palette) }))
      .sort((left, right) => compareStyleMatches(left.match, right.match) || left.order - right.order)[0];
    expect(styled.palettes[1].id).toBe(second.palette.id);
    expect(styled.diagnostics.generated).toBe(plain.diagnostics.generated);
    expect(styled.diagnostics.rejectedContrast).toBe(plain.diagnostics.rejectedContrast);
  });

  it('鎖色、專案規則與歷史排除在啟用時同樣有效', () => {
    const plain = explore(base);
    const integration = parseIntegrationProfile({ schemaVersion: 1, modes: { dark: { maxChroma: { background: 0.01 } } } });
    const result = explore({ ...profiled, locks: { accent: '#5a8fd8' }, integration, exclude: [plain.palettes[0].fingerprint] });
    expect(result.palettes.length).toBeGreaterThan(0);
    for (const palette of result.palettes) {
      expect(palette.tokens.accent.hex).toBe('#5a8fd8');
      expect(palette.contrast.every(({ pass }) => pass)).toBe(true);
      expect(inspectProjectPalette(palette, integration).checks.every(({ pass }) => pass)).toBe(true);
      expect(distance(palette.fingerprint, plain.palettes[0].fingerprint)).toBeGreaterThanOrEqual(0.06);
    }
  });

  it('未啟用時沿用原路徑；以記錄的設定重跑得到相同分數與順序', () => {
    expect(explore(base)).not.toHaveProperty('style');
    expect(JSON.stringify(explore(profiled))).toBe(JSON.stringify(explore(profiled)));
  });

  it('完全無法比較時保留原序並在報告說明原因', () => {
    const neutralOnly = { ...base, styleProfile: { schemaVersion: 1, modes: { dark: { accentHueDistance: 90 } } }, locks: { accentSecondary: '#808080' } };
    const result = explore(neutralOnly);
    const plain = explore({ ...base, locks: { accentSecondary: '#808080' } });
    expect(result.palettes[0].id).toBe(plain.palettes[0].id);
    expect(result.style!.palettes[0]).toMatchObject({ evaluated: 0, deviation: null, reason: 'No target could be compared: accentHueDistance (neutral).' });
  });
});

describe('雙主題風格選取', async () => {
  const { canonicalHash, exploreThemes, matchStyle, compareStyleMatches } = await import('../../packages/color-engine/src/index.ts');
  const baseline = JSON.parse(await readFile(new URL('../fixtures/style-baseline-golden.json', import.meta.url), 'utf8'));
  const both = { dark: { surfaceLightness: 0.04, textContrast: 12 }, light: { surfaceLightness: -0.03, textContrast: 12 } };
  const styleProfile = { schemaVersion: 1, modes: both };
  type Side = { id: string; tokenHash: string; engineVersion: string; seed: string; tokens: Record<string, { hex: string }> };
  const summary = (palette: Side) => ({ id: palette.id.replace(palette.engineVersion, '{engine}'), tokenHash: palette.tokenHash, hex: Object.values(palette.tokens).map(({ hex }) => hex).join(' ') });

  it('未啟用時四種模式的色值、ID、雜湊與順序和修改前一致', () => {
    const base = { schemaVersion: 1, seed: '20261205', candidates: 192, count: 5 };
    const requests = { dark: { ...base, mode: 'dark' }, light: { ...base, mode: 'light' },
      paired: { ...base, mode: 'both', pairing: 'paired' }, independent: { ...base, mode: 'both', pairing: 'independent' } };
    for (const [name, request] of Object.entries(requests)) {
      const result = exploreThemes(request) as { palettes?: Side[]; pairs?: { pairId: string; dark: Side; light: Side; anchors: string[]; strategy: string }[] };
      expect(result).not.toHaveProperty('style');
      const actual = result.pairs
        ? result.pairs.map(({ pairId, dark, light, anchors, strategy }) => {
          // 配對 ID 由含版號的兩側 ID 雜湊而來，升版必變；先核對推導方式，再以佔位字串比對金樣。
          expect(pairId).toBe(`pair-${canonicalHash({ dark: dark.id, light: light.id, anchors, strategy })}`);
          return { pairId: '{pairId}', dark: summary(dark), light: summary(light) };
        })
        : result.palettes!.map(summary);
      expect(actual, name).toEqual(baseline[name]);
    }
  });

  it('paired 保持同序號，依兩側合計項數與平均偏差排序，報告逐側列出', () => {
    const request = { schemaVersion: 1, seed: '20261205', mode: 'both', pairing: 'paired', candidates: 24, count: 4, styleProfile } as const;
    const result = exploreThemes(request) as { pairs: { dark: Side; light: Side }[]; style: { palettes: { id: string; evaluated: number; deviation: number }[] } };
    expect(result.pairs.length).toBeGreaterThan(1);
    // 未啟用時以零距離、足量取出全部同序號配對；啟用後的每組都必須是其中之一，不能跨序號拼湊。
    const all = exploreThemes({ ...request, styleProfile: undefined, count: 32, minDistance: 0 }) as { pairs: { dark: Side; light: Side }[] };
    expect(all.pairs.length).toBeLessThan(32);
    const sameIndex = new Set(all.pairs.map(({ dark, light }) => `${dark.id}|${light.id}`));
    for (const { dark, light } of result.pairs) expect(sameIndex.has(`${dark.id}|${light.id}`)).toBe(true);
    expect(result.style.palettes.map(({ id }) => id)).toEqual(result.pairs.flatMap(({ dark, light }) => [dark.id, light.id]));
    const combined = result.pairs.map(({ dark, light }) => {
      const [left, right] = [matchStyle(both.dark, dark as never), matchStyle(both.light, light as never)];
      const evaluated = left.evaluated + right.evaluated;
      return { evaluated, deviation: (left.deviation! * left.evaluated + right.deviation! * right.evaluated) / evaluated };
    });
    for (let index = 1; index < combined.length; index++) expect(compareStyleMatches(combined[index - 1], combined[index])).toBeLessThanOrEqual(0);
  });

  it('independent 分側排序，任一側不足只交付完整配對並保留各側診斷', () => {
    const result = exploreThemes({ schemaVersion: 1, seed: '20261205', mode: 'both', pairing: 'independent', candidates: 96, count: 8, minDistance: 0.15, styleProfile }) as {
      pairs: { dark: Side; light: Side }[]; diagnostics: { dark: { returned: number; warnings: string[] }; light: { returned: number; warnings: string[] } };
      style: { palettes: { id: string; mode: string }[] };
    };
    expect(result.diagnostics.dark.returned).toBe(3);
    expect(result.diagnostics.light.returned).toBe(2);
    expect(result.pairs).toHaveLength(2);
    expect(result.diagnostics.light.warnings[0]).toContain('Returned 2/8');
    expect(result.style.palettes.map(({ id }) => id)).toEqual(result.pairs.flatMap(({ dark, light }) => [dark.id, light.id]));
  });
});

describe('CLI 風格設定', async () => {
  const { spawnSync } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { canonicalJson, exploreThemeRequest } = await import('../../packages/color-engine/src/index.ts');
  const { parseThemeRequest } = await import('../../packages/palette-schema/src/index.ts');
  const entry = fileURLToPath(new URL('../../apps/cli/src/index.ts', import.meta.url));
  // 整合測試循序啟動多個 CLI 子程序，只在這裡放寬逾時。
  const cliTimeout = 30_000;
  const profile = { schemaVersion: 1, modes: { dark: { surfaceLightness: 0.04, textContrast: 12 }, light: { surfaceLightness: -0.03 } } };

  it('寫出 style-report.json 與純 JSON 輸出，manifest 的請求可重播相同分數與順序', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'palette-style-'));
    const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8' });
    await writeFile(join(directory, 'style.json'), JSON.stringify(profile));
    const generated = run('generate', '--mode', 'both', '--seed', '20261205', '--candidates', '96', '--count', '3', '--style-profile', 'style.json', '--out', 'out', '--json');
    expect(generated.status, generated.stderr).toBe(0);
    const output = JSON.parse(generated.stdout);
    const report = JSON.parse(await readFile(join(directory, 'out', 'style-report.json'), 'utf8'));
    expect(output.style).toEqual(report);
    expect(report.palettes).toHaveLength(6);
    expect(existsSync(join(directory, 'out', 'integration-report.json'))).toBe(false);
    const manifest = JSON.parse(await readFile(join(directory, 'out', 'manifest.json'), 'utf8'));
    expect(manifest.request.styleProfile).toEqual(profile);
    const replay = exploreThemeRequest(parseThemeRequest(manifest.request)) as { pairs: { pairId: string }[]; style: unknown };
    expect(canonicalJson(replay.style)).toBe(canonicalJson(report));
    expect(replay.pairs.map(({ pairId }) => pairId)).toEqual(output.pairs.map(({ pairId }: { pairId: string }) => pairId));
    const human = run('generate', '--mode', 'dark', '--seed', '20261205', '--candidates', '96', '--count', '3', '--style-profile', 'style.json', '--out', 'out', '--force');
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain('Style profile: 3/3 palettes compared · style-report.json');
    const plain = run('generate', '--mode', 'dark', '--seed', '20261205', '--candidates', '96', '--count', '3', '--out', 'out', '--force');
    expect(plain.status, plain.stderr).toBe(0);
    expect(existsSync(join(directory, 'out', 'style-report.json'))).toBe(false);
  }, cliTimeout);

  it('設定無效回傳 2 並指明欄位、不寫出結果；候選不足回傳 4 並保留合格結果與報告', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'palette-style-'));
    const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: directory, encoding: 'utf8' });
    await writeFile(join(directory, 'v2.json'), JSON.stringify({ ...profile, schemaVersion: 2 }));
    await writeFile(join(directory, 'range.json'), JSON.stringify({ schemaVersion: 1, modes: { dark: { textContrast: 30 } } }));
    await writeFile(join(directory, 'dark.json'), JSON.stringify({ schemaVersion: 1, modes: { dark: { textContrast: 12 } } }));
    await writeFile(join(directory, 'empty.json'), JSON.stringify({ schemaVersion: 1, modes: { dark: {} } }));
    for (const [file, mode, message] of [['v2.json', 'dark', 'styleProfile.schemaVersion'], ['range.json', 'dark', 'styleProfile.modes.dark.textContrast'],
      ['dark.json', 'light', 'Style profile has no targets for light.'], ['empty.json', 'dark', 'Provide at least one target.']]) {
      const result = run('generate', '--mode', mode, '--seed', '1', '--style-profile', file, '--out', `out-${file}`, '--json');
      expect(result.status, file).toBe(2);
      expect(result.stderr).toContain(message);
      expect(result.stdout).toBe('');
      expect(existsSync(join(directory, `out-${file}`))).toBe(false);
    }
    const short = run('generate', '--mode', 'dark', '--seed', '20261205', '--candidates', '24', '--count', '12', '--min-distance', '0.12', '--style-profile', 'dark.json', '--out', 'short', '--json');
    expect(short.status).toBe(4);
    const output = JSON.parse(short.stdout);
    expect(output.palettes.length).toBeGreaterThan(0);
    expect(output.palettes.length).toBeLessThan(12);
    expect(output.style.palettes).toHaveLength(output.palettes.length);
    expect(JSON.parse(await readFile(join(directory, 'short', 'style-report.json'), 'utf8'))).toEqual(output.style);
  }, cliTimeout);
});

describe('啟用前後量測', async () => {
  const { compareStyle } = await import('../../scripts/style-profile-report.ts');
  const report = JSON.parse(await readFile(new URL('../../examples/references/style-profile-report.json', import.meta.url), 'utf8'));

  it('固定案例：同預算下啟用後足額不減、較接近的合格候選優先，結果與已提交的量測表一致', async () => {
    const catalog = JSON.parse(await readFile(new URL('../../examples/references/catalog.json', import.meta.url), 'utf8'));
    const entry = compareStyle(catalog.styles.find(({ id }: { id: string }) => id === 'deep-teal-data'));
    expect(entry).toEqual(report.styles.find(({ id }: { id: string }) => id === 'deep-teal-data'));
    for (const { off, on } of Object.values(entry.scenarios)) {
      expect(on.returned).toBe(off.returned);
      expect(on.meanDeviation!).toBeLessThan(off.meanDeviation!);
      expect(on.bestDeviation!).toBeLessThanOrEqual(off.bestDeviation!);
      expect(on.minDistance!).toBeGreaterThanOrEqual(0.06);
    }
  });
});
