import { distance, explore, exploreThemeRequest, matchStyle, styleProfileFromColors } from '../packages/color-engine/src/index.ts';
import { parseThemeRequest } from '../packages/palette-schema/src/index.ts';
import type { Mode, Palette, StyleTargets } from '../packages/palette-schema/src/index.ts';
import type { ReferenceCatalog } from '../packages/palette-schema/src/references.ts';

type Style = ReferenceCatalog['styles'][number];
const budget = { candidates: 512, minDistance: 0.06 };

// 替換主色情境用的固定新主色：取同模式另一個 seed 生成的第一組主色，確保它在該模式能通過鎖色的對比，
// 量到的是風格偏好的效果，而不是新主色本身無法鎖定造成的不足。
export function replacementPrimary(mode: Mode, seed: string) {
  return explore({ schemaVersion: 1, mode, seed: `${seed}:primary`, count: 1, candidates: 128 }).palettes[0].tokens.accent.hex;
}

// 單次量測：足額、組內最小距離與相對目標的平均及最佳偏差；無法比較的組不計入平均。
function measure(palettes: Palette[], requested: number, targets: StyleTargets) {
  const deviations = palettes.map((palette) => matchStyle(targets, palette).deviation).filter((value): value is number => value !== null);
  const pairs = palettes.flatMap((left, index) => palettes.slice(index + 1).map((right) => distance(left.fingerprint, right.fingerprint)));
  const round = (value: number) => Number(value.toFixed(4));
  return {
    returned: palettes.length, requested,
    minDistance: pairs.length ? round(Math.min(...pairs)) : null,
    meanDeviation: deviations.length ? round(deviations.reduce((total, value) => total + value, 0) / deviations.length) : null,
    bestDeviation: deviations.length ? round(Math.min(...deviations)) : null,
  };
}

// 同預算、同 seed 比較啟用前後：自由生成與鎖定替換主色兩種情境，只有 styleProfile 不同。
export function compareStyle(style: Style) {
  const version = style.versions.find(({ version: kind }) => kind === 'suggested') ?? style.versions[0];
  const colors = Object.fromEntries(style.colors.filter(({ role }) => role).map(({ role, hex }) => [role, hex]));
  const targets = styleProfileFromColors(version.mode, colors);
  const primary = replacementPrimary(version.mode, version.seed);
  const scenarios = { free: {}, newPrimary: { locks: { accent: primary } } };
  return {
    id: style.id, mode: version.mode, seed: version.seed, count: version.count, primary, targets,
    scenarios: Object.fromEntries(Object.entries(scenarios).map(([name, extra]) => {
      const request = { schemaVersion: 1, mode: version.mode, seed: version.seed, count: version.count, ...budget, ...extra };
      const run = (styleProfile?: object) => {
        const result = exploreThemeRequest(parseThemeRequest({ ...request, ...(styleProfile && { styleProfile }) }));
        return measure('palettes' in result ? result.palettes : [], version.count, targets);
      };
      return [name, { off: run(), on: run({ schemaVersion: 1, modes: { [version.mode]: targets } }) }];
    })),
  };
}

// 交付量測表：只收可散布來源的現行風格，與 Explorer 可選的風格一致；數量由索引決定，不寫死。
export function styleProfileReport(catalog: ReferenceCatalog) {
  const bundled = new Set(catalog.sources.filter(({ distribution }) => distribution === 'bundle').map(({ id }) => id));
  return { schemaVersion: 1, budget, styles: catalog.styles.filter(({ source }) => bundled.has(source.ref)).map(compareStyle) };
}
