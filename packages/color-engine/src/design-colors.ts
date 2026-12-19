import type { TokenRole } from '@palettediverge/palette-schema';
import { contrastRatio, previewPairs } from './contrast.ts';

export type DesignPairResult = { foreground: TokenRole; background: TokenRole; required: number; ratio: number; pass: boolean };
export type DesignPairGap = { foreground: TokenRole; background: TokenRole; required: number; missing: TokenRole[] };
export type DesignColorCheck = { checked: DesignPairResult[]; unverified: DesignPairGap[]; status: 'pass' | 'fail' | 'partial' };

// 匯入原色只有不透明六位 HEX，相鄰兩色直接比；同一前景／底色只在預覽規則中重複狀態時保留第一筆。
const requiredPairs = previewPairs.filter(({ required }) => required > 0)
  .filter((pair, index, all) => all.findIndex(({ foreground, background }) => foreground === pair.foreground && background === pair.background) === index);

// 呼叫端已確認同一模式的角色映射；只算兩端都有值的色對，另一端缺值的列為未驗證，都沒映射的不列出。
// 只有所有必要色對都算得出且通過才是 pass，部分映射最多是 partial，不宣稱整組合格。
export function checkDesignColors(colors: Partial<Record<TokenRole, string>>): DesignColorCheck {
  const checked: DesignPairResult[] = [];
  const unverified: DesignPairGap[] = [];
  for (const { foreground, background, required } of requiredPairs) {
    const front = colors[foreground];
    const back = colors[background];
    if (front && back) {
      const ratio = contrastRatio(front, back);
      checked.push({ foreground, background, required, ratio, pass: ratio >= required });
    } else if (front || back) {
      unverified.push({ foreground, background, required, missing: [foreground, background].filter((role) => !colors[role]) });
    }
  }
  const complete = checked.length === requiredPairs.length;
  return { checked, unverified, status: checked.some(({ pass }) => !pass) ? 'fail' : complete ? 'pass' : 'partial' };
}
