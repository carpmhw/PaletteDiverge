import { createContext, use, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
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
  showBatch: () => void;
  closeList: () => void;
};

// 清單開關放在工作區標題列，狀態卻屬於左欄；用 context 傳遞，切換時才不會重繪整個工作區。
const ListToggleContext = createContext({ open: false, toggle: () => {} });

// 只在窄畫面顯示；桌面的清單沒有工具佔用時一律可見，不需要開關。
export function ListToggle() {
  const { text } = useExplorerLocale();
  const { open, toggle } = use(ListToggleContext);
  return <button id="show-palettes" className="show-palettes" type="button" aria-expanded={open} aria-controls="panel-list" onClick={toggle}>{text('Palettes')}</button>;
}

// 切換工具只重繪此層，父層傳入的工作區及預覽保持同一份 React 節點。
// 沒有工具時左欄顯示候選清單；尚無候選或處理單一色票時由 fallback 代替，窄畫面則不提供清單開關。
export function ExplorerTools({ panels, title, list, fallback, narrow, onShowList, children, ref }: {
  panels: Record<Tool, ReactNode>; title: string; list?: ReactNode; fallback: ReactNode; narrow: boolean;
  onShowList: () => void; children: ReactNode; ref: Ref<ToolAccess>;
}) {
  const { text } = useExplorerLocale();
  const [active, setActive] = useState<Tool | 'list' | null>(narrow ? null : 'image');
  // 重設或進入推薦、局部調整後清單不存在，不保留開啟狀態，免得返回時又蓋住預覽。
  if (active === 'list' && !list) setActive(null);
  const activeTool = active === 'list' ? null : active;
  const listVisible = Boolean(list) && (active === 'list' || (!narrow && !active));
  const bar = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const offsets = useRef<Partial<Record<Tool, number>>>({});
  const [stop, setStop] = useState<Tool>('image');
  const [input, setInput] = useState('');
  const destination = useRef<'preview' | 'limits' | null>(null);

  // 旋轉會改變背景文件高度；保存第一層開窗前的位置，跨過桌面斷點也要等最後一層關閉。
  useLayoutEffect(() => {
    let position: number | undefined;
    let opener: Element | null = null;
    // 原生對話框管理焦點與 Esc；捲動位置只在窄畫面開啟時記錄，避免影響桌面操作。
    function remember(event: ToggleEvent) {
      if (!(event.target instanceof HTMLDialogElement) || event.newState !== 'open') return;
      if (!document.querySelector('dialog:modal')) opener = document.activeElement;
      if (position === undefined && matchMedia('(max-width: 48rem)').matches) position = window.scrollY;
    }
    // 關閉事件發生在瀏覽器交還焦點後，避免復位又被原生移焦捲走。
    function restore(event: Event) {
      if (!(event.target instanceof HTMLDialogElement) || document.querySelector('dialog:modal')) return;
      // 開窗期間生成完成會收起工具，原入口隨面板隱藏而接不回焦點，改交給新批次的預覽；其他情況由各面板自行處理。
      // 事件晚於焦點交還，期間使用者可能已收起面板並移到工具按鈕；只有焦點停在 body 或已隱藏的元素時才接手。
      const focused = document.activeElement;
      if (opener?.closest('.tool-panel[hidden]') && (focused === document.body || !focused?.checkVisibility())) document.querySelector<HTMLElement>('.preview-header h3')?.focus();
      opener = null;
      if (position === undefined) return;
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
      setActive(null);
    },
    // 新批次讓出左欄給候選清單；窄畫面只收起舊清單，使用中的工具不受影響。
    showBatch() {
      setActive((current) => !narrow || current === 'list' ? null : current);
    },
    // 切換檢視就是離開清單，焦點留在使用者按下的檢視按鈕。
    closeList() {
      setActive((current) => current === 'list' ? null : current);
    },
    // 先顯示對應工具，讓補檔入口能接收焦點。
    focusInput(tool, id) {
      setActive(tool);
      setStop(tool);
      setInput(id);
    },
  }), [narrow]);

  // 等面板收起、工作區更新後再捲動，避開底部面板的捲動留白。
  useLayoutEffect(() => {
    if (active || !destination.current) return;
    const preview = destination.current === 'preview';
    destination.current = null;
    const target = document.querySelector<HTMLElement>(preview ? '.preview-header h3' : '.active-limits summary');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: preview ? 'start' : 'center' });
  }, [active]);

  // 窄畫面的清單排在開關之前，開啟後要主動帶入焦點，否則按 Tab 會略過它。
  useLayoutEffect(() => {
    if (active === 'list') sidebar.current?.querySelector('h2')?.focus({ preventScroll: true });
  }, [active]);

  // 隱藏期間無法捲動；顯示當下由擁有清單的父層還原該尺寸的位置。
  useLayoutEffect(() => {
    if (listVisible) onShowList();
  }, [listVisible, narrow]);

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
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]') &&
        (narrow || (activeTool && sidebar.current?.contains(document.activeElement)))) closePanel();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [active, narrow]);

  // 頁面已捲回表單時，僅將離開視窗的入口帶回可見範圍。
  function closePanel() {
    const entry = document.getElementById(activeTool ? `tool-${activeTool}` : 'show-palettes')!;
    entry.focus({ preventScroll: true });
    const bounds = entry.getBoundingClientRect();
    // 清單開關不在固定工具列內，可能被工具列蓋住；由 scroll-margin 判斷是否需要捲動。
    if (!activeTool || bounds.top < 0 || bounds.bottom > innerHeight) entry.scrollIntoView({ block: 'nearest' });
    setActive(null);
  }

  const listToggle = useMemo(() => ({
    open: active === 'list', toggle: () => setActive((current) => current === 'list' ? null : 'list'),
  }), [active]);
  return <ListToggleContext value={listToggle}>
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
        onFocus={() => setStop(tool)} onClick={() => setActive(tool)}>{text(names[tool])}</button>)}
    </div>
    <div className="explorer-layout">
      <aside ref={sidebar} className="tool-sidebar" data-narrow={narrow} data-open={Boolean(active)}>
        <div className="section-heading">
          <h2 tabIndex={-1}>{activeTool ? text(names[activeTool]) : title}</h2>
          {(activeTool || (narrow && active === 'list')) && <button type="button" className="close-panel" onClick={closePanel}>{text(activeTool ? 'Close tool' : 'Close palettes')}</button>}
        </div>
        {tools.map(tool => <div key={tool} className="tool-panel" id={`panel-${tool}`} hidden={activeTool !== tool}
          role="group" aria-labelledby={`tool-${tool}`} onScroll={({ currentTarget }) => {
            if (!currentTarget.hidden) offsets.current[tool] = currentTarget.scrollTop;
          }}>{panels[tool]}</div>)}
        {/* 開啟工具時只隱藏清單，勾選狀態與節點都保留。 */}
        {list ? <div className="tool-panel list-panel" id="panel-list" hidden={Boolean(activeTool)}>{list}</div>
          : !activeTool && <div className="tool-panel">{fallback}</div>}
      </aside>
      {children}
    </div>
  </ListToggleContext>;
}
