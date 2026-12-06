import { converter } from 'culori';
import type { Palette } from '@palettediverge/palette-schema';
import { distance } from './exploration.ts';
import { neutralChroma } from './project-integration.ts';

const toOklch = converter('oklch');
const names = {
  en: ['red', 'orange', 'yellow', 'yellow-green', 'green', 'jade', 'cyan', 'sky blue', 'blue', 'indigo', 'violet', 'rose'],
  'zh-TW': ['紅', '橙', '黃', '黃綠', '綠', '翠綠', '青', '天藍', '藍', '靛', '紫', '玫紅'],
};
export type SummaryLanguage = keyof typeof names;

// 候選確定後才分類；語系與近鄰資訊都不參與色票身分或篩選。
export function summarizeCandidates(palettes: readonly Palette[], language: SummaryLanguage = 'en') {
  return palettes.map((palette, index) => {
    const background = toOklch(palette.tokens.background.hex)!;
    const accent = toOklch(palette.tokens.accent.hex)!;
    const backgroundHue = background.c < neutralChroma ? null : background.h ?? 0;
    const accentHue = accent.c < neutralChroma ? null : accent.h ?? 0;
    const backgroundChroma = background.c < neutralChroma ? 'neutral' : background.c < 0.05 ? 'low' : 'high';
    const neutral = language === 'en' ? 'neutral' : '中性';
    const bgName = backgroundHue === null ? neutral : names[language][Math.floor(backgroundHue / 30)];
    const accentName = accentHue === null ? neutral : names[language][Math.floor(accentHue / 30)];
    let nearest: { id: string; distance: number } | undefined;
    for (const [otherIndex, other] of palettes.entries()) {
      if (otherIndex === index || other.mode !== palette.mode) continue;
      const separation = distance(palette.fingerprint, other.fingerprint);
      if (!nearest || separation < nearest.distance) nearest = { id: other.id, distance: separation };
    }
    const label = language === 'en' ? `${bgName} background · ${accentName} accent` : `${bgName}底・${accentName}主色`;
    return { id: palette.id, mode: palette.mode, backgroundHue, accentHue, backgroundChroma, label, ...(nearest && { nearest }) };
  });
}

export type CandidateSummary = ReturnType<typeof summarizeCandidates>[number];
