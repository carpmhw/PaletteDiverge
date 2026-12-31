import { useRef } from 'react';
import { tokenRoles, type Palette, type ThemePair } from '@palettediverge/palette-schema';
import { createPortal } from 'react-dom';
import { useExplorerLocale } from './locale.ts';

// 雙主題分側標明模式；角色名稱與 HEX 是匯出識別值，不隨介面語言翻譯。
export function RoleColors({ theme }: { theme: Palette | ThemePair }) {
  const { text } = useExplorerLocale();
  return <div className="role-colors">{('pairId' in theme ? [theme.dark, theme.light] : [theme]).map((side) => <section key={side.mode}>
    <h3>{text(side.mode === 'dark' ? 'Dark' : 'Light')}</h3>
    {tokenRoles.map((role) => <div key={role} className="role-color" translate="no">
      <span style={{ background: side.tokens[role].hex }} />{role} <code>{side.tokens[role].hex}</code>
    </div>)}
  </section>)}</div>;
}

// 色值平時不佔版面，按需以原生對話框查看；關閉後由瀏覽器把焦點交還入口。
export function ColorValues({ theme, caption }: { theme: Palette | ThemePair; caption: string }) {
  const { locale, text } = useExplorerLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" onClick={() => dialog.current?.showModal()}>{text('Color values')}</button>
    {createPortal(<dialog ref={dialog} className="style-picker project-dialog" aria-labelledby="color-values-title">
      <div className="section-heading">
        <h2 id="color-values-title">{text('Color values')}{locale === 'zh-TW' ? '：' : ': '}{caption}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{text('Close')}</button>
      </div>
      <RoleColors theme={theme} />
    </dialog>, document.body)}
  </>;
}
