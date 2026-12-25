import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { parseSavedTheme, projectSchema, searchVersions, versionDetailsSchema } from '@palettediverge/palette-schema/workspace';
import type { Project, ProjectVersion, Snapshot, VersionDetails, VersionFilter } from '@palettediverge/palette-schema/workspace';
import type { Mode, Palette, ThemePair } from '@palettediverge/palette-schema';
import { explorerDate, useExplorerLocale } from './locale.ts';
import { restoreSnapshot, restoreTheme } from './snapshot.ts';
import type { RestoredSnapshot } from './snapshot.ts';
import { addVersion, clearProject, createProject, deleteVersion, readProjects, readSnapshot, readThemes, readVersions, storageFailure, updateVersion, writeSnapshot } from './workspace-store.ts';

type Theme = Palette | ThemePair;
// 保存對話框的來源：目前色票、歷史或既有版本都以新版本保存；edit 只改整理資料，不碰色票。
export type VersionDraft =
  | { kind: 'new'; theme: Theme; label: string; style?: ProjectVersion['style']; from?: ProjectVersion }
  | { kind: 'edit'; version: ProjectVersion };

const saveFailure = 'Local project data could not be saved. Nothing was changed.';
const openFailure = 'Local project data could not be opened in this browser.';
const listPage = 50;

// 本機工作區的資料流程，與 App 的生成狀態分開。畫面只在交易成功後更新，失敗時保留原清單並說明原因。
export function useProjects() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [current, setCurrent] = useState<Project>();
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [unreadable, setUnreadable] = useState(0);
  const [notice, setNotice] = useState('');
  // 只在開啟頁面時提示一次；之後保存、恢復或略過都不再出現。
  const [offer, setOffer] = useState<Project>();
  const epoch = useRef(0);

  // 未指定專案時選最近使用的一個。連續切換時只採用最後一次讀取。
  async function load(preferred?: string) {
    const run = ++epoch.current;
    const listed = await readProjects();
    const next = listed.projects.find(({ id }) => id === preferred)
      ?? listed.projects.reduce<Project | undefined>((latest, project) => !latest || project.updatedAt > latest.updatedAt ? project : latest, undefined);
    const read = next ? await readVersions(next.id) : { versions: [], unreadable: 0 };
    if (run !== epoch.current) return undefined;
    setProjects(listed.projects);
    setCurrent(next);
    setVersions(read.versions);
    setUnreadable(listed.unreadable + read.unreadable);
    // 專案已清除（包含在其他分頁）時一併撤下提示，不讓使用者點開不存在的快照。
    setOffer((offered) => offered && listed.projects.find(({ id, snapshotAt }) => id === offered.id && snapshotAt));
    return listed.projects;
  }

  useEffect(() => {
    void load().then((listed) => setOffer(listed?.filter(({ snapshotAt }) => snapshotAt).sort((a, b) => b.snapshotAt!.localeCompare(a.snapshotAt!))[0]),
      (error: unknown) => setNotice(storageFailure(error, openFailure)));
  }, []);

  // 執行一次寫入並重讀清單。成功回傳空字串，失敗回傳原因，讓對話框能留在原地顯示；其他分頁移除的項目也趁重讀更新。
  async function change(work: () => Promise<string | void>, success: string) {
    let failure = '';
    let target: string | void = undefined;
    try {
      target = await work();
    } catch (error) {
      failure = storageFailure(error, saveFailure);
    }
    try {
      await load(target ?? current?.id);
    } catch (error) {
      failure ||= storageFailure(error, openFailure);
    }
    setNotice(failure || success);
    return failure;
  }

  // 讀出版本的色票並重算檢查；缺少或損壞時整批不帶入，避免只比較到其中一部分。
  async function openThemes(selected: ProjectVersion[]) {
    try {
      const themes = (await readThemes(selected.map(({ id }) => id))).map(parseSavedTheme);
      if (themes.some((theme) => !theme)) {
        setNotice('A saved palette is missing or damaged, so nothing was opened.');
        return undefined;
      }
      setNotice('');
      return selected.map((version, index) => ({ version, theme: restoreTheme(themes[index]!) }));
    } catch (error) {
      setNotice(storageFailure(error, openFailure));
      return undefined;
    }
  }

  return {
    projects, current, versions, unreadable, notice, offer, change, openThemes, setNotice,
    dismissOffer: () => setOffer(undefined),
    select: (id: string) => {
      setNotice('');
      load(id).catch((error: unknown) => setNotice(storageFailure(error, openFailure)));
    },
  };
}
export type Projects = ReturnType<typeof useProjects>;

// 逗號、頓號或換行分隔；重複標籤只留第一次的寫法，大小寫不同視為相同。
function parseTags(text: string) {
  const tags = text.split(/[,，、\n]/).map((tag) => tag.trim()).filter(Boolean);
  return tags.filter((tag, index) => tags.findIndex((other) => other.toLowerCase() === tag.toLowerCase()) === index);
}

// 保存與編輯共用同一份表單。關閉即捨棄草稿；儲存失敗時留在原地並保留輸入。
export function VersionDialog({ draft, workspace, onClose, onSaved }: { draft: VersionDraft; workspace: Projects; onClose: () => void; onSaved: () => void }) {
  const { text } = useExplorerLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const initial = draft.kind === 'edit' ? draft.version : draft.from;
  const [project, setProject] = useState(workspace.current?.id ?? '');
  const [projectName, setProjectName] = useState('');
  const [name, setName] = useState(draft.kind === 'edit' ? draft.version.name : '');
  const [tags, setTags] = useState(initial?.tags.join(', ') ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [favorite, setFavorite] = useState(draft.kind === 'edit' && draft.version.favorite);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const editing = draft.kind === 'edit';
  // 選定的專案可能已在其他分頁清除；此時退回新專案，輸入內容仍可保存。
  const target = workspace.projects.some(({ id }) => id === project) ? project : '';

  useEffect(() => dialog.current?.showModal(), []);

  // 驗證後才寫入；只有成功才關閉。
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const details = versionDetailsSchema.safeParse({ name, tags: parseTags(tags), favorite, note });
    const created = target || editing ? undefined : projectSchema.shape.name.safeParse(projectName);
    if (created && !created.success) return setError('Enter a project name.');
    if (!details.success) return setError(details.error.issues[0].path[0] === 'tags' ? 'Use up to 20 tags with at most 40 characters each.' : 'Enter a version name.');
    setSaving(true);
    const failure = await workspace.change(() => editing ? updateVersion(draft.version.id, details.data) : addVersion({
      project: created ? { name: created.data } : { id: target }, theme: draft.theme, details: details.data, style: draft.style ?? draft.from?.style, sourceId: draft.from?.id,
    }), editing ? 'Version details updated.' : 'Version saved.');
    setSaving(false);
    setError(failure);
    if (failure) return;
    dialog.current?.close();
    onSaved();
  }

  return createPortal(<dialog ref={dialog} className="style-picker project-dialog" aria-labelledby="version-dialog-title" onClose={() => {
    onClose();
    // 編輯後不再符合篩選的項目已離開清單，瀏覽器找不到原按鈕可還原焦點。
    if (document.activeElement === document.body) document.getElementById('project-results')?.focus();
  }}>
    <h2 id="version-dialog-title">{text(editing ? 'Edit version' : 'Save to project')}</h2>
    <form onSubmit={(event) => void submit(event)}>
      <p className="field-help">{editing ? text('Only the name, tags, note and favorite change. The saved colors stay the same.')
        : <>{draft.label} · {text('Saved as a new version. History decisions are not changed.')}</>}</p>
      {!editing && workspace.projects.length > 0 && <label>{text('Project')}<select value={target} onChange={(event) => setProject(event.currentTarget.value)}>
        {workspace.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        <option value="">{text('New project')}</option>
      </select></label>}
      {!editing && !target && <label>{text('New project name')}<input value={projectName} required maxLength={80} autoComplete="off" onChange={(event) => setProjectName(event.currentTarget.value)} /></label>}
      <label>{text('Version name')}<input value={name} required maxLength={120} autoComplete="off" autoFocus onChange={(event) => setName(event.currentTarget.value)} /></label>
      <label>{text('Tags, separated by commas')}<input value={tags} autoComplete="off" onChange={(event) => setTags(event.currentTarget.value)} /></label>
      <label>{text('Note')}<textarea value={note} rows={4} maxLength={4000} onChange={(event) => setNote(event.currentTarget.value)} /></label>
      <label><input type="checkbox" checked={favorite} onChange={(event) => setFavorite(event.currentTarget.checked)} /> {text('Favorite')}</label>
      {error && <p role="alert" className="error">{text(error)}</p>}
      <div className="actions">
        <button type="submit" className="primary-button" disabled={saving}>{text(editing ? 'Save changes' : 'Save version')}</button>
        <button type="button" onClick={() => dialog.current?.close()}>{text('Cancel')}</button>
      </div>
    </form>
  </dialog>, document.body);
}

type Confirmation = { title: string; body: string[]; action: string; run: () => void };

// 無法復原的動作一律先說明範圍，焦點預設在取消；按 Escape 等同取消。
function ConfirmDialog({ title, body, action, run, onClose }: Confirmation & { onClose: () => void }) {
  const { text } = useExplorerLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return createPortal(<dialog ref={dialog} className="style-picker project-dialog" aria-labelledby="confirm-dialog-title" onClose={(event) => {
    const confirmed = event.currentTarget.returnValue === 'confirm';
    onClose();
    if (confirmed) run();
  }}>
    <h2 id="confirm-dialog-title">{title}</h2>
    {body.map((line) => <p key={line}>{line}</p>)}
    <form method="dialog" className="actions"><button value="cancel" autoFocus>{text('Cancel')}</button><button value="confirm">{action}</button></form>
  </dialog>, document.body);
}

type VersionActions = {
  onOpen: (version: ProjectVersion) => void; onCompare: (versions: ProjectVersion[]) => void; onCopy: (version: ProjectVersion) => void;
  onEdit: (version: ProjectVersion) => void; onFavorite: (version: ProjectVersion) => void; onDelete: (version: ProjectVersion) => void;
};

// 單一專案的搜尋與清單；以專案 ID 為 key 掛載，切換專案時條件與勾選自然重設。條件只在記憶體中比對，不再讀資料庫。
function VersionBrowser({ versions, busy, onOpen, onCompare, onCopy, onEdit, onFavorite, onDelete }: { versions: ProjectVersion[]; busy: boolean } & VersionActions) {
  const { locale, text } = useExplorerLocale();
  const [filter, setFilter] = useState<VersionFilter>({});
  const [chosen, setChosen] = useState<string[]>([]);
  const [limit, setLimit] = useState(listPage);
  const nameInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // 清單中最後取得焦點的控制項；項目因篩選離開清單時用來判斷焦點是否遺失。
  const lastFocused = useRef<Element>(undefined);
  const found = useMemo(() => searchVersions(versions, filter), [versions, filter]);
  const styles = useMemo(() => [...new Map(versions.flatMap(({ style }) => style ? [[style.id, style.name] as const] : []))], [versions]);
  const selected = chosen.flatMap((id) => versions.find((version) => version.id === id) ?? []);
  const modeName = (mode: Mode) => text(mode === 'dark' ? 'Dark' : 'Light');

  useEffect(() => {
    if (lastFocused.current && !lastFocused.current.isConnected && document.activeElement === document.body) document.getElementById('project-results')?.focus();
  }, [found]);

  // 「再顯示」按到最後一頁時按鈕會消失，因此每次都把焦點交給第一筆新項目。
  useEffect(() => {
    if (limit > listPage) list.current?.children[limit - listPage]?.querySelector<HTMLElement>('button:enabled')?.focus();
  }, [limit]);

  // 條件一變就從第一頁看起，避免結果落在已展開的長清單後段。
  function update(changes: VersionFilter) {
    setFilter({ ...filter, ...changes });
    setLimit(listPage);
  }

  return <>
    <div className="project-filters">
      <label>{text('Name contains')}<input ref={nameInput} type="search" autoComplete="off" value={filter.name ?? ''} onChange={(event) => update({ name: event.currentTarget.value })} /></label>
      <label>{text('Tag contains')}<input type="search" autoComplete="off" value={filter.tag ?? ''} onChange={(event) => update({ tag: event.currentTarget.value })} /></label>
      <label>{text('Primary color')}<input type="search" autoComplete="off" spellCheck={false} placeholder="#a7b8fa" value={filter.accent ?? ''} onChange={(event) => update({ accent: event.currentTarget.value })} /></label>
      <label>{text('Includes theme')}<select value={filter.mode ?? ''} onChange={(event) => update({ mode: (event.currentTarget.value || undefined) as VersionFilter['mode'] })}>
        <option value="">{text('All')}</option><option value="dark">{text('Dark')}</option><option value="light">{text('Light')}</option><option value="both">{text('Dark and light pair')}</option>
      </select></label>
      <label>{text('Source style')}<select value={filter.style ?? ''} onChange={(event) => update({ style: event.currentTarget.value || undefined })}>
        <option value="">{text('All')}</option>{styles.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label className="project-favorites"><input type="checkbox" checked={filter.favorite ?? false} onChange={(event) => update({ favorite: event.currentTarget.checked })} /> {text('Favorites only')}</label>
    </div>
    <div className="actions">
      <p role="status" className="metadata" id="project-results" tabIndex={-1}>{found.length > 0 ? text('{found} of {total} versions').replace('{found}', String(found.length)).replace('{total}', String(versions.length))
        : text(versions.length > 0 ? 'No versions match. Clear the filters to see every version in this project.' : 'No versions yet. Use Add to project next to a palette or a history entry.')}</p>
      <button type="button" onClick={() => {
        update({ name: undefined, tag: undefined, accent: undefined, mode: undefined, style: undefined, favorite: undefined });
        nameInput.current?.focus();
      }}>{text('Clear filters')}</button>
      <button type="button" disabled={busy || selected.length < 2} onClick={() => onCompare(selected)}>{text('Compare chosen versions')} ({selected.length})</button>
    </div>
    {found.length > 0 && <ul ref={list} className="project-versions" aria-label={text('Project versions')} onFocus={(event) => { lastFocused.current = event.target; }}>
      {found.slice(0, limit).map((version) => {
        const { id, name, tags, note, favorite, modes, accents, style, createdAt } = version;
        const checked = chosen.includes(id);
        // 按鈕名稱帶上版本名稱，螢幕閱讀器逐一瀏覽時才分得出是哪一筆。
        const labelled = (en: string, zh: string) => (locale === 'zh-TW' ? zh : en).replace('{name}', () => name);
        return <li key={id}>
          <div className="project-version-title">
            <input type="checkbox" checked={checked} disabled={!checked && selected.length === 4} aria-label={labelled('Choose {name} to compare', '選取「{name}」進行比較')}
              onChange={() => setChosen(checked ? chosen.filter((other) => other !== id) : [...chosen, id])} />
            <span className="project-accents" aria-hidden="true">{accents.map((hex, index) => <span key={index} style={{ '--swatch': hex } as CSSProperties} />)}</span>
            <strong>{name}</strong>
            <span className="field-help">{modes.map(modeName).join(' / ')} · <code translate="no">{accents.join(' / ')}</code>{style && ` · ${style.name}`} · <time dateTime={createdAt}>{createdAt.slice(0, 10)}</time></span>
          </div>
          {tags.length > 0 && <p className="field-help">{text('Tags')}{locale === 'zh-TW' ? '：' : ': '}{tags.join(locale === 'zh-TW' ? '、' : ', ')}</p>}
          {note && <p className="project-note">{note}</p>}
          <div className="actions">
            <button type="button" disabled={busy} aria-label={labelled('Open {name}', '開啟「{name}」')} onClick={() => onOpen(version)}>{text('Open')}</button>
            <button type="button" aria-pressed={favorite} aria-label={labelled('Favorite {name}', '收藏「{name}」')} onClick={() => onFavorite(version)}>{text('Favorite')}</button>
            <button type="button" aria-label={labelled('Edit {name}', '編輯「{name}」')} onClick={() => onEdit(version)}>{text('Edit')}</button>
            <button type="button" aria-label={labelled('Save {name} as a new version', '將「{name}」另存新版本')} onClick={() => onCopy(version)}>{text('Save as a new version')}</button>
            <button type="button" aria-label={labelled('Delete {name}', '刪除「{name}」')} onClick={() => onDelete(version)}>{text('Delete')}</button>
          </div>
        </li>;
      })}
    </ul>}
    {found.length > limit && <button type="button" onClick={() => setLimit(limit + listPage)}>{text('Show {count} more').replace('{count}', String(Math.min(listPage, found.length - limit)))}</button>}
  </>;
}

// 專案面板。busy 期間不開啟、不比較、不保存快照，避免與生成或精修中的工作互相覆蓋；整理資料仍可編輯。
export function ProjectPanel({ workspace, busy, capture, onDraft, onReview, onOpen, onCompare }: {
  workspace: Projects; busy: boolean; capture: () => Snapshot | undefined; onDraft: (draft: VersionDraft) => void; onReview: (project: Project) => void;
  onOpen: (theme: Theme, name: string) => void; onCompare: (versions: { theme: Theme; name: string }[]) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const [newName, setNewName] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation>();
  // 清單重讀後要移交的焦點；被刪除的按鈕消失時，焦點不會掉到頁首。
  const focusNext = useRef('');
  const { projects, current, versions, unreadable, notice, change } = workspace;

  useEffect(() => {
    if (!focusNext.current) return;
    (document.getElementById(focusNext.current) ?? document.getElementById('new-project-name'))?.focus();
    focusNext.current = '';
  }, [projects, versions]);

  // 失敗時保留輸入的名稱，讓使用者直接重試。
  async function create(event: FormEvent) {
    event.preventDefault();
    const name = projectSchema.shape.name.safeParse(newName);
    if (!name.success) return workspace.setNotice('Enter a project name.');
    if (!await change(() => createProject(name.data), 'Project created.')) setNewName('');
  }

  // 既有快照無法讀取時不直接覆寫，先讓使用者決定是否放棄原始內容。
  async function saveSnapshot(replace = false) {
    const snapshot = capture();
    if (!snapshot) return workspace.setNotice('Complete the generation settings before saving a snapshot.');
    let blocked = false;
    const failure = await change(async () => {
      blocked = !await writeSnapshot(current!.id, snapshot, (data) => replace || restoreSnapshot(data).status === 'ready');
    }, 'Snapshot saved in this browser.');
    if (failure) return;
    if (!blocked) return workspace.dismissOffer();
    workspace.setNotice('');
    setConfirmation({
      title: text('Replace the existing snapshot?'), action: text('Replace snapshot'), run: () => void saveSnapshot(true),
      body: [text('The existing snapshot cannot be read by this version. Replacing it removes the original permanently.')],
    });
  }

  // 刪除後把焦點交給結果列；失敗時項目仍在，按鈕保有焦點。
  async function remove(work: () => Promise<void>, success: string, focus: string) {
    focusNext.current = focus;
    if (await change(work, success)) focusNext.current = '';
  }

  return <section className="inspector" aria-labelledby="projects-title">
    <div className="section-heading"><h2 id="projects-title">{text('Project collections')}</h2><p>{text('Stored in this browser.')}</p></div>
    <p className="field-help">{text('Names, tags, notes and favorites belong to one project. They never change history decisions or exclusions, and history downloads do not include them.')}</p>
    <p role="status" className="project-notice">{text(notice)}</p>
    {unreadable > 0 && <p className="error">{text('{count} saved entries could not be read and are not listed. They were left unchanged.').replace('{count}', String(unreadable))}</p>}
    <div className="project-bar">
      {current && <label>{text('Current project')}<select id="current-project" value={current.id} onChange={(event) => workspace.select(event.currentTarget.value)}>
        {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select></label>}
      <form onSubmit={(event) => void create(event)}>
        <label>{text('New project name')}<input id="new-project-name" value={newName} required maxLength={80} autoComplete="off" onChange={(event) => setNewName(event.currentTarget.value)} /></label>
        <button type="submit">{text('Create project')}</button>
      </form>
    </div>
    {current && <>
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void saveSnapshot()}>{text('Save snapshot')}</button>
        {current.snapshotAt && <button type="button" disabled={busy} onClick={() => onReview(current)}>{text('Review snapshot')}</button>}
        <button type="button" onClick={() => setConfirmation({
          title: text('Clear project {name}?').replace('{name}', () => current.name), action: text('Clear project data'),
          body: [locale === 'zh-TW' ? `將移除 ${versions.length} 個版本，以及它們的名稱、標籤、備註${current.snapshotAt ? '和已保存的快照' : ''}，無法復原。`
            : `This removes ${versions.length} ${versions.length === 1 ? 'version' : 'versions'} with names, tags and notes${current.snapshotAt ? ', and the saved snapshot' : ''}. It cannot be undone.`,
          ...(unreadable > 0 ? [text('Entries of this project that could not be read are removed as well.')] : []),
          text('Other projects are not affected. History is kept. Clear it separately under History tools.')],
          run: () => void remove(() => clearProject(current.id), 'Project cleared. History was not changed.', 'current-project'),
        })}>{text('Clear project')}</button>
        <span className="field-help">{current.snapshotAt ? `${text('Snapshot saved')} ${explorerDate(locale, current.snapshotAt)}` : text('No snapshot yet.')}</span>
      </div>
      <p className="field-help">{text('A snapshot keeps generation settings, colors and comparison choices. Images, imported files, file names and paths are not stored.')}</p>
      <VersionBrowser key={current.id} versions={versions} busy={busy}
        onOpen={(version) => void workspace.openThemes([version]).then((opened) => opened && onOpen(opened[0].theme, version.name))}
        onCompare={(selected) => void workspace.openThemes(selected).then((opened) => opened && onCompare(opened.map(({ theme, version }) => ({ theme, name: version.name }))))}
        onCopy={(version) => void workspace.openThemes([version]).then((opened) => opened && onDraft({ kind: 'new', theme: opened[0].theme, label: version.name, from: version }))}
        onEdit={(version) => onDraft({ kind: 'edit', version })}
        onFavorite={(version) => void change(() => updateVersion(version.id, { favorite: !version.favorite } satisfies Partial<VersionDetails>), version.favorite ? 'Removed from favorites. The version is kept.' : 'Added to favorites.')}
        onDelete={(version) => setConfirmation({
          title: text('Delete this version?'), action: text('Delete version'),
          body: [version.name, text('Copies in other projects and history decisions are kept. It cannot be undone.')],
          run: () => void remove(() => deleteVersion(version.id), 'Version deleted.', 'project-results'),
        })} />
    </>}
    {confirmation && <ConfirmDialog {...confirmation} onClose={() => setConfirmation(undefined)} />}
  </section>;
}

// 重開頁面時的提示：只說明有快照，不讀取內容，也不改動任何設定。
export function SnapshotOffer({ project, busy, onReview, onDismiss }: { project: Project; busy: boolean; onReview: () => void; onDismiss: () => void }) {
  const { locale, text } = useExplorerLocale();
  return <section className="snapshot-offer" aria-label={text('Saved snapshot')}>
    <p>{text('A snapshot is available.')} <strong>{project.name}</strong> · {explorerDate(locale, project.snapshotAt!)}</p>
    <div className="actions">
      <button type="button" disabled={busy} onClick={onReview}>{text('Review snapshot')}</button>
      <button type="button" onClick={onDismiss}>{text('Not now')}</button>
    </div>
  </section>;
}

// 先完整驗證並列出內容，確認後才一次取代畫面；取消、無法讀取或損壞時，目前工作與原始快照都不變。
export function SnapshotDialog({ project, busy, onClose, onRestore }: {
  project: Project; busy: boolean; onClose: () => void; onRestore: (restored: Extract<RestoredSnapshot, { status: 'ready' }>) => void;
}) {
  const { locale, text } = useExplorerLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const [loaded, setLoaded] = useState<RestoredSnapshot | { status: 'failed'; reason: string }>();
  const colon = locale === 'zh-TW' ? '：' : ': ';
  const modeName = (mode: Mode | 'both') => text(mode === 'dark' ? 'Dark' : mode === 'light' ? 'Light' : 'Both');

  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    readSnapshot(project.id).then((data) => active && setLoaded(data === undefined
      ? { status: 'failed', reason: 'This snapshot no longer exists. It may have been cleared in another tab. Your current work was not changed.' } : restoreSnapshot(data)),
      (error: unknown) => active && setLoaded({ status: 'failed', reason: storageFailure(error, openFailure) }));
    return () => { active = false; };
  }, [project.id]);

  const ready = loaded?.status === 'ready' ? loaded : undefined;
  const { settings, external, style, compared } = ready?.snapshot ?? {};
  const problem = !loaded || loaded.status === 'ready' ? '' : loaded.status === 'failed' ? loaded.reason
    : loaded.status === 'version' ? 'This snapshot was saved by a newer version of Palette Explorer. Your current work and the snapshot were not changed.'
    : 'This snapshot is damaged and cannot be restored. Your current work and the snapshot were not changed.';
  return createPortal(<dialog ref={dialog} className="style-picker project-dialog" aria-labelledby="snapshot-dialog-title" onClose={onClose}>
    <h2 id="snapshot-dialog-title">{text('Restore snapshot')}</h2>
    <p className="metadata">{project.name} · {explorerDate(locale, project.snapshotAt!)}</p>
    {!loaded && <p role="status">{text('Reading snapshot…')}</p>}
    {problem && <p role="alert" className="error">{text(problem)}</p>}
    {ready && settings && <>
      <ul className="style-changes">
        <li>{text('Theme mode')}{colon}{modeName(settings.mode)}</li>
        <li>{text('Seed')}{colon}<code translate="no">{settings.seed}</code></li>
        <li>{text('Candidates')} / {text('Results')}{colon}{settings.candidates} / {settings.count}</li>
        <li>{text('Locked colors')}{colon}{Object.entries(settings.locks).map(([role, hex]) => `${role} ${hex}`).join(', ') || text('None')}</li>
        {style && <li>{text('Source style')}{colon}{style.name}</li>}
        <li>{text('Saved palettes')}{colon}{ready.candidates.length} · {text('Checked for comparison')}{colon}{compared!.length}</li>
      </ul>
      {external?.project && <p>{text('Project settings for {modes} are not stored. Load the same file again after restoring.').replace('{modes}', external.project.modes.map(modeName).join(' / '))}</p>}
      {external?.design && <p>{text('Style targets from DESIGN.md are not stored. Import the same document again after restoring.')}</p>}
      <p className="field-help">{text('Restoring replaces the current settings, palettes and comparison. Contrast is checked again, and nothing is generated.')}</p>
    </>}
    <div className="actions">
      {ready && <button type="button" className="primary-button" disabled={busy} onClick={() => {
        dialog.current?.close();
        onRestore(ready);
      }}>{text('Restore this snapshot')}</button>}
      <button type="button" onClick={() => dialog.current?.close()}>{text(ready ? 'Cancel' : 'Close')}</button>
    </div>
  </dialog>, document.body);
}
