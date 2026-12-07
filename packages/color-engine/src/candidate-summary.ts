import { converter } from 'culori';
import type { Palette, ProjectPalette } from '@palettediverge/palette-schema';
import { componentChecks } from './component-checks.ts';
import { distance } from './exploration.ts';
import { neutralChroma } from './project-integration.ts';

const toOklch = converter('oklch');
const names = {
  en: ['red', 'orange', 'yellow', 'yellow-green', 'green', 'jade', 'cyan', 'sky blue', 'blue', 'indigo', 'violet', 'rose'],
  'zh-TW': ['紅', '橙', '黃', '黃綠', '綠', '翠綠', '青', '天藍', '藍', '靛', '紫', '玫紅'],
};
// 依背景 OKLCH L 由暗到亮分三段：< 0.2、< 0.3、其餘。
const lightnessWords = { en: ['deep', 'dim', 'muted'], 'zh-TW': ['深', '暗', '灰'] };
export type SummaryLanguage = keyof typeof names;

// 候選確定後才分類；語系與近鄰資訊都不參與色票身分或篩選。
// 同模式內標籤相同的整組先加背景明度詞以區分，仍相同才依候選順序加數字；只改標籤，不改色票或順序。
// 專案檢查只套用 id、mode、tokenHash 皆相符者，編輯過的色票退回參考值。
export function summarizeCandidates(palettes: readonly Palette[], language: SummaryLanguage = 'en',
  project?: readonly ProjectPalette[]) {
  const drafts = palettes.map((palette, index) => {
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
    const lightness = background.l < 0.2 ? 0 : background.l < 0.3 ? 1 : 2;
    const outcome = project?.find(({ id, mode, tokenHash }) => id === palette.id && mode === palette.mode && tokenHash === palette.tokenHash);
    const accentRows = componentChecks(palette, outcome).filter(({ component }) => component === 'accentAsText');
    const accentText = { source: accentRows[0].source as 'project' | 'reference',
      minRatio: Math.min(...accentRows.map(({ ratio }) => ratio)), pass: accentRows.every(({ pass }) => pass) };
    return { mode: palette.mode, bgName, accentName, lightness,
      summary: { id: palette.id, mode: palette.mode, backgroundHue, accentHue, backgroundChroma, accentText, ...(nearest && { nearest }) } };
  });
  // 標籤組合集中於此；加詞時放在背景名稱之後（en 則置於最前），與既有格式一致。
  const compose = (draft: (typeof drafts)[number], word?: string) => language === 'en'
    ? `${word ? `${word} ` : ''}${draft.bgName} background · ${draft.accentName} accent`
    : `${draft.bgName}${word ?? ''}底・${draft.accentName}主色`;
  const plain = drafts.map((draft) => compose(draft));
  const plainKeys = drafts.map(({ mode }, index) => `${mode}\n${plain[index]}`);
  const plainCounts = countKeys(plainKeys);
  const worded = drafts.map((draft, index) => plainCounts.get(plainKeys[index])! > 1
    ? compose(draft, lightnessWords[language][draft.lightness]) : plain[index]);
  const wordedKeys = drafts.map(({ mode }, index) => `${mode}\n${worded[index]}`);
  const wordedCounts = countKeys(wordedKeys);
  const ordinals = new Map<string, number>();
  return drafts.map(({ summary }, index) => {
    const key = wordedKeys[index];
    if (wordedCounts.get(key)! === 1) return { ...summary, label: worded[index] };
    const ordinal = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, ordinal);
    return { ...summary, label: ordinal === 1 ? worded[index] : `${worded[index]} ${ordinal}` };
  });
}

// 計算各鍵出現次數；只在本檔的重複偵測使用。
function countKeys(keys: readonly string[]) {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

export type CandidateSummary = ReturnType<typeof summarizeCandidates>[number];
