import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readlink, rename, rmdir, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  ADAPTER_IDS,
  type AdapterId,
  type BackupFileRecord,
  type BackupManifest,
  type LatestBackupMap,
} from '../types/config.js';
import { writeAtomic } from './config-file.js';
import { MemuxError } from './output.js';
import type { MemuxPaths } from './paths.js';

export type BackupChange =
  | { kind: 'file'; path: string; content: string | Buffer }
  | { kind: 'link'; path: string; target: string }
  | { kind: 'remove'; path: string };
export interface BackupPlan {
  cli: AdapterId;
  changes: BackupChange[];
  projectRoot?: string;
}
export interface LifecycleImpact {
  cli: AdapterId;
  path: string;
  action: 'create' | 'replace' | 'remove' | 'restore' | 'move';
  target?: string;
}
interface Fingerprint {
  kind: 'absent' | 'file' | 'link' | 'directory';
  mode?: number;
  sha256?: string;
  target?: string;
}
interface SavedRecord extends BackupFileRecord {
  original: Fingerprint;
  expected: Fingerprint;
  previous?: Fingerprint;
  adjacentPath?: string;
  userModified?: boolean;
}
interface SnapshotManifest extends BackupManifest {
  engine: 1;
  files: SavedRecord[];
}
interface LoadedBackup {
  name: string;
  dir: string;
  manifest: SnapshotManifest;
}
interface Observed {
  fingerprint: Fingerprint;
  content?: Buffer;
}
interface Mutation {
  cli: AdapterId;
  path: string;
  before: Observed;
  after: Fingerprint;
  change?: BackupChange;
  record: SavedRecord;
}
export interface BackupResult {
  impact: LifecycleImpact[];
  warnings: string[];
}

function fail(message: string): never {
  throw new MemuxError('BACKUP_UNSAFE', message);
}
function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
function inside(baseDirectory: string, path: string): boolean {
  const rel = relative(resolve(baseDirectory), resolve(path));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
function same(a: Fingerprint, b: Fingerprint): boolean {
  return a.kind === b.kind && a.mode === b.mode && a.sha256 === b.sha256 && a.target === b.target;
}
const PROJECT_FILES = [
  'CLAUDE.md',
  'CLAUDE.local.md',
  'AGENTS.md',
  'GEMINI.md',
  '.claude/CLAUDE.md',
  '.claude/AGENTS.md',
  '.gemini/GEMINI.md',
];

function validOriginal(paths: MemuxPaths, cli: AdapterId, path: string, projectRoot?: string): void {
  if (!isAbsolute(path) || resolve(path) !== path) fail(`Unapproved original path: ${path}`);
  if (inside(paths.home, path) || resolve(path) === resolve(paths.home))
    fail(`Host path overlaps memux storage: ${path}`);
  if (projectRoot) {
    if (!isAbsolute(projectRoot) || resolve(projectRoot) !== projectRoot)
      fail(`Unapproved project root: ${projectRoot}`);
    if (inside(projectRoot, path)) {
      const relativePath = relative(projectRoot, path).split(sep).join('/');
      if (!PROJECT_FILES.includes(relativePath)) fail(`Unapproved project path: ${path}`);
      return;
    }
  }
  if (!inside(paths[cli], path)) fail(`Unapproved original path: ${path}`);
  const allowed: Record<AdapterId, string[]> = {
    claude: ['CLAUDE.md', 'settings.json', 'skills/memux/SKILL.md'],
    codex: ['AGENTS.md', 'config.toml', 'hooks.json', 'skills/memux/SKILL.md'],
    antigravity: ['AGENTS.md', 'GEMINI.md', 'settings.json', 'config/hooks.json', 'skills/memux/SKILL.md'],
    pi: ['AGENTS.md', 'extensions/memux.ts', 'skills/memux/SKILL.md'],
    omp: [
      'agent/AGENTS.md',
      'agent/extensions/memux.ts',
      'agent/config.yml',
      'config.yml',
      'agent/skills/memux/SKILL.md',
    ],
  };
  const hostRelative = relative(paths[cli], path).split(sep).join('/');
  if (
    !allowed[cli].includes(hostRelative) &&
    !(cli === 'claude' && /^projects\/[^/]+\/memory$/.test(hostRelative))
  )
    fail(`Unapproved managed path: ${path}`);
}
async function statOptional(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

// 每一级父目录都必须是真实目录，避免通过链接访问原件或快照。
export async function assertSafeParents(path: string): Promise<void> {
  let current = dirname(resolve(path));
  while (true) {
    const stat = await statOptional(current);
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) fail(`Unsafe parent directory: ${current}`);
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}
async function observe(path: string): Promise<Observed> {
  await assertSafeParents(path);
  const stat = await statOptional(path);
  if (!stat) return { fingerprint: { kind: 'absent' } };
  if (stat.isSymbolicLink()) return { fingerprint: { kind: 'link', target: await readlink(path) } };
  const mode = stat.mode & 0o7777;
  if (stat.isFile()) {
    const handle = await open(
      path,
      constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW),
    );
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev)
        fail(`File changed during read: ${path}`);
      const content = await handle.readFile();
      const after = await handle.stat();
      const entry = await lstat(path);
      if (
        after.size !== opened.size ||
        after.mtimeMs !== opened.mtimeMs ||
        after.ctimeMs !== opened.ctimeMs ||
        entry.ino !== opened.ino ||
        entry.dev !== opened.dev ||
        entry.isSymbolicLink()
      )
        fail(`File changed during read: ${path}`);
      return { fingerprint: { kind: 'file', mode, sha256: digest(content) }, content };
    } finally {
      await handle.close();
    }
  }
  if (stat.isDirectory()) {
    const entries: [string, Fingerprint][] = [];
    for (const name of (await readdir(path)).sort())
      entries.push([name, (await observe(join(path, name))).fingerprint]);
    return { fingerprint: { kind: 'directory', mode, sha256: digest(JSON.stringify(entries)) } };
  }
  return fail(`Unsupported filesystem object: ${path}`);
}
async function verify(path: string, expected: Fingerprint): Promise<void> {
  if (!same((await observe(path)).fingerprint, expected)) fail(`File changed or snapshot damaged: ${path}`);
}
async function ensureDirectory(path: string): Promise<void> {
  await assertSafeParents(join(path, 'entry'));
  await mkdir(path, { recursive: true });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail(`Unsafe directory: ${path}`);
}
async function readJsonSafe<T>(path: string): Promise<T | undefined> {
  const value = await observe(path);
  if (value.fingerprint.kind === 'absent') return undefined;
  if (!value.content) return fail(`Expected regular JSON file: ${path}`);
  return JSON.parse(value.content.toString('utf8')) as T;
}
async function saveJson(path: string, value: unknown): Promise<void> {
  await assertSafeParents(path);
  const stat = await statOptional(path);
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) fail(`Unsafe metadata file: ${path}`);
  await writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}
function backupsDir(paths: MemuxPaths): string {
  return join(paths.home, 'backups');
}
async function latest(paths: MemuxPaths): Promise<LatestBackupMap> {
  const map = (await readJsonSafe<LatestBackupMap>(join(backupsDir(paths), 'latest.json'))) ?? {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) fail('Invalid latest backup map');
  for (const [id, name] of Object.entries(map)) {
    if (
      !ADAPTER_IDS.includes(id as AdapterId) ||
      typeof name !== 'string' ||
      !/^[0-9TZ-]+-[0-9a-f-]+-(claude|codex|antigravity|pi|omp)$/.test(name) ||
      !name.endsWith(`-${id}`)
    )
      fail('Invalid latest backup pointer');
  }
  return map;
}
function validateFingerprint(value: Fingerprint): void {
  if (!value || !['absent', 'file', 'link', 'directory'].includes(value.kind)) fail('Invalid snapshot kind');
  if (value.kind === 'file' || value.kind === 'directory') {
    if (
      !Number.isInteger(value.mode) ||
      (value.mode ?? -1) < 0 ||
      (value.mode ?? 0) > 0o7777 ||
      !/^[0-9a-f]{64}$/.test(value.sha256 ?? '')
    )
      fail('Invalid snapshot fingerprint');
  }
  if (value.kind === 'link' && (typeof value.target !== 'string' || value.target.includes('\0')))
    fail('Invalid snapshot link');
}
async function loadBackup(paths: MemuxPaths, cli: AdapterId, name: string): Promise<LoadedBackup> {
  const dir = join(backupsDir(paths), name);
  const manifest = await readJsonSafe<SnapshotManifest>(join(dir, 'manifest.json'));
  if (
    !manifest ||
    manifest.version !== 1 ||
    manifest.engine !== 1 ||
    manifest.cli !== cli ||
    !Array.isArray(manifest.files) ||
    !Array.isArray(manifest.createdFiles)
  )
    return fail(`Invalid backup manifest: ${dir}`);
  const seen = new Set<string>();
  for (const record of manifest.files) {
    validOriginal(paths, cli, record.originalPath, record.projectRoot);
    if (seen.has(record.originalPath)) fail('Duplicate manifest path');
    seen.add(record.originalPath);
    validateFingerprint(record.original);
    validateFingerprint(record.expected);
    if (record.previous) validateFingerprint(record.previous);
    if (record.existed !== (record.original.kind !== 'absent')) fail('Inconsistent existence record');
    if (record.original.kind === 'file') {
      if (!/^files\/[0-9a-f-]+$/.test(record.backupRelPath ?? '') || record.sha256 !== record.original.sha256)
        fail('Invalid snapshot file path or hash');
      await verify(join(dir, record.backupRelPath as string), record.original);
    } else if (record.backupRelPath) fail('Unexpected snapshot file path');
    if (record.original.kind === 'directory') {
      if (
        !record.adjacentPath ||
        dirname(record.adjacentPath) !== dirname(record.originalPath) ||
        !basename(record.adjacentPath).startsWith(`.${basename(record.originalPath)}.memux-original.`) ||
        !/^[0-9a-f-]{36}$/.test(
          basename(record.adjacentPath).slice(`.${basename(record.originalPath)}.memux-original.`.length),
        )
      )
        fail('Invalid adjacent directory snapshot');
      const moved = await statOptional(record.adjacentPath);
      if (moved) await verify(record.adjacentPath, record.original);
      else await verify(record.originalPath, record.original);
    } else if (record.adjacentPath) fail('Unexpected adjacent snapshot');
  }
  if (
    manifest.createdFiles.some(
      (path) => !seen.has(path) || manifest.files.find((item) => item.originalPath === path)?.existed,
    )
  )
    fail('Invalid created-files list');
  validateDisjoint([...seen]);
  return { name, dir, manifest };
}
function validateDisjoint(paths: string[]): void {
  for (let index = 0; index < paths.length; index++)
    for (const other of paths.slice(index + 1)) {
      const path = paths[index] as string;
      if (resolve(path) === resolve(other) || inside(path, other) || inside(other, path))
        fail(`Overlapping transaction paths: ${path}, ${other}`);
    }
}
function desired(change: BackupChange, before: Fingerprint): Fingerprint {
  if (change.kind === 'remove') return { kind: 'absent' };
  if (change.kind === 'link')
    return {
      kind: 'link',
      target: process.platform === 'win32' ? resolve(dirname(change.path), change.target) : change.target,
    };
  return {
    kind: 'file',
    mode: before.kind === 'file' ? before.mode : process.platform === 'win32' ? 0o666 : 0o600,
    sha256: digest(change.content),
  };
}
async function deleteEntry(path: string): Promise<void> {
  const stat = await statOptional(path);
  if (!stat) return;
  if (stat.isDirectory() && !stat.isSymbolicLink()) await rmdir(path);
  else await unlink(path);
}
async function install(path: string, state: Observed): Promise<void> {
  await assertSafeParents(path);
  await ensureDirectory(dirname(path));
  const current = await statOptional(path);
  if (current && (!current.isFile() || current.isSymbolicLink() || state.fingerprint.kind !== 'file'))
    await deleteEntry(path);
  if (state.fingerprint.kind === 'file') {
    if (!state.content) fail(`Missing restore bytes: ${path}`);
    await writeAtomic(path, state.content, state.fingerprint.mode);
  } else if (state.fingerprint.kind === 'link') {
    await symlink(
      state.fingerprint.target as string,
      path,
      process.platform === 'win32' ? 'junction' : undefined,
    );
  }
}
async function originalState(backup: LoadedBackup, record: SavedRecord): Promise<Observed> {
  if (record.original.kind === 'file') return observe(join(backup.dir, record.backupRelPath as string));
  return { fingerprint: record.original };
}

// 调用者负责持有统一锁，避免与 store 的初始化锁形成嵌套。
export async function applyBackupPlans(
  paths: MemuxPaths,
  plans: BackupPlan[],
  options: { dryRun?: boolean; commit?: () => Promise<void>; repair?: boolean } = {},
): Promise<BackupResult> {
  const map = await latest(paths);
  const loaded: LoadedBackup[] = [];
  const mutations: Mutation[] = [];
  const impact: LifecycleImpact[] = [];
  const warnings: string[] = [];
  const newSnapshots: { backup: LoadedBackup; record: SavedRecord; observed: Observed }[] = [];
  for (const plan of plans) {
    if (loaded.some((item) => item.manifest.cli === plan.cli)) fail('Duplicate adapter transaction');
    const name =
      map[plan.cli] ?? `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}-${plan.cli}`;
    const backup = map[plan.cli]
      ? await loadBackup(paths, plan.cli, name)
      : {
          name,
          dir: join(backupsDir(paths), name),
          manifest: {
            version: 1 as const,
            engine: 1 as const,
            cli: plan.cli,
            timestamp: new Date().toISOString(),
            createdFiles: [],
            files: [],
          },
        };
    loaded.push(backup);
    for (const change of plan.changes) {
      validOriginal(paths, plan.cli, change.path, plan.projectRoot);
      if (change.kind === 'link' && (!isAbsolute(change.target) || !inside(paths.home, change.target)))
        fail(`Unapproved link target: ${change.target}`);
      const before = await observe(change.path);
      let record = backup.manifest.files.find((item) => item.originalPath === change.path);
      if (record && !same(before.fingerprint, record.expected)) {
        if (!options.repair) fail(`User changes prevent takeover: ${change.path}`);
        if (
          before.fingerprint.kind !== 'absent' &&
          before.fingerprint.kind !== 'file' &&
          !(before.fingerprint.kind === 'link' && record.expected.kind === 'link')
        )
          fail(`Unsafe object prevents repair: ${change.path}`);
        if (before.fingerprint.kind === 'file') {
          record.userModified = true;
          warnings.push(
            `Repair preserves current user edits. Pristine eject requires resolving edits in ${change.path}.`,
          );
        }
      }
      const after = desired(change, before.fingerprint);
      if (same(before.fingerprint, after)) continue;
      if (!record) {
        record = {
          originalPath: change.path,
          existed: before.fingerprint.kind !== 'absent',
          original: before.fingerprint,
          expected: before.fingerprint,
          ...(plan.projectRoot && inside(plan.projectRoot, change.path)
            ? { projectRoot: plan.projectRoot }
            : {}),
        };
        if (before.fingerprint.kind === 'file') {
          record.backupRelPath = `files/${randomUUID()}`;
          record.sha256 = before.fingerprint.sha256;
        }
        if (before.fingerprint.kind === 'directory')
          record.adjacentPath = join(
            dirname(change.path),
            `.${basename(change.path)}.memux-original.${randomUUID()}`,
          );
        backup.manifest.files.push(record);
        if (!record.existed) backup.manifest.createdFiles.push(change.path);
        newSnapshots.push({ backup, record, observed: before });
      }
      if (before.fingerprint.kind === 'directory' && record.original.kind !== 'directory')
        fail(`Unexpected directory at ${change.path}`);
      mutations.push({ cli: plan.cli, path: change.path, before, after, change, record });
      impact.push({
        cli: plan.cli,
        path: change.path,
        action:
          before.fingerprint.kind === 'directory'
            ? 'move'
            : change.kind === 'remove'
              ? 'remove'
              : before.fingerprint.kind === 'absent'
                ? 'create'
                : 'replace',
        ...(change.kind === 'link' ? { target: change.target } : {}),
      });
    }
  }
  validateDisjoint(mutations.map((item) => item.path));
  if (options.dryRun || mutations.length === 0) {
    if (!options.dryRun) await options.commit?.();
    return { impact, warnings };
  }
  // 全部原件完成预检之后才允许写入任何备份。
  for (const mutation of mutations) await verify(mutation.path, mutation.before.fingerprint);
  for (const { backup, record, observed } of newSnapshots) {
    await ensureDirectory(join(backup.dir, 'files'));
    if (record.backupRelPath) {
      await writeAtomic(
        join(backup.dir, record.backupRelPath),
        observed.content as Buffer,
        record.original.mode,
      );
      await verify(join(backup.dir, record.backupRelPath), record.original);
    }
  }
  for (const mutation of mutations) {
    mutation.record.previous = mutation.before.fingerprint;
    mutation.record.expected = mutation.after;
  }
  for (const backup of loaded) {
    await saveJson(join(backup.dir, 'manifest.json'), backup.manifest);
    map[backup.manifest.cli] = backup.name;
  }
  await saveJson(join(backupsDir(paths), 'latest.json'), map);
  const applied: Mutation[] = [];
  try {
    for (const mutation of mutations) {
      await verify(mutation.path, mutation.before.fingerprint);
      applied.push(mutation);
      if (mutation.before.fingerprint.kind === 'directory') {
        const adjacent = mutation.record.adjacentPath as string;
        if (await statOptional(adjacent)) fail(`Snapshot path already exists: ${adjacent}`);
        await rename(mutation.path, adjacent);
        await verify(adjacent, mutation.before.fingerprint);
      }
      if (mutation.change?.kind === 'file')
        await install(mutation.path, {
          fingerprint: mutation.after,
          content: Buffer.from(mutation.change.content),
        });
      else await install(mutation.path, { fingerprint: mutation.after });
      await verify(mutation.path, mutation.after);
    }
    await options.commit?.();
  } catch (error) {
    // 仅撤销仍然符合本次写入状态的路径，发生并发改动时保留现场与快照。
    const failures: unknown[] = [];
    for (const mutation of applied.reverse()) {
      try {
        const current = (await observe(mutation.path)).fingerprint;
        if (
          !same(current, mutation.after) &&
          !same(current, mutation.before.fingerprint) &&
          !(mutation.before.fingerprint.kind === 'directory' && current.kind === 'absent')
        )
          fail(`Concurrent change prevents rollback: ${mutation.path}`);
        if (mutation.before.fingerprint.kind === 'directory') {
          const adjacent = mutation.record.adjacentPath as string;
          if (await statOptional(adjacent)) {
            await verify(adjacent, mutation.before.fingerprint);
            await deleteEntry(mutation.path);
            await rename(adjacent, mutation.path);
          }
        } else await install(mutation.path, mutation.before);
        mutation.record.expected = mutation.before.fingerprint;
        mutation.record.previous = undefined;
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    for (const mutation of mutations.filter((item) => !applied.includes(item))) {
      mutation.record.expected = mutation.before.fingerprint;
      mutation.record.previous = undefined;
    }
    for (const backup of loaded) await saveJson(join(backup.dir, 'manifest.json'), backup.manifest);
    if (failures.length)
      throw new AggregateError(
        [error, ...failures],
        'Transaction failed. Pristine snapshots were retained for recovery.',
      );
    throw error;
  }
  for (const mutation of mutations) mutation.record.previous = undefined;
  for (const backup of loaded) await saveJson(join(backup.dir, 'manifest.json'), backup.manifest);
  return { impact, warnings };
}

export async function restoreBackups(
  paths: MemuxPaths,
  ids: AdapterId[],
  options: { dryRun?: boolean; commit?: () => Promise<void>; projectOnly?: boolean } = {},
): Promise<BackupResult> {
  const map = await latest(paths);
  const backups: LoadedBackup[] = [];
  const restores: { backup: LoadedBackup; record: SavedRecord; current: Observed; original: Observed }[] = [];
  const warnings: string[] = [];
  for (const cli of [...new Set(ids)]) {
    const name = map[cli];
    if (!name) {
      warnings.push(`No active backup for ${cli}.`);
      continue;
    }
    const backup = await loadBackup(paths, cli, name);
    const selected = backup.manifest.files.filter((record) => !options.projectOnly || record.projectRoot);
    if (selected.length === 0) {
      warnings.push(`No project files are managed for ${cli}.`);
      continue;
    }
    backups.push(backup);
    for (const record of selected) {
      if (record.userModified)
        fail(
          `User edits retained during repair prevent pristine eject: ${record.originalPath}. Preserve those edits before restoring the original snapshot.`,
        );
      const current = await observe(record.originalPath);
      if (
        !same(current.fingerprint, record.expected) &&
        !(record.previous && same(current.fingerprint, record.previous))
      )
        fail(`User changes prevent eject: ${record.originalPath}`);
      restores.push({ backup, record, current, original: await originalState(backup, record) });
    }
  }
  validateDisjoint(restores.map((item) => item.record.originalPath));
  const impact = restores.map(({ backup, record }) => ({
    cli: backup.manifest.cli,
    path: record.originalPath,
    action: 'restore' as const,
  }));
  if (options.dryRun) return { impact, warnings };
  // 所有快照、所有当前状态均已验证，才开始逐项恢复。
  for (const { record, current } of restores) await verify(record.originalPath, current.fingerprint);
  for (const { record } of restores) record.previous = record.original;
  for (const backup of backups) await saveJson(join(backup.dir, 'manifest.json'), backup.manifest);
  for (const { backup, record, current, original } of restores) {
    await verify(record.originalPath, current.fingerprint);
    if (record.original.kind === 'directory') {
      const adjacent = record.adjacentPath as string;
      if (await statOptional(adjacent)) {
        await verify(adjacent, record.original);
        await deleteEntry(record.originalPath);
        await rename(adjacent, record.originalPath);
      }
    } else await install(record.originalPath, original);
    await verify(record.originalPath, record.original);
    record.expected = record.original;
    record.previous = undefined;
    await saveJson(join(backup.dir, 'manifest.json'), backup.manifest);
  }
  await options.commit?.();
  if (!options.projectOnly) {
    for (const backup of backups) delete map[backup.manifest.cli];
  }
  if (backups.length) await saveJson(join(backupsDir(paths), 'latest.json'), map);
  return { impact, warnings };
}

export async function activeBackupIds(paths: MemuxPaths): Promise<AdapterId[]> {
  const map = await latest(paths);
  return ADAPTER_IDS.filter((id) => map[id] !== undefined);
}
