import { distanceRoles } from '@palettediverge/palette-schema';
import type { History, PaletteFingerprint } from '@palettediverge/palette-schema';

// 保留配對中的兩份同模式指紋；比對資料取自保存的色碼，不採信交換檔的衍生值。
export function rejectedFingerprints(history: History): PaletteFingerprint[] {
  return history.entries.filter(({ status }) => status === 'rejected').flatMap(({ theme }) => {
    const palettes = 'pairId' in theme ? [theme.dark, theme.light] : [theme];
    return palettes.map(({ id, mode, tokens }) => ({
      id, mode,
      roles: Object.fromEntries(distanceRoles.map((role) => [role, tokens[role].hex])) as PaletteFingerprint['roles'],
    }));
  });
}
