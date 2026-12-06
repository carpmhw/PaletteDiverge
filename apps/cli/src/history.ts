import { randomUUID } from 'node:crypto';
import { mkdir, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Option } from 'commander';
import type { Command } from 'commander';
import { canonicalJson } from '@palettediverge/color-engine';
import { ContractError, historySchema, historyStatusSchema, modeSchema } from '@palettediverge/palette-schema';
import type { History, HistoryStatus, Mode, Palette, ThemePair } from '@palettediverge/palette-schema';
import { assertWritableDestination, readJson, writeArtifacts } from './files.ts';

// 只讀使用者指定的檔案；新檔以空歷史開始，存在但格式錯誤的檔案不可被覆寫。
export async function readHistory(path: string, allowMissing = false): Promise<History> {
  try {
    return historySchema.parse(await readJson(path));
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 1, entries: [] };
    throw error;
  }
}

// CLI 所有歷史指令都要求使用者提供路徑，不搜尋 cwd、家目錄或別的專案。
export function registerHistory(program: Command, parseTheme: (input: unknown) => Palette | ThemePair, skillRoot?: string) {
  const history = program.command('history').description('Manage an explicitly named local history JSON file');
  type Source = { file: string };
  const status = () => new Option('--status <status>').choices(historyStatusSchema.options);
  // 同一交換契約用於匯入、匯出和原子寫入；沿用 Skill 路徑保護。
  const write = (path: string, document: History, force: boolean) =>
    writeArtifacts(path, new Map([['output', `${canonicalJson(document)}\n`]]), { force, directory: false, skillRoot });
  // 所有歷史檔寫入，包括匯出覆蓋，都透過同一目的檔鎖保護。
  const withLock = async (path: string, writeLocked: (target: string) => Promise<void>) => {
    const target = await assertWritableDestination(path, skillRoot);
    await mkdir(dirname(target), { recursive: true });
    const lockPath = join(await realpath(dirname(target)), `${basename(target)}.palette-history-lock`);
    const lock = await open(lockPath, 'wx').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error(`History is locked by another writer: ${lockPath}`);
      throw error;
    });
    try {
      await writeLocked(target);
    } finally {
      await lock.close();
      await rm(lockPath);
    }
  };
  // 變更現有歷史時，讀取也在鎖內，避免先取得過期的文件內容。
  const mutate = (path: string, update: (document: History) => History, allowMissing = false) =>
    withLock(path, async (target) => write(target, update(await readHistory(target, allowMissing)), true));
  // 交換以紀錄 ID 為準，重複加入同一份檔案不另外製造紀錄。
  const merge = (document: History, incoming: History): History => ({
    ...document,
    entries: [...new Map([...document.entries, ...incoming.entries].map((entry) => [entry.id, entry])).values()],
  });

  history.command('list').requiredOption('--file <path>').addOption(status())
    .addOption(new Option('--mode <mode>').choices([...modeSchema.options, 'both']))
    .option('--query <seed-or-id>').option('--json')
    .action(async ({ file, status, mode, query }: Source & { status?: HistoryStatus; mode?: Mode | 'both'; query?: string }) => {
      const document = await readHistory(file);
      const term = query?.toLowerCase();
      const entries = document.entries.filter(({ id, theme, status: entryStatus }) => {
        const pair = 'pairId' in theme;
        const entryMode = pair ? 'both' : theme.mode;
        const values = pair ? [id, theme.pairId, theme.dark.seed, theme.light.seed] : [id, theme.id, theme.seed];
        return (!status || status === entryStatus) && (!mode || mode === entryMode)
          && (!term || values.some((value) => value.toLowerCase().includes(term)));
      });
      console.log(canonicalJson({ ...document, entries }));
    });
  history.command('add <input>').requiredOption('--file <path>').addOption(status())
    .action(async (path: string, { file, status }: Source & { status?: HistoryStatus }) => {
      const input = await readJson(path);
      if (input && typeof input === 'object' && 'entries' in input) {
        if (status) throw new ContractError('INVALID_INPUT', 'Imported history already has a status for each entry.');
        const incoming = historySchema.parse(input);
        await mutate(file, (document) => merge(document, incoming), true);
        console.log(canonicalJson(incoming));
        return;
      }
      const entry = { id: randomUUID(), createdAt: new Date().toISOString(), status: status ?? 'saved', theme: parseTheme(input) } as const;
      await mutate(file, (document) => ({ ...document, entries: [...document.entries, entry] }), true);
      console.log(canonicalJson(entry));
    });
  history.command('delete <id>').requiredOption('--file <path>')
    .action(async (id: string, { file }: Source) => {
      await mutate(file, (document) => {
        const entries = document.entries.filter((entry) => entry.id !== id);
        if (entries.length === document.entries.length) throw new ContractError('INVALID_INPUT', `Unknown history entry: ${id}`);
        return { ...document, entries };
      });
    });
  history.command('clear').requiredOption('--file <path>').option('--yes')
    .action(async ({ file, yes }: Source & { yes?: boolean }) => {
      if (!yes) throw new ContractError('INVALID_INPUT', 'Use --yes to confirm clearing the history.');
      await mutate(file, (document) => ({ ...document, entries: [] }));
    });
  history.command('import <input>').requiredOption('--file <path>')
    .action(async (input: string, { file }: Source) => {
      const incoming = await readHistory(input);
      await mutate(file, (document) => merge(document, incoming), true);
    });
  history.command('export').requiredOption('--file <path>').requiredOption('--out <path>').option('--force')
    .action(async ({ file, out, force }: Source & { out: string; force?: boolean }) => {
      if (resolve(file) === resolve(out)) throw new ContractError('INVALID_INPUT', 'Choose a different history export path.');
      const document = await readHistory(file);
      await withLock(out, (target) => write(target, document, force === true));
    });
}
