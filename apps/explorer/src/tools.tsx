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
export type ToolAccess = { focusInput: (tool: Tool, id: string) => void };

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

  // 等面板實際顯示再交還焦點，避免補檔時聚焦到隱藏的控制項。
  useImperativeHandle(ref, () => ({
    focusInput(tool, id) {
      setActiveTool(tool);
      setStop(tool);
      setInput(id);
    },
  }), []);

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
