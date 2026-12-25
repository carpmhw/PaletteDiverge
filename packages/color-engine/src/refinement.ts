import { converter } from 'culori';
import type { Oklch } from 'culori';
import { chartRoles, ContractError, requestSchema, tokenRoles } from '@palettediverge/palette-schema';
import type { Palette, ProjectCheck, ThemePair, TokenRole } from '@palettediverge/palette-schema';
import type { ContrastFailure, RuleFailure } from '@palettediverge/palette-schema/counterpart-diagnostics';
import type { RefinementAction, RefinementReport, RefinementRequest, UnresolvedCheck } from '@palettediverge/palette-schema/refinement';
import { closestAnchor } from './anchors.ts';
import { contrastSources, validateTokens } from './contrast.ts';
import { buildPalette, engineVersion, recordContrastFailures, recordRuleFailures, restorePalette } from './exploration.ts';
import { candidatesFor, mapToGamut } from './generation.ts';
import { adjustChartHues, neutralChroma, projectCheckSources, projectChecks } from './project-integration.ts';
import { canonicalHash, canonicalJson, seededRandom } from './reproducibility.ts';
import { updateThemePair } from './theme-pairing.ts';

type Tokens = Palette['tokens'];
type Failed = { contrast: Palette['contrast']; rules: ProjectCheck[] };
export type RefinementOutcome = { report: RefinementReport; drafts: (Palette | ThemePair)[] };

const toOklch = converter('oklch');
const statusFills = ['success', 'warning', 'danger', 'info'] as const;
// 冷暖以這兩個色相為極點；移動到極點為止，不會越過。
const poles = { warm: 60, cool: 240 } as const;
const lightnessStep = 0.005;

// 依最終 HEX 重建來源兩側，不採信檔案中的識別與通過旗標；未選側之後原樣沿用這份重建結果。
function restoreSource({ source, target }: Pick<RefinementRequest, 'source' | 'target'>) {
  if (!('pairId' in source)) return { theme: restorePalette(source), side: restorePalette(source) };
  const { dark, light, ...rest } = source as ThemePair;
  const theme = updateThemePair(rest, restorePalette(dark), restorePalette(light));
  return { theme, side: theme[target] as Palette, other: theme[target === 'dark' ? 'light' : 'dark'] as Palette };
}

// 決定結果的所有輸入：來源以重建後的識別代表，涵蓋配對兩側的實際色值。
function refinementInput(request: RefinementRequest, theme: Palette | ThemePair, side: Palette): RefinementReport['input'] {
  const { target, roles, locks, action, seed, candidates, count, minDistance, integration } = request;
  const input = {
    sourceId: 'pairId' in theme ? theme.pairId : theme.id, target, roles, locks, action,
    settings: { seed, candidates, count, minDistance, ...(integration && { profileHash: canonicalHash(integration) }) },
  };
  // harmony 影響取樣，但不在色票識別內。
  return { hash: canonicalHash({ ...input, harmony: side.harmony, engineVersion }), ...input };
}

// 為文字角色選黑或白中最差狀態對比較高者；以固定預覽的實際疊層計算，與生成時的規則相同。
function chooseInk(tokens: Tokens, mode: Palette['mode'], roles: readonly TokenRole[]): Tokens {
  if (roles.length === 0) return tokens;
  const [black, white] = ['#000000', '#ffffff'].map((hex) => {
    const inked = { ...tokens, ...Object.fromEntries(roles.map((role) => [role, mapToGamut(hex)])) };
    return { inked, checks: validateTokens(inked, mode) };
  });
  const worst = ({ checks }: typeof black, role: TokenRole) => Math.min(...checks.filter(({ foreground }) => foreground === role).map(({ ratio }) => ratio));
  return { ...tokens, ...Object.fromEntries(roles.map((role) => [role, (worst(black, role) >= worst(white, role) ? black : white).inked[role]])) };
}

// 重生沿用既有取樣器，把範圍外與鎖定的角色全部鎖在來源 HEX，選取的角色才會依實際的鄰色推導。
// 取樣器有三處以整組重抽為前提，局部重生時另行處理：
// - 主色固定時連結與焦點色應跟著主色，圖表色仍須換色相，因此兩者取自同一 seed 的兩輪取樣；
// - 狀態色原本是固定值，改在原語意色相附近變化；
// - 細邊框原本依取樣到的懸停表面推導，改依實際的懸停表面。
function* regenerated(request: RefinementRequest, side: Palette, movable: ReadonlySet<TokenRole>): Generator<Tokens> {
  const { seed, candidates, target: mode } = request;
  const locks = Object.fromEntries(tokenRoles.filter((role) => !movable.has(role)).map((role) => [role, side.tokens[role].hex]));
  const sampling = requestSchema.parse({ schemaVersion: 1, mode, seed, candidates, harmony: side.harmony, locks });
  const branded = !movable.has('accent');
  const charts = branded && chartRoles.some((role) => movable.has(role)) ? candidatesFor(sampling) : undefined;
  const random = seededRandom(`${seed}:refinement`);
  for (const sampled of candidatesFor({ ...sampling, ...(branded && { anchors: [side.tokens.accent.hex] }) })) {
    const tokens = { ...sampled };
    const free = charts?.next().value as Tokens | undefined;
    if (free) for (const role of chartRoles) tokens[role] = free[role];
    // 不論選取哪些角色都取用相同數量的亂數，鎖定其中一個不會改變其他角色的結果。
    for (const role of statusFills) {
      const [lightness, chroma, hue] = [random(), random(), random()];
      if (!movable.has(role)) continue;
      const { l, c, h } = toOklch(sampled[role].hex)!;
      tokens[role] = mapToGamut({ mode: 'oklch', l: l + (lightness - 0.5) * 0.12, c: c * (0.75 + chroma * 0.5), h: ((h ?? 0) + (hue - 0.5) * 28 + 360) % 360 });
    }
    const step = 0.02 + random() * 0.04;
    if (movable.has('borderSubtle') && !movable.has('surfaceHover')) {
      const hover = toOklch(side.tokens.surfaceHover.hex)!;
      tokens.borderSubtle = mapToGamut({ mode: 'oklch', l: hover.l + (mode === 'light' ? -step : step), c: hover.c, h: hover.h });
    }
    yield chooseInk(tokens, mode, statusFills.map((role) => `on${role[0].toUpperCase()}${role.slice(1)}` as TokenRole).filter((role) => movable.has(role)));
  }
}

// 微調只有一組結果。近中性色沒有可靠色相，跳過冷暖與增加彩度；on* 是貼著填色的黑白文字，
// 套用增量只會變灰，因此維持原色，只有填色改變後不足時才改用黑白中較佳者。
function adjusted(action: Extract<RefinementAction, { kind: 'adjust' }>, side: Palette, movable: ReadonlySet<TokenRole>) {
  const tokens = { ...side.tokens };
  const neutral: TokenRole[] = [];
  const inks = [...movable].filter((role) => role.startsWith('on'));
  for (const role of movable) {
    if (inks.includes(role)) continue;
    const { l, c, h = 0, alpha } = toOklch(tokens[role].hex)!;
    const achromatic = c < neutralChroma;
    if (achromatic && (action.chroma > 0 || action.temperature !== 0)) neutral.push(role);
    const arc = ((action.temperature > 0 ? poles.warm : poles.cool) - h + 540) % 360 - 180;
    const next: Oklch = {
      mode: 'oklch', alpha,
      l: Math.min(1, Math.max(0, l + action.lightness)),
      c: Math.max(0, achromatic && action.chroma > 0 ? c : c + action.chroma),
      h: achromatic ? h : (h + Math.sign(arc) * Math.min(Math.abs(arc), Math.abs(action.temperature)) + 360) % 360,
    };
    // 沒有任何實際增量時保留原 token，避免色域映射造成尾位變動。
    if (next.l !== l || next.c !== c || next.h !== h) tokens[role] = mapToGamut(next);
  }
  const failing = new Set(validateTokens(tokens, side.mode).filter(({ pass }) => !pass).map(({ foreground }) => foreground));
  return { tokens: chooseInk(tokens, side.mode, inks.filter((role) => failing.has(role))), neutral };
}

// 由近到遠列出同色相的其他明度；同距離時先試該模式較容易合格的方向（深色提亮、淺色壓暗），最後補上黑白兩端。
function lightnessLadder(hex: string, light: boolean) {
  const { l, c, h, alpha } = toOklch(hex)!;
  const hexes = new Set<string>();
  const steps = Math.ceil(1 / lightnessStep);
  for (let step = 1; step <= steps; step++) {
    for (const direction of light ? [-1, 1] : [1, -1]) {
      const lightness = l + direction * step * lightnessStep;
      if (lightness >= 0 && lightness <= 1) hexes.add(mapToGamut({ mode: 'oklch', l: lightness, c, h, alpha }).hex);
    }
  }
  for (const lightness of [0, 1]) hexes.add(mapToGamut({ mode: 'oklch', l: lightness, c: 0, h: 0, alpha }).hex);
  hexes.delete(hex);
  return hexes;
}

// 局部精修的唯一入口。只有選取且未鎖定的角色會改變；結果取決於這些角色的必要色對與專案規則
// （含衍生角色與半透明底層）都必須通過。與這些角色無關的既有失敗不會改變，不阻擋精修，但一律列在 unresolved。
export function refinePalette(request: RefinementRequest): RefinementOutcome {
  const { target: mode, action } = request;
  const { theme, side, other } = restoreSource(request);
  const movable: ReadonlySet<TokenRole> = new Set(request.roles.filter((role) => !request.locks.includes(role)));
  const profile = request.integration?.modes[mode];
  const contrastFailures = new Map<string, ContrastFailure>();
  const ruleFailures = new Map<string, RuleFailure>();
  const search = { trials: 0, eligible: 0, similar: 0, returned: 0 };

  // 只看來源的透明度即可：不可動的圖層不會變，可動的圖層本身就算涉及。
  const contrastRoles = (check: Palette['contrast'][number]) => contrastSources(side.tokens, check).filter((role) => movable.has(role));
  const ruleRoles = (check: ProjectCheck) => [...projectCheckSources(check, side.tokens, profile!)].filter((role) => movable.has(role));
  const allFailures = (tokens: Tokens): Failed => ({
    contrast: validateTokens(tokens, mode).filter(({ pass }) => !pass),
    rules: profile ? projectChecks({ mode, tokens }, profile).checks.filter(({ pass }) => !pass) : [],
  });
  const original = allFailures(side.tokens);
  const outside: Failed = {
    contrast: original.contrast.filter((check) => contrastRoles(check).length === 0),
    rules: original.rules.filter((check) => ruleRoles(check).length === 0),
  };
  const known = new Set([...outside.contrast, ...outside.rules].map(canonicalJson));
  const blocking = (tokens: Tokens): Failed => {
    const failed = allFailures(tokens);
    return { contrast: failed.contrast.filter((check) => !known.has(canonicalJson(check))), rules: failed.rules.filter((check) => !known.has(canonicalJson(check))) };
  };
  // 與一般生成相同：先看對比，對比合格才計入規則失敗。
  const record = (tokens: Tokens, failed: Failed) => {
    if (failed.contrast.length) recordContrastFailures(contrastFailures, search.trials, tokens, failed.contrast);
    else recordRuleFailures(ruleFailures, search.trials, tokens, profile!, failed.rules);
  };
  const passes = ({ contrast, rules }: Failed) => contrast.length === 0 && rules.length === 0;

  const accepted: Tokens[] = [];
  const changedRoles = (tokens: Tokens) => tokenRoles.filter((role) => tokens[role].hex !== side.tokens[role].hex);
  let neutral: TokenRole[] = [];
  let limited = false;
  if (action.kind === 'regenerate') {
    const fixed = Object.fromEntries(tokenRoles.filter((role) => !movable.has(role)).map((role) => [role, side.tokens[role].hex]));
    // 圖表與狀態色不在整組色票距離的角色內，因此以可動角色中變化最大者判斷是否夠不同。
    const differs = (left: Tokens, right: Tokens) => [...movable].some((role) =>
      closestAnchor(left[role].hex, [right[role].hex])!.distance >= request.minDistance && left[role].hex !== right[role].hex);
    for (const sampled of regenerated(request, side, movable)) {
      const moved = profile && adjustChartHues(sampled, profile, fixed);
      const tokens = moved?.adjusted.length && passes(blocking(moved.tokens)) ? moved.tokens : sampled;
      const failed = blocking(tokens);
      if (!passes(failed)) record(tokens, failed);
      else {
        search.eligible++;
        if (accepted.length < request.count) {
          if ([side.tokens, ...accepted].every((entry) => differs(tokens, entry))) accepted.push(tokens);
          else search.similar++;
        }
      }
      search.trials++;
    }
  } else if (action.kind === 'adjust') {
    const result = adjusted(action, side, movable);
    neutral = result.neutral;
    const failed = blocking(result.tokens);
    if (!passes(failed)) record(result.tokens, failed);
    else {
      search.eligible++;
      if (changedRoles(result.tokens).length) accepted.push(result.tokens);
    }
    search.trials++;
  } else {
    // 逐一找明度最接近的合格值；任一角色無法通過就不交付草稿，避免只修一半卻看似合格。
    // 先看只取決於單一可動角色的檢查，再處理多個文字共同決定的衍生角色，前者未修好時不會牽制其他角色。
    let tokens = side.tokens;
    let solved = true;
    for (const shared of [false, true]) {
      if (!solved) break;
      for (const role of movable) {
        const concerns = (roles: TokenRole[]) => roles.includes(role) && (shared || new Set(roles).size === 1);
        const related = (candidate: Tokens): Failed => {
          const failed = blocking(candidate);
          return { contrast: failed.contrast.filter((check) => concerns(contrastRoles(check))), rules: failed.rules.filter((check) => concerns(ruleRoles(check))) };
        };
        if (passes(related(tokens))) continue;
        let found = false;
        for (const hex of lightnessLadder(tokens[role].hex, mode === 'light')) {
          if (search.trials >= request.candidates) {
            limited = true;
            break;
          }
          const candidate = { ...tokens, [role]: mapToGamut(hex) };
          const failed = related(candidate);
          if (passes(failed)) {
            tokens = candidate;
            found = true;
          } else record(candidate, failed);
          search.trials++;
          if (found) break;
        }
        // 共同決定的檢查可能由下一個文字角色修好，是否成立留給最後的整體檢查。
        if (!shared) solved &&= found;
      }
    }
    if (solved && passes(blocking(tokens))) {
      search.eligible++;
      if (changedRoles(tokens).length) accepted.push(tokens);
    }
  }

  const drafts = accepted.map((tokens) => {
    const palette = buildPalette({ ...side, strategy: 'manual' }, tokens);
    if (!('pairId' in theme)) return palette;
    return updateThemePair(theme, mode === 'dark' ? palette : theme.dark, mode === 'light' ? palette : theme.light);
  });
  search.returned = drafts.length;
  const unresolved = (failed: Failed, palette: Palette): UnresolvedCheck[] => [
    ...failed.contrast.map(({ foreground, background, state, ratio, required }) => ({ mode: palette.mode, rule: 'contrast', foreground, background, state, ratio, required: required as 3 | 4.5 })),
    ...failed.rules.map(({ id, foreground, background, state, ratio, required, reason }) => ({ mode: palette.mode, rule: id, foreground, background, state, ratio, required, reason })),
  ];
  const otherProfile = other && request.integration?.modes[other.mode];
  return {
    drafts,
    report: {
      schemaVersion: 1, engineVersion, input: refinementInput(request, theme, side),
      outcome: drafts.length ? 'ready' : search.eligible ? 'unchanged' : limited ? 'limit' : 'blocked',
      search,
      blocked: { contrast: [...contrastFailures.values()].sort((left, right) => right.count - left.count), rules: [...ruleFailures.values()].sort((left, right) => right.count - left.count) },
      unresolved: [
        ...unresolved(outside, side),
        ...(other ? unresolved({
          contrast: other.contrast.filter(({ pass }) => !pass),
          rules: otherProfile ? projectChecks(other, otherProfile).checks.filter(({ pass }) => !pass) : [],
        }, other) : []),
      ],
      neutral,
      drafts: drafts.map((draft, index) => {
        const palette = 'pairId' in draft ? draft[mode] : draft;
        return { rank: index + 1, id: palette.id, tokenHash: palette.tokenHash, ...('pairId' in draft && { pairId: draft.pairId }), changed: changedRoles(palette.tokens) };
      }),
    },
  };
}

// 確認草稿的唯一入口：來源色值、範圍、動作、設定或規則與產生時不同就拒絕，避免用舊草稿建立候選。
export function acceptRefinement({ report, drafts }: RefinementOutcome, rank: number, current: RefinementRequest): Palette | ThemePair {
  const { theme, side } = restoreSource(current);
  if (refinementInput(current, theme, side).hash !== report.input.hash) {
    throw new ContractError('INVALID_INPUT', 'The source, selection or settings changed. Preview the changes again before creating a candidate.');
  }
  const draft = drafts[rank - 1];
  if (!draft) throw new ContractError('INVALID_INPUT', `No draft ${rank}.`);
  return draft;
}
