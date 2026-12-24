import { projectSchema, projectVersionSchema, versionFacts, workspaceSchemaVersion } from '@palettediverge/palette-schema/workspace';
import type { Project, ProjectVersion, Snapshot, VersionDetails } from '@palettediverge/palette-schema/workspace';
import type { Palette, ThemePair } from '@palettediverge/palette-schema';
import { createEntryId } from './history.tsx';

// 與歷史分開的資料庫：projects 與 versions 是搜尋用的整理資料，themes 以版本 ID 存色票本體，snapshots 每個專案只留最近一份。
type Store = 'projects' | 'versions' | 'themes' | 'snapshots';
type Theme = Palette | ThemePair;

// 紀錄在操作期間被其他分頁移除；與瀏覽器拒絕儲存分開說明。
class MissingRecordError extends Error {}

// 將單次 IndexedDB 請求轉為 Promise；交易是否成功仍以 access 為準。
const ask = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

// 每次操作只用一個交易，任何一步失敗就整筆復原；連線用完即關，不阻擋其他分頁。
async function access<T>(stores: Store[], mode: IDBTransactionMode, work: (store: (name: Store) => IDBObjectStore) => Promise<T>): Promise<T> {
  const opening = indexedDB.open('palettediverge-workspace', workspaceSchemaVersion);
  opening.onupgradeneeded = () => {
    const database = opening.result;
    for (const name of ['projects', 'themes', 'snapshots'] satisfies Store[]) database.createObjectStore(name);
    database.createObjectStore('versions').createIndex('projectId', 'projectId');
  };
  const database = await ask(opening);
  try {
    const transaction = database.transaction(stores, mode);
    const settled = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new DOMException('Workspace transaction aborted.', 'AbortError'));
    });
    const [result] = await Promise.all([work((name) => transaction.objectStore(name)).catch((error: unknown) => {
      // 同步拋出的錯誤不會讓交易自動復原，必須主動中止；交易若已被瀏覽器中止，再次中止會拋錯，以原錯誤為準。
      try { transaction.abort(); } catch { /* 交易已結束 */ }
      throw error;
    }), settled]);
    return result;
  } finally {
    database.close();
  }
}

// 將儲存錯誤轉為介面文案的鍵；空間不足另外指出清理方式，其餘依讀寫情境使用呼叫端的說明。
export function storageFailure(error: unknown, fallback: string) {
  if (error instanceof MissingRecordError) return 'This item was removed in another tab. The list was refreshed.';
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'QuotaExceededError') return 'Browser storage is full, so nothing was changed. Delete versions or clear a project, then try again.';
  if (name === 'VersionError') return 'Project data was saved by a newer version of Palette Explorer, so it was left unchanged.';
  return fallback;
}

// 讀取是信任邊界：格式不符的紀錄略過並計數，不刪除、不修復，其餘紀錄仍可使用。
export async function readProjects() {
  const records = await access(['projects'], 'readonly', (store) => ask(store('projects').getAll()));
  const parsed = records.map((record) => projectSchema.safeParse(record));
  return { projects: parsed.flatMap(({ data }) => data ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), unreadable: parsed.filter(({ success }) => !success).length };
}

// 只讀單一專案的整理資料，不載入色票本體；新版本在前。
export async function readVersions(projectId: string) {
  const records = await access(['versions'], 'readonly', (store) => ask(store('versions').index('projectId').getAll(projectId)));
  const parsed = records.map((record) => projectVersionSchema.safeParse(record));
  return { versions: parsed.flatMap(({ data }) => data ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), unreadable: parsed.filter(({ success }) => !success).length };
}

// 回傳未驗證的色票，由呼叫端以共用匯入規則解析並重算檢查。
export function readThemes(ids: string[]): Promise<unknown[]> {
  return access(['themes'], 'readonly', (store) => Promise.all(ids.map((id) => ask<unknown>(store('themes').get(id)))));
}

// 更新專案的最近使用時間；專案已被其他分頁清除時中止整筆交易，不留下沒有歸屬的紀錄。
async function touchProject(store: IDBObjectStore, id: string, changes: Partial<Project>) {
  const project: unknown = await ask(store.get(id));
  if (!project) throw new MissingRecordError();
  store.put({ ...project, ...changes }, id);
}

// 新專案的建立與最近使用時間相同；獨立建立與保存版本時順帶建立共用。
const newProject = (name: string, now: string): Project => ({ schemaVersion: 1, id: createEntryId(), name, createdAt: now, updatedAt: now });

// 建立空專案並回傳 ID，讓介面隨即切換過去；允許同名，以 ID 區分。
export async function createProject(name: string) {
  const project = newProject(name, new Date().toISOString());
  await access(['projects'], 'readwrite', async (store) => { store('projects').put(project, project.id); });
  return project.id;
}

// 一律新增版本，不覆寫來源；需要新專案時在同一交易建立，失敗不會留下空專案。
export async function addVersion({ project, theme, details, style, sourceId }: {
  project: { id: string } | { name: string }; theme: Theme; details: VersionDetails; style?: ProjectVersion['style']; sourceId?: string;
}) {
  const now = new Date().toISOString();
  const created = 'name' in project ? newProject(project.name, now) : undefined;
  const projectId = created?.id ?? (project as { id: string }).id;
  const version: ProjectVersion = {
    schemaVersion: 1, id: createEntryId(), projectId, createdAt: now, updatedAt: now, ...details, ...versionFacts(theme), ...(style && { style }), ...(sourceId && { sourceId }),
  };
  await access(['projects', 'versions', 'themes'], 'readwrite', async (store) => {
    if (created) store('projects').put(created, projectId);
    else await touchProject(store('projects'), projectId, { updatedAt: now });
    store('versions').put(version, version.id);
    store('themes').put(theme, version.id);
  });
  return projectId;
}

// 只改整理資料；在交易內讀取後合併，只寫入呼叫端傳入的欄位，切換收藏不會蓋掉其他分頁剛改的名稱或備註。
export function updateVersion(id: string, changes: Partial<VersionDetails>) {
  return access(['versions'], 'readwrite', async (store) => {
    const current: unknown = await ask(store('versions').get(id));
    if (!current) throw new MissingRecordError();
    store('versions').put({ ...current, ...changes, updatedAt: new Date().toISOString() }, id);
  });
}

// 只刪這個版本與它的色票副本；其他專案的相同色票與歷史決策不受影響。
export function deleteVersion(id: string) {
  return access(['versions', 'themes'], 'readwrite', async (store) => {
    store('versions').delete(id);
    store('themes').delete(id);
  });
}

// 清除範圍只有此專案的版本、色票副本、快照與專案本身；歷史在另一個資料庫，這裡碰不到。
export function clearProject(id: string) {
  return access(['projects', 'versions', 'themes', 'snapshots'], 'readwrite', async (store) => {
    for (const key of await ask(store('versions').index('projectId').getAllKeys(id))) {
      store('versions').delete(key);
      store('themes').delete(key);
    }
    store('snapshots').delete(id);
    store('projects').delete(id);
  });
}

// 快照本體另包一層，未知版本也能原樣讀出並判斷，不受目前格式影響。
export async function readSnapshot(projectId: string): Promise<unknown> {
  const record = await access(['snapshots'], 'readonly', (store) => ask<{ data: unknown } | undefined>(store('snapshots').get(projectId)));
  return record?.data;
}

// 覆寫前在同一交易檢查既有快照；replaceable 不同意時不寫入並回傳 false，由介面請使用者確認。
export function writeSnapshot(projectId: string, snapshot: Snapshot, replaceable: (current: unknown) => boolean) {
  return access(['projects', 'snapshots'], 'readwrite', async (store) => {
    const current = await ask<{ data: unknown } | undefined>(store('snapshots').get(projectId));
    if (current && !replaceable(current.data)) return false;
    await touchProject(store('projects'), projectId, { updatedAt: snapshot.savedAt, snapshotAt: snapshot.savedAt });
    store('snapshots').put({ data: snapshot }, projectId);
    return true;
  });
}
