import { converter } from 'culori';
import { ContractError } from '@palettediverge/palette-schema';
import type { Palette, ThemePair } from '@palettediverge/palette-schema';
import type { CounterpartRequest } from '@palettediverge/palette-schema/counterpart';
import type { AccentSuggestionReport } from '@palettediverge/palette-schema/counterpart-diagnostics';
import { closestAnchor } from './anchors.ts';
import { counterpartInput, counterpartInputHash, targetRequest, verifyCounterpartSource } from './counterpart.ts';
import { collectCandidates, distance, engineVersion } from './exploration.ts';
import { mapToGamut } from './generation.ts';
import { neutralChroma, projectChecks } from './project-integration.ts';
import { strictAccentPreflight } from './strict-preflight.ts';
import { updateThemePair } from './theme-pairing.ts';

const toOklch = converter('oklch');
const lightnessStep = 0.005;
// 總試算上限：預檢一個主色或評估一個候選各算一次。
const trialLimit = 4096;
// 每個主色只取前 128 個取樣序號：邊界附近的主色可能只有零星候選合格，若各用滿 512 次，
// 八個主色就耗盡上限，較遠處的可行解會被漏掉（30 組配方加上四種表面的文字規則實測）。
const candidatesPerAccent = 128;

export type AccentSuggestionOutcome = { report: AccentSuggestionReport; pairs: ThemePair[] };

// 沿明度雙向列出整個範圍的主色，色相固定；超出色域時由 mapToGamut 降低彩度，近中性色一律取無彩。
// 量化後重複或等於原主色的格點不列入；依最終 HEX 與原主色的 OKLab 色差由近到遠，同色差保留由暗到亮的順序。
function accentVariants(original: string) {
  const { l, c, h = 0, alpha } = toOklch(original)!;
  const steps = Math.ceil(1 / lightnessStep);
  const hexes = new Set<string>();
  for (let step = -steps; step <= steps; step++) {
    const lightness = l + step * lightnessStep;
    if (lightness >= 0 && lightness <= 1) hexes.add(mapToGamut({ mode: 'oklch', l: lightness, c: c < neutralChroma ? 0 : c, h, alpha }).hex);
  }
  // 不透明的 8 位寫法（#rrggbbff）會產生同色的 6 位格點，也算原主色。
  hexes.delete(original);
  if (original.length === 9 && original.endsWith('ff')) hexes.delete(original.slice(0, 7));
  return [...hexes].map((accent) => ({ accent, colorDifference: closestAnchor(accent, [original])!.distance, lightnessChange: toOklch(accent)!.l - l }))
    .sort((left, right) => left.colorDifference - right.colorDifference);
}

// 只在使用者明確要求時執行：保留來源與嚴格策略的取樣（同 seed、同序號的其他角色），只換主色後重驗所有必要條件。
// 由近到遠逐一嘗試，先以預檢略過必然無解的主色；合格者依色差、取樣序收下，並維持新側之間的距離門檻。
// 結果只代表此搜尋範圍內最接近者，不宣稱為全域最佳，也不併入嚴格推薦的組數。
export function suggestAccents(request: CounterpartRequest): AccentSuggestionOutcome {
  if (request.strategy !== 'strict') throw new ContractError('INVALID_INPUT', 'Accent suggestions apply only to the strict strategy.');
  const { kept } = verifyCounterpartSource(request);
  const target = targetRequest(request, kept);
  const original = kept.tokens.accent.hex;
  const variants = accentVariants(original);
  const chosen: { palette: Palette; candidate: number; variant: (typeof variants)[number] }[] = [];
  const search = { step: lightnessStep, limit: trialLimit, candidatesPerAccent, trials: 0, accents: variants.length, infeasible: 0, sampled: 0 };
  const totals = { generated: 0, rejectedContrast: 0, rejectedSimilarity: 0 };
  let stopped: AccentSuggestionReport['search']['stopped'] = 'range';
  for (const variant of variants) {
    // 至少要能預檢並評估一個候選，否則視為已達上限。
    const remaining = trialLimit - search.trials - 1;
    if (remaining < 1) {
      stopped = 'limit';
      break;
    }
    search.trials++;
    const locked = { ...target, locks: { accent: variant.accent } };
    if (strictAccentPreflight(locked).outcome === 'infeasible') {
      search.infeasible++;
      continue;
    }
    const candidates = Math.min(request.candidates, candidatesPerAccent, remaining);
    const collected = collectCandidates({ ...locked, candidates });
    search.trials += candidates;
    search.sampled++;
    totals.generated += candidates;
    totals.rejectedContrast += collected.rejectedContrast;
    totals.rejectedSimilarity += collected.rejectedSimilarity;
    for (const { index, palette } of collected.eligible) {
      if (chosen.length === request.count) break;
      if (chosen.some((entry) => distance(entry.palette.fingerprint, palette.fingerprint) < request.minDistance)) totals.rejectedSimilarity++;
      else chosen.push({ palette, candidate: index, variant });
    }
    if (chosen.length === request.count) {
      stopped = 'filled';
      break;
    }
  }
  const profile = request.integration?.modes[target.mode];
  const keptDiagnostics = {
    generated: 1, valid: 1, rejectedContrast: 0, rejectedSimilarity: 0, requested: 1, returned: 1,
    warnings: [`Kept the selected ${kept.mode} palette ${kept.id}; it was revalidated, not regenerated.`],
  };
  const pairs = chosen.map(({ palette, variant: { accent, colorDifference } }) => {
    const adjusted = {
      ...totals, valid: totals.generated - totals.rejectedContrast, requested: request.count, returned: chosen.length,
      warnings: [`Accent adjusted from ${original} to ${accent} (OKLab difference ${colorDifference.toFixed(4)}) by lightness search; this is not a strict result.`],
    };
    return updateThemePair({
      schemaVersion: 1, strategy: 'paired', anchors: [original], engineVersion,
      diagnostics: kept.mode === 'dark' ? { dark: keptDiagnostics, light: adjusted } : { dark: adjusted, light: keptDiagnostics },
    }, kept.mode === 'dark' ? kept : palette, kept.mode === 'dark' ? palette : kept);
  });
  return {
    pairs,
    report: {
      schemaVersion: 1, engineVersion, input: counterpartInput(request, kept), strategy: 'accent-lightness', original,
      search: { ...search, stopped },
      suggestions: chosen.map(({ palette, candidate, variant }, index) => ({
        rank: index + 1, pairId: pairs[index].pairId,
        dark: { id: pairs[index].dark.id, tokenHash: pairs[index].dark.tokenHash }, light: { id: pairs[index].light.id, tokenHash: pairs[index].light.tokenHash },
        ...variant, candidate,
        checks: [
          ...palette.contrast.filter(({ foreground }) => /^(?:onA|a)ccent(?:Hover|Active)?$/.test(foreground))
            .map(({ foreground, background, state, ratio, required }) => ({ rule: 'contrast', foreground, background, state, ratio, required: required as 3 | 4.5 })),
          ...(profile ? projectChecks(palette, profile).checks : [])
            // 帶 hex 的是與主色同名的固定色；usage 為 fill 的是 split 主色，比值只供審閱、不要求達標。
            .filter(({ foreground, background, ratio, hex, usage }) => foreground === 'accent' && background && ratio !== undefined && !hex && usage !== 'fill')
            .map(({ id, foreground, background, state, ratio, required }) => ({ rule: id, foreground, background: background!, state, ratio: ratio!, required: required! })),
        ],
      })),
    },
  };
}

// 確認建議的唯一入口：目前的來源、限制與 seed 必須與搜尋時相同，否則拒絕並要求重算，避免用舊建議建立新配對。
export function acceptAccentSuggestion({ report, pairs }: AccentSuggestionOutcome, rank: number, current: CounterpartRequest): ThemePair {
  if (counterpartInputHash(current) !== report.input.hash) {
    throw new ContractError('INVALID_INPUT', 'The source, constraints or seed changed. Search again before using an accent suggestion.');
  }
  const pair = pairs[rank - 1];
  if (!pair) throw new ContractError('INVALID_INPUT', `No accent suggestion ${rank}.`);
  return pair;
}
