import { converter } from 'culori';
import type { Oklab } from 'culori';
import {
  ContractError, distanceRoles, paletteSchema, parseExplorationRequest,
} from '@palettediverge/palette-schema';
import type {
  ExplorationRequest, ExplorationResult, Palette, PaletteFingerprint, TokenRole,
} from '@palettediverge/palette-schema';
import manifest from '../package.json' with { type: 'json' };
import { validateTokens } from './contrast.ts';
import { candidatesFor, mapToGamut } from './generation.ts';
import { paletteIdentity } from './reproducibility.ts';

export const engineVersion = manifest.version;
const toLab = converter('oklab');
const weights = [0.30, 0.20, 0.25, 0.15, 0.10];

// 以最終 HEX 計算角色座標，可重用在整輪歷史排除與候選選取。
function vector(fingerprint: PaletteFingerprint): Oklab[] {
  return distanceRoles.map((role) => toLab(fingerprint.roles[role])!);
}

// 使用配色角色權重，不以任意平均候選所有顏色來代表視覺差異。
function vectorDistance(left: Oklab[], right: Oklab[]): number {
  return left.reduce((total, { l, a, b }, index) => {
    const other = right[index];
    return total + weights[index] * Math.hypot(l - other.l, a - other.a, b - other.b);
  }, 0);
}

// 目前的角色距離只在同一模式有意義，不給跨模式結果套用同一門檻。
export function distance(left: PaletteFingerprint, right: PaletteFingerprint): number {
  if (left.mode !== right.mode) throw new RangeError('Palette distance requires matching modes.');
  return vectorDistance(vector(left), vector(right));
}

type PaletteSource = Pick<Palette, 'schemaVersion' | 'mode' | 'seed' | 'strategy' | 'harmony'>;

// 色碼改變後重新產生 fingerprint、ID 與報告，匯入和手動編輯不可沿用舊的合格標記。
export function buildPalette(
  source: PaletteSource,
  tokens: Palette['tokens'],
  contrast = validateTokens(tokens),
  version = engineVersion,
): Palette {
  const roles = Object.fromEntries(Object.entries(tokens).map(([role, value]) => [role, value.hex]));
  const { id, tokenHash } = paletteIdentity(source.mode, roles, version);
  return {
    schemaVersion: source.schemaVersion,
    mode: source.mode,
    seed: source.seed,
    strategy: source.strategy,
    harmony: source.harmony,
    id, tokenHash, engineVersion: version, tokens, contrast,
    fingerprint: {
      id, mode: source.mode,
      roles: {
        background: roles.background, surface: roles.surface, accent: roles.accent,
        accentSecondary: roles.accentSecondary, text: roles.text,
      },
    },
  };
}

// 匯入時以最終 HEX 為真值重建衍生欄位，保留來源引擎版本供稽核與重現。
export function importPalette(input: unknown): Palette {
  const palette = paletteSchema.parse(input);
  if (palette.mode !== 'dark') throw new ContractError('MODE_NOT_SUPPORTED', 'Light mode is not supported.');
  const tokens = Object.fromEntries(
    Object.entries(palette.tokens).map(([role, { hex }]) => [role, { ...mapToGamut(hex), hex }]),
  ) as Record<TokenRole, Palette['tokens'][TokenRole]>;
  return buildPalette(palette, tokens, validateTokens(tokens), palette.engineVersion);
}

// 核心入口驗證未知值一次，再將所有預設與鎖定交給生成流程。
export function explore(input: unknown): ExplorationResult {
  return exploreRequest(parseExplorationRequest(input));
}

// 先驗對比及歷史，再依 max-min 選取；同分保留 seed 決定的生成順序。
export function exploreRequest(request: ExplorationRequest & { mode: 'dark' }): ExplorationResult {
  const history = (request.exclude ?? []).filter(({ mode }) => mode === request.mode).map(vector);
  const eligible: { palette: Palette; samples: Oklab[]; nearest: number }[] = [];
  const ids = new Set<string>();
  const failures = new Map<string, number>();
  let rejectedContrast = 0;
  let rejectedSimilarity = 0;
  for (const tokens of candidatesFor(request)) {
    const contrast = validateTokens(tokens);
    const failed = contrast.filter((pair) => !pair.pass);
    if (failed.length > 0) {
      rejectedContrast++;
      for (const { foreground, background } of failed) {
        const key = `${foreground} / ${background}`;
        failures.set(key, (failures.get(key) ?? 0) + 1);
      }
      continue;
    }
    const palette = buildPalette(request, tokens, contrast);
    const samples = vector(palette.fingerprint);
    if (ids.has(palette.id) || history.some((excluded) => vectorDistance(samples, excluded) < request.minDistance)) {
      rejectedSimilarity++;
      continue;
    }
    ids.add(palette.id);
    eligible.push({ palette, samples, nearest: Infinity });
  }

  const palettes: Palette[] = [];
  let remaining = eligible;
  while (remaining.length > 0 && palettes.length < request.count) {
    let best = 0;
    for (let index = 1; index < remaining.length; index++) {
      if (remaining[index].nearest > remaining[best].nearest) best = index;
    }
    const [selected] = remaining.splice(best, 1);
    palettes.push(selected.palette);
    remaining = remaining.filter((candidate) => {
      candidate.nearest = Math.min(candidate.nearest, vectorDistance(selected.samples, candidate.samples));
      if (candidate.nearest >= request.minDistance) return true;
      rejectedSimilarity++;
      return false;
    });
  }

  const warnings: string[] = [];
  if (palettes.length < request.count) {
    const commonFailures = [...failures].sort((left, right) => right[1] - left[1])
      .slice(0, 4).map(([key, count]) => `${key} (${count})`).join(', ');
    const lockHint = request.locks ? ' Review locked colors shown in failing pairs.' : '';
    warnings.push(
      `Returned ${palettes.length}/${request.count} palettes within the candidate budget.`
      + (commonFailures ? ` Frequent contrast failures: ${commonFailures}.${lockHint}` : ''),
    );
  }
  return {
    palettes,
    diagnostics: {
      generated: request.candidates,
      valid: request.candidates - rejectedContrast,
      rejectedContrast,
      rejectedSimilarity,
      requested: request.count,
      returned: palettes.length,
      warnings,
    },
  };
}
