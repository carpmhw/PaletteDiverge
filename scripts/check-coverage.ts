import assert from 'node:assert/strict';
import { arch, cpus, platform } from 'node:os';
import { distance, engineVersion, explore } from '../packages/color-engine/src/index.ts';
import type { Mode } from '../packages/palette-schema/src/index.ts';

// 用獨立的 WCAG 公式驗證引擎結果；此基準的生成色均為不透明 sRGB。
function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/);
  const linear = [1, 3, 5].map((offset) => {
    const encoded = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

// 分開量測兩種模式，不讓其中一種的成功掩蓋另一種不足。
function check(mode: Mode, prefix: string) {
  const durations: number[] = [];
  const distances: number[] = [];
  const coverage = {
    background: { bins: new Set<number>(), neutral: 0 },
    accent: { bins: new Set<number>(), neutral: 0 },
  };
  let complete = 0;
  let generated = 0;
  let valid = 0;
  for (let index = 0; index < 50; index++) {
    const seed = `${prefix}-${String(index).padStart(2, '0')}`;
    const started = performance.now();
    const { palettes, diagnostics } = explore({ schemaVersion: 1, mode, seed });
    durations.push(performance.now() - started);
    if (palettes.length === 12) complete++;
    generated += diagnostics.generated;
    valid += diagnostics.valid;
    for (const [position, palette] of palettes.entries()) {
      for (const value of Object.values(palette.tokens)) assert.match(value.hex, /^#[0-9a-f]{6}$/);
      for (const { foreground, background, required } of palette.contrast) {
        const left = luminance(palette.tokens[foreground].hex);
        const right = luminance(palette.tokens[background].hex);
        assert.ok((Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05) >= required, `${seed}: ${foreground}/${background}`);
      }
      for (const role of ['background', 'accent'] as const) {
        const [, chroma, hue] = palette.tokens[role].oklch.slice(6, -1).split(' ').map(Number);
        if (chroma < 0.02) coverage[role].neutral++;
        else coverage[role].bins.add(Math.floor(hue / 30) % 12);
      }
      for (const other of palettes.slice(position + 1)) {
        const separation = distance(palette.fingerprint, other.fingerprint);
        assert.ok(separation >= 0.06, `${seed}: ${separation}`);
        distances.push(separation);
      }
    }
  }

  const p95Ms = durations.sort((a, b) => a - b)[47];
  const report = {
    engineVersion, node: process.version, environment: `${platform()} ${arch()}; ${cpus()[0]?.model}`,
    mode, seedRange: `${prefix}-00…49`, generated, valid, eligibleRate: valid / generated,
    full: complete, insufficient: 50 - complete,
    background: { bins: coverage.background.bins.size, neutral: coverage.background.neutral },
    accent: { bins: coverage.accent.bins.size, neutral: coverage.accent.neutral },
    minimumDistance: Math.min(...distances),
    averageDistance: distances.reduce((sum, value) => sum + value, 0) / distances.length,
    p95Ms,
  };
  console.log(JSON.stringify(report, null, 2));
  assert.ok(complete >= 45, `${complete}/50 seeds met the default target`);
  assert.ok(coverage.background.bins.size >= 10 && coverage.accent.bins.size >= 10, 'insufficient hue coverage');
  assert.ok(p95Ms <= 3000, 'exploration p95 exceeds 3000 ms');
}

check('dark', 'v1-coverage');
check('light', 'v2-coverage');
