import { adminRolesFor, canonicalJson, contrastUsage, findProjectOutcome, formatRatio, hasProfileAdminRoles, inspectProjectPalette, previewPairs } from '@palettediverge/color-engine';
import { ContractError, adminRoles, chartRoles, derivedRoles, projectSurfaces, tokenRoles } from '@palettediverge/palette-schema';
import type { ContrastResult, CssMapping, DerivedRole, IntegrationProfile, Palette, ProjectCheck, ProjectPalette, ThemePair, TokenRole } from '@palettediverge/palette-schema';

export const exportFormats = ['css', 'json', 'dtcg'] as const;
export type ExportFormat = typeof exportFormats[number];

// 預覽和 CSS 檔共用角色名稱，方便將匯出的 token 直接接到深色範圍。
export function cssVariables(tokens: Palette['tokens']): string {
  return tokenRoles.map((role) => `--${role}: ${tokens[role].hex};`).join('\n  ');
}

// 輸入已通過 palette 契約，輸出以最終 sRGB 色碼作為共同來源。
export function exportPalette(palette: Palette, format: ExportFormat): string {
  switch (format) {
    case 'css':
      return `[data-theme="${palette.mode}"] {\n  ${cssVariables(palette.tokens)}\n}\n`;
    case 'json':
      return `${canonicalJson(palette)}\n`;
    case 'dtcg': {
      const tokens = tokenRoles.map((role) => {
        const source = palette.tokens[role].hex;
        const byte = (offset: number) => Number.parseInt(source.slice(offset, offset + 2), 16);
        return [role, {
          $value: {
            colorSpace: 'srgb',
            components: [byte(1) / 255, byte(3) / 255, byte(5) / 255],
            hex: source.slice(0, 7),
            ...(source.length === 9 && { alpha: byte(7) / 255 }),
          },
        }];
      });
      return `${JSON.stringify({ $type: 'color', ...Object.fromEntries(tokens) }, null, 2)}\n`;
    }
  }
}

// 雙主題 CSS 各有獨立選擇器；DTCG 以模式分組，不把自訂配對資料冒充 DTCG token。
export function exportThemePair(pair: ThemePair, format: ExportFormat): string {
  switch (format) {
    case 'css':
      return `${exportPalette(pair.dark, 'css')}\n${exportPalette(pair.light, 'css')}`;
    case 'json':
      return `${canonicalJson(pair)}\n`;
    case 'dtcg':
      return `${JSON.stringify({
        dark: JSON.parse(exportPalette(pair.dark, 'dtcg')),
        light: JSON.parse(exportPalette(pair.light, 'dtcg')),
      }, null, 2)}\n`;
  }
}

// 匯出前完整驗證所選模式，讓 CLI 和 Explorer 都能先從同一份結果審閱。
// 未對應角色以註解留在每個模式區塊之後，複製貼上單一 CSS 檔時仍看得到缺漏；全數對應時不輸出註解。
export function exportMappedCss(theme: Palette | ThemePair, mapping: CssMapping, profile?: IntegrationProfile) {
  const palettes = 'pairId' in theme ? [theme.dark, theme.light] : [theme];
  const reviews = palettes.map((palette) => {
    const mode = palette.mode;
    const settings = mapping.modes[mode];
    if (!settings) throw new ContractError('INVALID_INPUT', `CSS mapping does not cover ${mode}.`);
    const needsAdmin = settings.variables.some(({ role }) => (adminRoles as readonly (string | undefined)[]).includes(role));
    const project = profile?.modes[mode] ? inspectProjectPalette(palette, profile) : undefined;
    if (project?.checks.some(({ pass }) => !pass) || (project && palette.contrast.some(({ pass }) => !pass))) {
      throw new ContractError('VALIDATION_FAILED', `Project checks failed for ${mode}; CSS was not exported.`);
    }
    // 映射用到後台角色但設定未提供時即時推導；推導值不寫回色票，檢查未過就不匯出。
    // accentText 與 inkOn* 只來自專案設定（split、onText），不即時推導。
    const profiled = hasProfileAdminRoles(project);
    const derived = needsAdmin && !profiled ? adminRolesFor(palette) : undefined;
    if (derived?.checks.some(({ pass }) => !pass)) {
      throw new ContractError('VALIDATION_FAILED', `Admin role checks failed for ${mode}; CSS was not exported.`);
    }
    const derivedTokens = { ...derived?.derivedTokens, ...project?.derivedTokens };
    const adminSource = profiled ? 'profile' as const : derived ? 'derived' as const : undefined;
    const variables = settings.variables.map(({ name, role, hex }) => {
      const color = role ? palette.tokens[role as TokenRole]?.hex ?? derivedTokens[role as DerivedRole] : hex;
      // 色票與後台角色此時必定有值，缺的只可能是需由專案設定啟用的角色。
      if (!color) {
        const setting = role === 'accentText' ? 'accentUsage split' : 'onText';
        throw new ContractError('INVALID_INPUT', `CSS mapping role ${role} requires ${setting} in ${mode}.`);
      }
      return { name, role, hex: color };
    });
    const used = new Set(variables.map(({ role }) => role));
    const optional = derivedRoles.filter((role) => !(adminRoles as readonly DerivedRole[]).includes(role) && derivedTokens[role]);
    const available = [...tokenRoles, ...(adminSource ? adminRoles : []), ...optional];
    return { mode, variables, adminSource, unmapped: available.filter((role) => !used.has(role)) };
  });
  const css = reviews.map(({ mode, variables, unmapped }) => {
    const prefix = mapping.selector === 'root-data-theme' ? ':root' : '';
    const declarations = variables.map(({ name, hex }) => `  ${name}: ${hex};`).join('\n');
    const block = `${prefix}[data-theme="${mode}"] {\n${declarations}\n}\n`;
    return unmapped.length > 0 ? `${block}/* Unmapped ${mode}: ${unmapped.join(', ')} */\n` : block;
  }).join('\n');
  return { css, reviews };
}

export type CssMappingResult = ReturnType<typeof exportMappedCss>;

// 用途分組沿用固定預覽的角色語意；順序即文件順序，讓接手者先看表面與文字，再看操作、狀態與圖表。
const usageGroups: readonly (readonly [string, readonly (readonly [TokenRole, string])[]])[] = [
  ['Surfaces', [['background', 'Page canvas.'], ['surface', 'Panels and cards.'], ['surfaceRaised', 'Dialogs, menus and chart panels.'], ['surfaceHover', 'Hovered rows and controls.']]],
  ['Text', [['text', 'Body text.'], ['textMuted', 'Secondary text such as hints and metadata.'], ['textDisabled', 'Disabled text only; not for content that must be read.']]],
  ['Links', [['link', 'Inline links.']]],
  ['Buttons', [['accent', 'Primary button fill.'], ['accentHover', 'Primary button fill on hover.'], ['accentActive', 'Primary button fill while pressed.'],
    ['onAccent', 'Text and icons on primary button fills.'], ['accentSecondary', 'Selected item fill.'], ['onAccentSecondary', 'Text on selected item fills.']]],
  ['Focus', [['focusRing', 'Keyboard focus indicator.']]],
  ['Borders', [['borderInteractive', 'Borders of inputs and controls.'], ['borderSubtle', 'Decorative dividers.']]],
  ['Status', (['success', 'warning', 'danger', 'info'] as const).flatMap((status) => [
    [status, `${status[0].toUpperCase()}${status.slice(1)} status fill.`] as const,
    [`on${status[0].toUpperCase()}${status.slice(1)}` as TokenRole, `Text on ${status} fills.`] as const,
  ])],
  ['Charts', chartRoles.map((role) => [role, 'Data series on chart panels.'] as const)],
];
// 這些角色在基礎檢查中只驗證為填色；文字用途須有專案檢查才算有證據。
const fillRoles: readonly TokenRole[] = ['accent', 'accentHover', 'accentActive', 'accentSecondary', 'success', 'warning', 'danger', 'info', ...chartRoles];

// 識別碼放進行內程式碼前移除可跳出程式碼或換行的字元；與既有標頭的處理一致。
const safe = (text: string) => text.replace(/[\r\n`<>]/g, ' ');
// 一般文字（例如含使用者規則 ID 的原因）逐字跳脫 Markdown 標記，避免插入標題、連結或強調。
const plain = (text: string) => text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]()#|<>!~]/g, '\\$&');

// 從 OKLCH 字串取出亮度、彩度與色相；彩度低於 0.02 視為中性，不報色相。
function describeColor(oklch: string) {
  const [l, c, h] = oklch.slice(6, -1).split(' ').map(Number);
  const tone = c < 0.02 ? 'neutral' : c < 0.08 ? 'muted' : 'vivid';
  return { l: l.toFixed(2), c: c.toFixed(2), h: Math.round(h), tone };
}

// 一筆對比證據：用途取自引擎對該色對的判讀，比值依既有規則捨去，判定仍用原值。
function evidence(label: string, background: string, state: string | undefined, ratio: number, required: number | undefined, pass: boolean) {
  const where = `${label} on \`${safe(background)}\`${state && state !== 'default' ? ` (${state})` : ''}`;
  return `${where}: ${formatRatio(ratio)} ${required ? `(needs ${required}) ${pass ? 'Pass' : 'Fail'}` : '(no requirement)'}`;
}

// 基礎色對以引擎的用途分類命名；焦點環與圖表色另以 Focus、Graphic 標示，避免被讀成一般邊框。
function baseEvidence(check: ContrastResult) {
  const usage = contrastUsage(check);
  const label = check.state === 'focus' ? 'Focus' : (chartRoles as readonly TokenRole[]).includes(check.foreground) ? 'Graphic'
    : usage === 'decor' ? 'Decorative' : `${usage[0].toUpperCase()}${usage.slice(1)}`;
  return evidence(label, check.background, check.state, check.ratio, check.required, check.pass);
}

// 專案檢查可能只有判定與原因（色相、彩度規則），沒有比值時改列判定。
function projectEvidence(check: ProjectCheck) {
  if (check.ratio !== undefined && check.background) {
    const usage = check.usage ?? 'text';
    return evidence(`${usage[0].toUpperCase()}${usage.slice(1)}`, check.background, check.state, check.ratio, check.required, check.pass);
  }
  return `${check.pass ? 'Pass' : 'Fail'}${check.reason ? ` — ${plain(check.reason)}` : ''}`;
}

const surfaceList = (surfaces: readonly string[]) => surfaces.map((surface) => `\`${surface}\``).join(', ');

// 文字推薦只採同一前景在同一底色的有效文字檢查；主色段落與衍生角色摘要共用，避免兩處說法不一。
// 未宣告的底色列為未涵蓋，不借用其他底色或另一模式的結果；判定用原始比值，不用截位後的顯示值。
function textSurfaces(project: ProjectPalette, foreground: string) {
  const checks = project.checks.filter((check) => check.foreground === foreground && check.id.startsWith('textUsage.') && check.usage === 'text');
  return {
    passed: checks.filter(({ pass }) => pass).map(({ background }) => background!),
    failed: checks.filter(({ pass }) => !pass).map(({ background }) => background!),
    uncovered: projectSurfaces.filter((surface) => !checks.some(({ background }) => background === surface)),
  };
}

// 填色角色的文字用途：有專案檢查就引用，否則明列未驗證；比值未達一般文字門檻時直接禁止作文字。
// split 只作填色時，accentText 僅推薦到它自己通過的底色；未通過與未涵蓋的底色分開說明。
function textUse(role: TokenRole, checks: readonly ContrastResult[], project?: ProjectPalette) {
  const projectText = project?.checks.filter(({ id, foreground }) => foreground === role && id.startsWith('textUsage.')) ?? [];
  const kind = (chartRoles as readonly TokenRole[]).includes(role) ? 'a graphic' : 'a fill';
  const below = (surfaces: readonly string[]) => [...new Set(checks.filter(({ ratio, background }) => ratio < 4.5 && surfaces.includes(background))
    .map(({ background }) => background))];
  if (!project || projectText.length === 0) {
    const under = checks.filter(({ ratio }) => ratio < 4.5).map(({ background }) => background);
    return `Text use: not verified; checked only as ${kind}.${under.length ? ` Not for ordinary text: below 4.5 on ${surfaceList(under)}.` : ''}`;
  }
  const fills = projectText.filter(({ usage }) => usage === 'fill');
  const notes = [
    ...(fills.length ? [`Project: ${fills.map((check) => `fill only on \`${safe(check.background!)}\` (${formatRatio(check.ratio!)}, text needs 4.5)`).join('; ')}.`] : []),
    ...projectText.filter(({ usage }) => usage !== 'fill').map((check) => `Project ${projectEvidence(check)}.`),
  ];
  if (fills.length) {
    const { passed, failed } = textSurfaces(project, 'accentText');
    const declared = fills.map(({ background }) => background!);
    if (passed.length) notes.push(`Use \`accentText\` for text on ${surfaceList(passed)}.`);
    if (failed.length) notes.push(`No verified text color on ${surfaceList(failed)}; not for ordinary text there.`);
    const missing = declared.filter((surface) => !passed.includes(surface) && !failed.includes(surface));
    if (missing.length) notes.push(`\`accentText\` not verified on ${surfaceList(missing)}.`);
  }
  const uncovered = projectSurfaces.filter((surface) => !projectText.some(({ background }) => background === surface));
  const under = below(uncovered);
  const unknown = uncovered.filter((surface) => !under.includes(surface));
  if (under.length) notes.push(`Not for ordinary text: below 4.5 on ${surfaceList(under)}.`);
  if (unknown.length) notes.push(`Text use on ${surfaceList(unknown)}: not verified.`);
  return notes.join(' ');
}

// 專案段只採用與本色票識別、模式及 token hash 吻合的結果；其餘情況明說未驗證，不推估衍生色。
function projectSection(palette: Palette, project: readonly ProjectPalette[] | undefined, matched: ProjectPalette | undefined) {
  if (!project) return ['- Not verified: no project settings were checked for this palette. Project roles such as `accentText`, `inkOn*` and admin roles are not described.'];
  if (!matched) return ['- Not verified: the supplied project results belong to a different palette, mode or token hash.'];
  if (matched.status === 'not-applicable') return [`- Not verified: the project settings have no rules for ${palette.mode}.`];
  const failed = matched.checks.filter(({ pass }) => !pass).length;
  const derived = derivedRoles.filter((role) => matched.derivedTokens?.[role]);
  // accentText 的推薦範圍與主色段落共用 textSurfaces，只列它實際通過的底色。
  const accentTextPurpose = () => {
    const { passed, failed, uncovered } = textSurfaces(matched, 'accentText');
    return ['Accent-colored text.',
      ...(passed.length ? [`Use it instead of the accent fill for text on ${surfaceList(passed)}.`] : []),
      ...(failed.length ? [`Not for ordinary text on ${surfaceList(failed)}.`] : []),
      ...(uncovered.length ? [`Text use on ${surfaceList(uncovered)}: not verified.`] : [])].join(' ');
  };
  const others = matched.checks.filter(({ id, foreground }) => !(derived as readonly string[]).includes(foreground)
    && !(id.startsWith('textUsage.') && (tokenRoles as readonly string[]).includes(foreground)));
  return [
    `- Checked against the current HEX values: ${matched.checks.length} checks, ${failed} failed.`,
    ...derived.map((role) => {
      const checks = matched.checks.filter(({ foreground }) => foreground === role);
      const prefix = `- \`${role}\` \`${matched.derivedTokens![role]}\` —`;
      if (role.startsWith('inkOn')) {
        // 以預覽契約列舉應驗狀態，避免缺項時誤判全部通過。退回原因只作備註。
        const fallback = checks.find(check => check.id === `onText.${role}`)?.reason;
        const states = previewPairs.filter(p => p.foreground === role.replace('inkOn', 'on')).map(({ background, state }) => ({
          label: `\`${background}\` (${state})`,
          check: checks.find(c => c.background === background && c.state === state && c.usage === 'text' && c.ratio !== undefined),
        }));
        const allPassed = states.length > 0 && states.every(({ check }) => check?.pass);
        const notes = fallback ? [plain(fallback)] : [];
        if (allPassed) notes.push(`Project text on \`${role[5].toLowerCase()}${role.slice(6)}\` fills.`);
        for (const { label, check } of states) {
          if (!check) notes.push(`Text on ${label}: not verified.`);
          else {
            if (!allPassed) notes.push(`${check.pass ? 'Use for text' : 'Not for ordinary text'} on ${label}.`);
            notes.push(`${projectEvidence(check)}.`);
          }
        }
        return `${prefix} ${notes.join(' ')}`;
      }
      const purpose = role === 'accentText' ? accentTextPurpose() : 'Admin layout role.';
      return `${prefix} ${purpose}${checks.length ? ` ${checks.map(projectEvidence).join('; ')}.` : ''}`;
    }),
    ...others.map((check) => `- \`${safe(check.id)}\` (\`${safe(check.foreground)}\`${check.background ? ` on \`${safe(check.background)}\`` : ''}): ${projectEvidence(check)}`),
  ];
}

// 僅由明確選定的 palette 產生整合摘要，使報告與實際匯出可核對。
// 原有標頭、色表與結語維持原樣與順序供回讀；用途說明插在色表與結語之間，標題層級隨傳入的標題下移。
// project 為同一份專案設定對目前 HEX 的檢查結果；未提供或對不上時，專案用途一律標示未驗證。
export function renderDesign(palette: Palette, heading = '# Selected theme', project?: readonly ProjectPalette[]): string {
  const failed = palette.contrast.filter((pair) => !pair.pass);
  const level = heading.match(/^#+/)![0].length;
  const section = `${'#'.repeat(level + 1)} `;
  const group = `${'#'.repeat(level + 2)} `;
  const matched = project && findProjectOutcome(palette, project);
  const color = (role: TokenRole) => describeColor(palette.tokens[role].oklch);
  const background = color('background');
  const accent = color('accent');
  const roleLine = (role: TokenRole, purpose: string) => {
    const checks = palette.contrast.filter(({ foreground }) => foreground === role);
    const notes = [
      ...(checks.length ? [`${checks.map(baseEvidence).join('; ')}.`] : []),
      ...(fillRoles.includes(role) ? [textUse(role, checks, matched?.status === 'checked' ? matched : undefined)] : []),
    ];
    return `- \`${role}\` \`${palette.tokens[role].hex}\` — ${purpose}${notes.length ? ` ${notes.join(' ')}` : ''}`;
  };
  return [
    heading, '',
    `- Palette: \`${safe(palette.id)}\``,
    `- Mode: ${palette.mode}`,
    `- Seed: \`${safe(palette.seed)}\``,
    `- Engine: \`${safe(palette.engineVersion)}\``,
    `- Token hash: \`${palette.tokenHash}\``,
    `- Required color pairs: ${failed.length === 0 ? 'Pass' : `${failed.length} failed`}`, '',
    '| Role | sRGB | OKLCH |', '| --- | --- | --- |',
    ...tokenRoles.map((role) => `| ${role} | ${palette.tokens[role].hex} | ${palette.tokens[role].oklch} |`),
    '', `${section}Color usage`, '',
    'Ratios are truncated to two decimals; pass or fail uses the unrounded value. Each entry names the adjacent color it was checked on.', '',
    `${group}Character`, '',
    `- Background \`${palette.tokens.background.hex}\`: lightness ${background.l}, chroma ${background.c} (${background.tone}).`,
    `- Surfaces: ${(['surface', 'surfaceRaised', 'surfaceHover'] as const).map((role) => `\`${role}\` lightness ${color(role).l}`).join(', ')}.`,
    `- Accent \`${palette.tokens.accent.hex}\`: ${accent.tone === 'neutral' ? 'neutral' : `hue ${accent.h}°`}, chroma ${accent.c} (${accent.tone}), lightness ${accent.l}.`,
    `- Text \`${palette.tokens.text.hex}\`: lightness ${color('text').l}.`, '',
    ...usageGroups.flatMap(([title, roles]) => [`${group}${title}`, '', ...roles.map(([role, purpose]) => roleLine(role, purpose)), '']),
    `${group}Project checks`, '', ...projectSection(palette, project, matched), '',
    `${group}Not covered`, '',
    '- Not covered: typography, spacing, images, component states other than those listed, and color combinations outside these pairs.', '',
    'Apply only within the selected theme scope. These checks do not certify site-wide accessibility.', '',
  ].join('\n');
}

// 具名保留兩份對比結果，避免整合階段只採用其中一種模式。
// 兩側之後按角色對照，說明同一角色跨模式的差異；各側的專案結果各自比對，不互相借用。
export function renderPairDesign(pair: ThemePair, project?: readonly ProjectPalette[]): string {
  const strategy = pair.strategy === 'paired'
    ? 'Strategy `paired`: both sides come from the same seed and hue direction; a role keeps its purpose while its lightness changes between modes.'
    : 'Strategy `independent`: each side was explored separately, so the same role can differ in hue as well as lightness.';
  const side = (palette: Palette, role: TokenRole) => {
    const { l, c, h, tone } = describeColor(palette.tokens[role].oklch);
    return `\`${palette.tokens[role].hex}\` (L ${l}, C ${c}${tone === 'neutral' ? ', neutral' : `, H ${h}°`})`;
  };
  const comparison = tokenRoles.map((role) => `- \`${role}\`: dark ${side(pair.dark, role)} · light ${side(pair.light, role)}`);
  return `# Selected theme pair\n\n- Strategy: ${pair.strategy}\n\n${renderDesign(pair.dark, '## Dark', project)}\n${renderDesign(pair.light, '## Light', project)}`
    + ['', '## Role comparison', '', `- ${strategy}`,
      '- Use dark values only under the dark theme scope and light values only under the light scope. A pass in one mode does not cover the other.', '',
      ...comparison, ''].join('\n');
}
