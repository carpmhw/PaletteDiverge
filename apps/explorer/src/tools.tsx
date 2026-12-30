import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { tokenRoles, type Palette, type ThemePair } from '@palettediverge/palette-schema';
import { useExplorerLocale } from './locale.ts';

const names = { image: 'Image colors', dataset: 'Dataset', import: 'Import', projects: 'Projects', history: 'History', audit: 'CSS audit' };
type Tool = keyof typeof names;

// 面板仍開著也可能已轉往生成表單；只有焦點未轉移才自動預覽或開窗。
export function canFocusTool(tool: Tool, origin: Element | null) {
  return origin === document.activeElement && document.getElementById(`panel-${tool}`)?.hidden === false
    && !document.querySelector('dialog[open]');
}
const tools = Object.keys(names) as Tool[];
const nativeGroup = 'focusGroup' in HTMLElement.prototype;
export type ToolAccess = {
  focusInput: (tool: Tool, id: string) => void;
  finishMobile: (target: 'preview' | 'limits') => void;
};

// 切換工具只重繪此層，父層傳入的工作區及預覽保持同一份 React 節點。
export function ExplorerTools({ panels, candidate, narrow, children, ref }: {
  panels: Record<Tool, ReactNode>; candidate?: Palette | ThemePair; narrow: boolean; children: ReactNode; ref: Ref<ToolAccess>;
}) {
  const { text } = useExplorerLocale();
  const [activeTool, setActiveTool] = useState<Tool | null>(narrow ? null : 'image');
  const bar = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const offsets = useRef<Partial<Record<Tool, number>>>({});
  const [stop, setStop] = useState<Tool>('image');
  const [input, setInput] = useState('');
  const destination = useRef<'preview' | 'limits' | null>(null);

  // 旋轉會改變背景文件高度；保存第一層開窗前的位置，跨過桌面斷點也要等最後一層關閉。
  useLayoutEffect(() => {
    let position: number | undefined;
    // 原生對話框管理焦點與 Esc；只在窄畫面開啟時記錄，避免影響桌面操作。
    function remember(event: ToggleEvent) {
      if (event.target instanceof HTMLDialogElement && event.newState === 'open' &&
        position === undefined && matchMedia('(max-width: 48rem)').matches) position = window.scrollY;
    }
    // 關閉事件發生在瀏覽器交還焦點後，避免復位又被原生移焦捲走。
    function restore(event: Event) {
      if (!(event.target instanceof HTMLDialogElement) || position === undefined || document.querySelector('dialog:modal')) return;
      window.scrollTo(0, position);
      position = undefined;
    }
    document.addEventListener('beforetoggle', remember, true);
    document.addEventListener('close', restore, true);
    return () => {
      document.removeEventListener('beforetoggle', remember, true);
      document.removeEventListener('close', restore, true);
    };
  }, []);

  // 部分行動瀏覽器只縮小視覺視窗。面板跟隨鍵盤上緣，避免干預使用者的雙指縮放。
  useLayoutEffect(() => {
    if (!narrow) return;
    const viewport = window.visualViewport;
    const style = document.documentElement.style;
    let frame = 0;
    // 等焦點和視窗尺寸穩定，僅修正被遮住的輸入框。
    function adjust() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = viewport?.offsetTop ?? 0;
        const height = viewport?.height ?? innerHeight;
        if (viewport && viewport.scale !== 1) {
          style.removeProperty('--visible-height');
          style.removeProperty('--keyboard-inset');
          return;
        }
        const inset = Math.max(0, innerHeight - top - height);
        style.setProperty('--visible-height', `${height}px`);
        style.setProperty('--keyboard-inset', `${inset}px`);
        const field = document.activeElement;
        if (!field?.matches('input, textarea, select')) return;
        if (field.closest('dialog, .tool-sidebar')) {
          field.scrollIntoView({ block: 'nearest' });
          return;
        }
        const panel = sidebar.current!.getBoundingClientRect();
        const bottom = panel.height ? panel.top : top + height;
        const rect = field.getBoundingClientRect();
        if (rect.bottom > bottom) window.scrollBy(0, rect.bottom - bottom + 8);
        else if (rect.top < top) window.scrollBy(0, rect.top - top - 8);
      });
    }
    adjust();
    window.addEventListener('resize', adjust);
    viewport?.addEventListener('resize', adjust);
    viewport?.addEventListener('scroll', adjust);
    document.addEventListener('focusin', adjust);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', adjust);
      viewport?.removeEventListener('resize', adjust);
      viewport?.removeEventListener('scroll', adjust);
      document.removeEventListener('focusin', adjust);
      style.removeProperty('--visible-height');
      style.removeProperty('--keyboard-inset');
    };
  }, [narrow]);

  // 等面板實際顯示再交還焦點，避免補檔時聚焦到隱藏的控制項。
  useImperativeHandle(ref, () => ({
    // 完成操作與手動關閉的去向不同；讀檔途中可能旋轉，以完成時的尺寸為準。
    finishMobile(target) {
      if (!narrow) return;
      destination.current = target;
      setActiveTool(null);
    },
    // 先顯示對應工具，讓補檔入口能接收焦點。
    focusInput(tool, id) {
      setActiveTool(tool);
      setStop(tool);
      setInput(id);
    },
  }), [narrow]);

  // 等面板收起、工作區更新後再捲動，避開底部面板的捲動留白。
  useLayoutEffect(() => {
    if (activeTool || !destination.current) return;
    const preview = destination.current === 'preview';
    destination.current = null;
    const target = document.querySelector<HTMLElement>(preview ? '.preview-header h3' : '.active-limits summary');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: preview ? 'start' : 'center' });
  }, [activeTool]);

  useLayoutEffect(() => {
    const toolbar = bar.current!;
    const root = toolbar.parentElement!;
    const observer = new ResizeObserver(() => {
      root.style.setProperty('--tools-offset', `${toolbar.offsetHeight + 8}px`);
    });
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);

  // 只有切換工具才復位，避免清除補檔請求時又把欄位捲出面板。
  useLayoutEffect(() => {
    if (activeTool) document.getElementById(`panel-${activeTool}`)!.scrollTop = offsets.current[activeTool] ?? 0;
  }, [activeTool]);

  useLayoutEffect(() => {
    if (!input) return;
    const field = document.getElementById(input)!;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'nearest' });
    setInput('');
  }, [input]);

  // 原生對話框先處理 Escape；面板關閉後保留工具列的鍵盤位置。
  useLayoutEffect(() => {
    if (!activeTool) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]') &&
        (narrow || sidebar.current?.contains(document.activeElement))) closeTool();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [activeTool, narrow]);

  // 頁面已捲回表單時，僅將離開視窗的入口帶回可見範圍。
  function closeTool() {
    const entry = document.getElementById(`tool-${activeTool}`)!;
    entry.focus({ preventScroll: true });
    const bounds = entry.getBoundingClientRect();
    if (bounds.top < 0 || bounds.bottom > innerHeight) entry.scrollIntoView({ block: 'nearest' });
    setActiveTool(null);
  }

  const sides = !candidate ? [] : 'pairId' in candidate ? [candidate.dark, candidate.light] : [candidate];
  return <>
    <div className="tool-bar" ref={bar} role="toolbar" aria-label={text('Explorer tools')} {...{ focusgroup: 'toolbar wrap' }}
      onKeyDown={nativeGroup ? undefined : event => {
        const i = tools.indexOf(stop);
        const last = tools.length - 1;
        const next = { ArrowLeft: (i + last) % tools.length, ArrowRight: (i + 1) % tools.length, Home: 0, End: last }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        document.getElementById(`tool-${tools[next]}`)?.focus();
      }}>
      {tools.map(tool => <button key={tool} id={`tool-${tool}`} type="button" aria-controls={`panel-${tool}`}
        aria-expanded={activeTool === tool} tabIndex={nativeGroup ? undefined : tool === stop ? 0 : -1}
        onFocus={() => setStop(tool)} onClick={() => setActiveTool(tool)}>{text(names[tool])}</button>)}
    </div>
    <div className="explorer-layout">
      <aside ref={sidebar} className="tool-sidebar" data-open={Boolean(activeTool)}>
        <div className="section-heading">
          <h2>{text(activeTool ? names[activeTool] : 'Selected colors')}</h2>
          {activeTool && <button type="button" onClick={closeTool}>{text('Close tool')}</button>}
        </div>
        {tools.map(tool => <div key={tool} className="tool-panel" id={`panel-${tool}`} hidden={activeTool !== tool}
          role="group" aria-labelledby={`tool-${tool}`} onScroll={({ currentTarget }) => {
            if (!currentTarget.hidden) offsets.current[tool] = currentTarget.scrollTop;
          }}>{panels[tool]}</div>)}
        {!activeTool && <div className="tool-panel">
          {!candidate && <p>{text('Generate or import to see color roles.')}</p>}
          {sides.map(side => <section key={side.mode}>
            <h3>{text(side.mode === 'dark' ? 'Dark' : 'Light')}</h3>
            {tokenRoles.map(role => <div key={role} className="role-color" translate="no">
              <span style={{ background: side.tokens[role].hex }} />{role} <code>{side.tokens[role].hex}</code>
            </div>)}
          </section>)}
        </div>}
      </aside>
      {children}
    </div>
  </>;
}
