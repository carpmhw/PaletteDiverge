const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// 版號只接受正式的三段數字；用整數精確比較，不依字串排序。
function parseVersion(version: string) {
  if (!stableVersion.test(version)) throw new Error(`Expected a stable version, got ${JSON.stringify(version)}.`);
  return version.split('.').map((part) => BigInt(part));
}

// 供 GitHub 正式版本基準與工作區版號共用同一排序規則。
export function compareVersion(left: string, right: string): number {
  const other = parseVersion(right);
  for (const [index, value] of parseVersion(left).entries()) {
    if (value !== other[index]) return value > other[index] ? 1 : -1;
  }
  return 0;
}

// Footer 區塊從空行後的第一個 trailer 開始，值可跨段；正文內的關鍵字不算。
function commitLevel(message: string) {
  const paragraphs = message.trimEnd().split(/\r?\n[ \t]*\r?\n/);
  const subject = paragraphs[0].split(/\r?\n/, 1)[0];
  const footerStart = paragraphs.findIndex((part, index) => index > 0 && /^(?:BREAKING CHANGE|[\w-]+)(?:: | #)/.test(part));
  const footer = footerStart < 0 ? '' : paragraphs.slice(footerStart).join('\n\n');
  const header = /^([a-z][a-z0-9-]*)(?:\([^)]+\))?(!)?: /.exec(subject);
  if (header?.[2] || (header && /^BREAKING[ -]CHANGE: .+/m.test(footer))) return 3;
  if (header?.[1] === 'feat') return 2;
  if (header?.[1] === 'fix') return 1;
  return 0;
}

type VersionPlan =
  | { state: 'none' }
  | { state: 'pending'; version: string }
  | { state: 'propose'; suggested: string; version: string; subjects: string[] };

// 核准過但未發佈的版本優先；這裡只決策，不寫入檔案或 Git 參照。
export function proposeVersion({ published, current, commits, occupied, override }: {
  published: string;
  current: string;
  commits: string[];
  occupied: string[];
  override?: string;
}): VersionPlan {
  const order = compareVersion(current, published);
  if (order > 0) return { state: 'pending', version: current };
  if (order < 0) throw new Error(`Current version ${current} is lower than published version ${published}.`);

  const classified = commits.map((message) => ({ subject: message.split(/\r?\n/, 1)[0], level: commitLevel(message) }));
  const level = classified.reduce((highest, commit) => Math.max(highest, commit.level), 0);
  if (!level && !override) return { state: 'none' };
  const position = 3 - level;
  const suggested = parseVersion(published).map((part, index) => index < position ? part : index === position ? part + 1n : 0n).join('.');
  const version = override ?? suggested;
  if (compareVersion(version, published) <= 0 || compareVersion(version, suggested) < 0) {
    throw new Error(`Version override ${version} must be higher than ${published} and not lower than ${suggested}.`);
  }
  if (occupied.includes(version)) throw new Error(`Tag v${version} is already occupied.`);
  return { state: 'propose', suggested, version, subjects: classified.filter(({ level }) => level > 0).map(({ subject }) => subject) };
}
