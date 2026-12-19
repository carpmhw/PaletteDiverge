import { ContractError, parseThemeRequest, themePairSchema } from '@palettediverge/palette-schema';
import type { ExplorationResult, IntegrationReport, Palette, StyleReport, ThemePair, ThemeRequest } from '@palettediverge/palette-schema';
import { candidateDiagnostics, collectCandidates, engineVersion, exploreRequest, restorePalette, selectCandidates, styleMatches, styleReport } from './exploration.ts';
import type { StyleMatch } from './style-profile.ts';
import { canonicalHash, seededRandom } from './reproducibility.ts';
import { projectReport } from './project-integration.ts';

const harmonies = ['mono', 'analogous', 'complementary', 'split', 'triadic'] as const;

export type ThemeResult = ExplorationResult | { pairs: ThemePair[]; diagnostics: ThemePair['diagnostics']; integration?: IntegrationReport; style?: StyleReport };

// paired 以同序號兩側合計：項數相加，偏差依各側項數加權平均，等同把兩側所有可評估項目一起平均。
function combineMatches(dark: StyleMatch, light: StyleMatch) {
  const evaluated = dark.evaluated + light.evaluated;
  const total = (dark.deviation ?? 0) * dark.evaluated + (light.deviation ?? 0) * light.evaluated;
  return { evaluated, deviation: evaluated ? total / evaluated : null };
}

// 配對身分包含兩個 palette、策略與品牌參考；手動調色後不沿用舊身分。
export function updateThemePair(pair: Omit<ThemePair, 'pairId' | 'seeds' | 'dark' | 'light'>, dark: Palette, light: Palette): ThemePair {
  if (dark.mode !== 'dark' || light.mode !== 'light') throw new ContractError('INVALID_INPUT', 'A theme pair requires dark and light palettes.');
  const pairId = `pair-${canonicalHash({ dark: dark.id, light: light.id, anchors: pair.anchors, strategy: pair.strategy })}`;
  return { ...pair, pairId, dark: { ...dark, mode: 'dark' }, light: { ...light, mode: 'light' }, seeds: { dark: dark.seed, light: light.seed } };
}

// 匯入是未知資料的唯一邊界，逐個重建衍生資料並保留來源版本。
export function importThemePair(input: unknown): ThemePair {
  const { dark, light, ...pair } = themePairSchema.parse(input);
  return updateThemePair(pair, restorePalette(dark), restorePalette(light));
}

// 使用者入口解析兩種請求，但核心單主題 API 保持只接受 dark 或 light。
export function exploreThemes(input: unknown): ThemeResult {
  return exploreThemeRequest(parseThemeRequest(input));
}

// 先各自通過對比與多樣性檢查，再用同色相傾向或獨立排序建立完整配對。
// 專案報告須帶上各模式生成時的圖表色調整紀錄，兩種配對方式各自接上。
export function exploreThemeRequest(request: ThemeRequest): ThemeResult {
  if (request.mode !== 'both') return exploreRequest(request);
  const { pairing, mode: _mode, ...settings } = request;
  void _mode;
  const paired = pairing === 'paired';
  const anchors = paired ? settings.anchors ?? [] : [];
  const harmony = paired && settings.harmony === 'any'
    ? harmonies[Math.floor(seededRandom(settings.seed)() * harmonies.length)] : settings.harmony;
  const darkRequest = { ...settings, mode: 'dark' as const, harmony, seed: paired ? settings.seed : `${settings.seed}:dark` };
  const lightRequest = { ...settings, mode: 'light' as const, harmony, seed: paired ? settings.seed : `${settings.seed}:light` };
  if (paired) {
    const dark = collectCandidates(darkRequest);
    const light = collectCandidates(lightRequest);
    const lightByIndex = new Map(light.eligible.map((candidate) => [candidate.index, candidate]));
    const eligible = dark.eligible.flatMap((candidate) => {
      const counterpart = lightByIndex.get(candidate.index);
      return counterpart ? [{
        dark: candidate.palette, light: counterpart.palette, vectors: [candidate.samples, counterpart.samples],
      }] : [];
    });
    // 風格分數只在已配好的同序號組合上計算，不因偏好而跨序號重組。
    const darkMatches = styleMatches(settings.styleProfile?.modes.dark, eligible.map(({ dark }) => dark));
    const lightMatches = styleMatches(settings.styleProfile?.modes.light, eligible.map(({ light }) => light));
    const matched = eligible.map((entry, order) => ({ ...entry, order }));
    const selection = selectCandidates(matched, settings.count, settings.minDistance,
      darkMatches && lightMatches && darkMatches.map((match, order) => combineMatches(match, lightMatches[order])));
    const returned = selection.selected.length;
    const diagnostics = {
      dark: candidateDiagnostics(darkRequest, dark, returned, selection.rejectedSimilarity, 'complete pairs'),
      light: candidateDiagnostics(lightRequest, light, returned, selection.rejectedSimilarity, 'complete pairs'),
    };
    const pairs = selection.selected.map(({ dark, light }) =>
      updateThemePair({ schemaVersion: 1, strategy: pairing, anchors, engineVersion, diagnostics }, dark, light));
    return { pairs, diagnostics, ...(settings.integration && { integration: projectReport(
      settings.integration, pairs.flatMap(({ dark, light }) => [dark, light]), { dark: dark.project, light: light.project },
      new Map([...dark.adjustments, ...light.adjustments]),
    ) }), ...(settings.styleProfile && { style: styleReport(settings.styleProfile, selection.selected.flatMap(({ dark, light, order }) => [
      { palette: dark, match: darkMatches![order] }, { palette: light, match: lightMatches![order] },
    ])) }) };
  }
  const darkResult = exploreRequest(darkRequest);
  const lightResult = exploreRequest(lightRequest);
  const diagnostics = { dark: darkResult.diagnostics, light: lightResult.diagnostics };
  const pairs = darkResult.palettes.slice(0, lightResult.palettes.length).map((dark, index) =>
    updateThemePair({ schemaVersion: 1, strategy: pairing, anchors, engineVersion, diagnostics }, dark, lightResult.palettes[index]));
  // 沿用各模式已產生的檢查列（含生成時的圖表色調整紀錄），只依配對順序重組。
  const reported = new Map([...darkResult.integration?.palettes ?? [], ...lightResult.integration?.palettes ?? []]
    .map((entry) => [entry.id, entry]));
  // 各側已依自己的目標排序；報告只按完整配對重組，落單的一側不列入。
  const styled = new Map([...darkResult.style?.palettes ?? [], ...lightResult.style?.palettes ?? []].map((entry) => [entry.id, entry]));
  return { pairs, diagnostics, ...(settings.integration && { integration: {
    ...projectReport(settings.integration, [],
      { dark: darkResult.integration?.diagnostics.dark, light: lightResult.integration?.diagnostics.light }),
    palettes: pairs.flatMap(({ dark, light }) => [reported.get(dark.id)!, reported.get(light.id)!]),
  } }), ...(settings.styleProfile && { style: {
    ...styleReport(settings.styleProfile, []),
    palettes: pairs.flatMap(({ dark, light }) => [styled.get(dark.id)!, styled.get(light.id)!]),
  } }) };
}
