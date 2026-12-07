import type { Palette, ProjectPalette } from '@palettediverge/palette-schema';
import { projectContrast, projectSurfaceColor } from './contrast.ts';

export type ComponentCheck = {
  component: 'link' | 'primaryButton' | 'accentAsText' | 'statusBadge' | 'fixedColor';
  foreground: string; background: string;
  ratio: number; required: 3 | 4.5;
  source: 'required' | 'project' | 'reference';
  pass: boolean;
};

const statuses = ['Success', 'Warning', 'Danger', 'Info'] as const;

// 依元件重排既有結果供審閱；只有未驗證的主色文字用途才現算參考值，不改變任何通過判定。
// project 須是同一色票的檢查結果，身分比對由呼叫端負責。
export function componentChecks(palette: Palette, project?: ProjectPalette): ComponentCheck[] {
  // 逐欄抄錄原結果，避免重算造成與報告不一致；呼叫處只挑帶有對比值的列。
  const row = (component: ComponentCheck['component'], source: ComponentCheck['source'],
    { foreground, background, ratio, required, pass }: { foreground: string; background?: string; ratio?: number; required?: number; pass: boolean },
  ): ComponentCheck => ({ component, foreground, background: background!, ratio: ratio!, required: required as 3 | 4.5, source, pass });
  const checks = project?.checks ?? [];
  const textUsage = checks.filter(({ id }) => id.startsWith('textUsage.accent.'));
  return [
    ...palette.contrast.filter(({ foreground }) => foreground === 'link').map((check) => row('link', 'required', check)),
    row('primaryButton', 'required', palette.contrast.find(({ foreground, background, state }) =>
      foreground === 'onAccent' && background === 'accent' && state === 'default')!),
    ...(textUsage.length ? textUsage.map((check) => row('accentAsText', 'project', check))
      : (['background', 'surface', 'surfaceRaised'] as const).map((background) => {
        const ratio = projectContrast(palette.tokens.accent.hex, projectSurfaceColor(palette, background));
        return row('accentAsText', 'reference', { foreground: 'accent', background, ratio, required: 4.5, pass: ratio >= 4.5 });
      })),
    // 後台角色的徽章畫在淡底上，有衍生角色時就不再以實色徽章的結果代表。
    ...statuses.map((status) => {
      const name = status.toLowerCase();
      return project?.derivedTokens
        ? row('statusBadge', 'project', checks.find(({ id }) => id === `admin.${name}Text.${name}Subtle`)!)
        : row('statusBadge', 'required', palette.contrast.find(({ foreground, background }) =>
          foreground === `on${status}` && background === name)!);
    }),
    // awayFrom 的色相檢查沒有 hex，不屬於固定色本身的對比列。
    ...checks.filter(({ hex }) => hex).map((check) => row('fixedColor', 'project', check)),
  ];
}
