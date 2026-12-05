import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { activeBackupIds, applyBackupPlans, restoreBackups } from '../../src/core/backup.js';
import { readJson, writeAtomic, writeJson } from '../../src/core/config-file.js';
import type { MemuxPaths } from '../../src/core/paths.js';
import type { BackupManifest } from '../../src/types/config.js';

const repository = resolve(import.meta.dirname, '../..');
const sandboxes: string[] = [];
let original: Buffer;
let replacement: Buffer;
let changedByUser: Buffer;

beforeAll(async () => {
  // 使用仓库中的真实文件字节作为输入，所有操作均发生在独立沙箱。
  original = await readFile(join(repository, 'package.json'));
  replacement = await readFile(join(repository, 'src/core/backup.ts'));
  changedByUser = await readFile(join(repository, 'src/core/paths.ts'));
});
afterEach(async () => {
  for (const sandbox of sandboxes.splice(0)) await rm(sandbox, { recursive: true, force: true });
});
async function sandbox(): Promise<MemuxPaths> {
  await mkdir(join(repository, '.work'), { recursive: true });
  const base = await mkdtemp(join(repository, '.work/backup-unit-'));
  sandboxes.push(base);
  return {
    home: join(base, '.memux'),
    userHome: base,
    claude: join(base, '.claude'),
    claudeManaged: join(base, 'managed'),
    codex: join(base, '.codex'),
    antigravity: join(base, '.gemini'),
    pi: join(base, '.pi/agent'),
    omp: join(base, '.omp'),
  };
}
async function currentManifest(
  paths: MemuxPaths,
  cli = 'claude',
): Promise<{ path: string; manifest: BackupManifest }> {
  const pointers = await readJson<Record<string, string>>(join(paths.home, 'backups/latest.json'));
  const name = pointers?.[cli];
  if (!name) throw new Error('Expected an active backup');
  const path = join(paths.home, 'backups', name, 'manifest.json');
  const manifest = await readJson<BackupManifest>(path);
  if (!manifest) throw new Error('Expected a persisted manifest');
  return { path, manifest };
}

describe('transactional backup engine on the local filesystem', () => {
  it('restores original bytes and permissions, deletes created files and preserves the first snapshot', async () => {
    const paths = await sandbox();
    const entry = join(paths.claude, 'CLAUDE.md');
    const settings = join(paths.claude, 'settings.json');
    await writeAtomic(entry, original);
    await chmod(entry, 0o640);
    const mode = (await lstat(entry)).mode & 0o7777;
    await applyBackupPlans(paths, [
      {
        cli: 'claude',
        changes: [
          { kind: 'file', path: entry, content: replacement },
          { kind: 'file', path: settings, content: original },
        ],
      },
    ]);
    const first = await currentManifest(paths);
    const snapshot = first.manifest.files.find((item) => item.originalPath === entry);
    expect(snapshot?.sha256).toBeDefined();
    for (let repeat = 0; repeat < 3; repeat++) {
      const result = await applyBackupPlans(paths, [
        {
          cli: 'claude',
          changes: [
            { kind: 'file', path: entry, content: replacement },
            { kind: 'file', path: settings, content: original },
          ],
        },
      ]);
      expect(result.impact).toEqual([]);
    }
    expect((await currentManifest(paths)).path).toBe(first.path);
    await applyBackupPlans(paths, [
      { cli: 'claude', changes: [{ kind: 'file', path: entry, content: changedByUser }] },
    ]);
    await restoreBackups(paths, ['claude']);
    expect(await readFile(entry)).toEqual(original);
    expect((await lstat(entry)).mode & 0o7777).toBe(mode);
    await expect(lstat(settings)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await activeBackupIds(paths)).toEqual([]);
  });

  it('preflights every adapter before creating snapshots or modifying any original', async () => {
    const paths = await sandbox();
    const entry = join(paths.claude, 'CLAUDE.md');
    await writeAtomic(entry, original);
    await expect(
      applyBackupPlans(paths, [
        { cli: 'claude', changes: [{ kind: 'file', path: entry, content: replacement }] },
        {
          cli: 'codex',
          changes: [{ kind: 'file', path: join(paths.codex, 'unapproved.json'), content: original }],
        },
      ]),
    ).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
    expect(await readFile(entry)).toEqual(original);
    await expect(lstat(paths.home)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('performs dry-run takeover and eject without any filesystem changes', async () => {
    const paths = await sandbox();
    const entry = join(paths.claude, 'CLAUDE.md');
    await writeAtomic(entry, original);
    const plans = [
      { cli: 'claude' as const, changes: [{ kind: 'file' as const, path: entry, content: replacement }] },
    ];
    expect((await applyBackupPlans(paths, plans, { dryRun: true })).impact).toHaveLength(1);
    await expect(lstat(paths.home)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(entry)).toEqual(original);
    await applyBackupPlans(paths, plans);
    const metadata = await currentManifest(paths);
    const bytes = await readFile(metadata.path);
    await restoreBackups(paths, ['claude'], { dryRun: true });
    expect(await readFile(entry)).toEqual(replacement);
    expect(await readFile(metadata.path)).toEqual(bytes);
    expect(await activeBackupIds(paths)).toEqual(['claude']);
  });

  it('refuses eject of the entire transaction when a user changed a managed file', async () => {
    const paths = await sandbox();
    const entry = join(paths.claude, 'CLAUDE.md');
    const settings = join(paths.claude, 'settings.json');
    await writeAtomic(entry, original);
    await applyBackupPlans(paths, [
      {
        cli: 'claude',
        changes: [
          { kind: 'file', path: entry, content: replacement },
          { kind: 'file', path: settings, content: original },
        ],
      },
    ]);
    await writeAtomic(settings, changedByUser);
    await expect(restoreBackups(paths, ['claude'])).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
    expect(await readFile(settings)).toEqual(changedByUser);
    expect(await readFile(entry)).toEqual(replacement);
    expect(await activeBackupIds(paths)).toEqual(['claude']);
    await expect(
      applyBackupPlans(paths, [
        { cli: 'claude', changes: [{ kind: 'file', path: settings, content: original }] },
      ]),
    ).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
  });

  it('validates snapshot hashes before restoring any original', async () => {
    const paths = await sandbox();
    const entry = join(paths.claude, 'CLAUDE.md');
    await writeAtomic(entry, original);
    await applyBackupPlans(paths, [
      { cli: 'claude', changes: [{ kind: 'file', path: entry, content: replacement }] },
    ]);
    const { path, manifest } = await currentManifest(paths);
    const record = manifest.files[0];
    if (!record?.backupRelPath) throw new Error('Expected a file snapshot');
    await writeAtomic(join(path, '..', record.backupRelPath), changedByUser);
    await expect(restoreBackups(paths, ['claude'])).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
    expect(await readFile(entry)).toEqual(replacement);
  });

  it('rejects manifest path traversal and unapproved original paths', async () => {
    const paths = await sandbox();
    const entry = join(paths.claude, 'CLAUDE.md');
    await writeAtomic(entry, original);
    await applyBackupPlans(paths, [
      { cli: 'claude', changes: [{ kind: 'file', path: entry, content: replacement }] },
    ]);
    const { path, manifest } = await currentManifest(paths);
    const record = manifest.files[0];
    if (!record) throw new Error('Expected a file record');
    const originalRel = record.backupRelPath;
    record.backupRelPath = '../../package.json';
    await writeJson(path, manifest);
    await expect(restoreBackups(paths, ['claude'])).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
    record.backupRelPath = originalRel;
    record.originalPath = join(paths.userHome, 'package.json');
    await writeJson(path, manifest);
    await expect(restoreBackups(paths, ['claude'])).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
    expect(await readFile(entry)).toEqual(replacement);
  });

  it('restores a moved native directory with nested files and links without following them', async () => {
    const paths = await sandbox();
    const memory = join(paths.claude, 'projects/local-project/memory');
    const destination = join(paths.home, 'projects/local-project');
    const outside = join(paths.userHome, 'outside');
    await writeAtomic(join(memory, 'topics/native.md'), original);
    await writeAtomic(join(outside, 'preserved.md'), changedByUser);
    await mkdir(destination, { recursive: true });
    await symlink(outside, join(memory, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    const link = await readlink(join(memory, 'external'));
    await applyBackupPlans(paths, [
      { cli: 'claude', changes: [{ kind: 'link', path: memory, target: destination }] },
    ]);
    expect((await lstat(memory)).isSymbolicLink()).toBe(true);
    const siblings = await readdir(join(memory, '..'));
    expect(siblings.some((name) => name.startsWith('.memory.memux-original.'))).toBe(true);
    await restoreBackups(paths, ['claude']);
    expect((await lstat(memory)).isDirectory()).toBe(true);
    expect(await readFile(join(memory, 'topics/native.md'))).toEqual(original);
    expect(await readlink(join(memory, 'external'))).toBe(link);
    expect(await readFile(join(outside, 'preserved.md'))).toEqual(changedByUser);
  });

  it('rejects a tampered moved directory before replacing the managed link', async () => {
    const paths = await sandbox();
    const memory = join(paths.claude, 'projects/local-project/memory');
    const destination = join(paths.home, 'projects/local-project');
    await writeAtomic(join(memory, 'MEMORY.md'), original);
    await mkdir(destination, { recursive: true });
    await applyBackupPlans(paths, [
      { cli: 'claude', changes: [{ kind: 'link', path: memory, target: destination }] },
    ]);
    const sibling = (await readdir(join(memory, '..'))).find((name) =>
      name.startsWith('.memory.memux-original.'),
    );
    if (!sibling) throw new Error('Expected an adjacent snapshot');
    await writeAtomic(join(memory, '..', sibling, 'MEMORY.md'), changedByUser);
    await expect(restoreBackups(paths, ['claude'])).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
    expect((await lstat(memory)).isSymbolicLink()).toBe(true);
  });

  it('restores the original link target and keeps its external contents intact', async () => {
    const paths = await sandbox();
    const originalTarget = join(paths.userHome, 'native');
    const target = join(paths.home, 'projects/local-project');
    const memory = join(paths.claude, 'projects/local-project/memory');
    await writeAtomic(join(originalTarget, 'MEMORY.md'), original);
    await mkdir(join(memory, '..'), { recursive: true });
    await mkdir(target, { recursive: true });
    await symlink(originalTarget, memory, process.platform === 'win32' ? 'junction' : 'dir');
    const previousTarget = await readlink(memory);
    await applyBackupPlans(paths, [{ cli: 'claude', changes: [{ kind: 'link', path: memory, target }] }]);
    await restoreBackups(paths, ['claude']);
    expect(await readlink(memory)).toBe(previousTarget);
    expect(await readFile(join(originalTarget, 'MEMORY.md'))).toEqual(original);
  });

  it('rejects symlink parents before modifying their external files', async () => {
    const paths = await sandbox();
    const outside = join(paths.userHome, 'outside');
    await writeAtomic(join(outside, 'CLAUDE.md'), original);
    await symlink(outside, paths.claude, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(
      applyBackupPlans(paths, [
        {
          cli: 'claude',
          changes: [{ kind: 'file', path: join(paths.claude, 'CLAUDE.md'), content: replacement }],
        },
      ]),
    ).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
    expect(await readFile(join(outside, 'CLAUDE.md'))).toEqual(original);
    await expect(lstat(paths.home)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('restores completed changes when the real commit write fails', async () => {
    const paths = await sandbox();
    const entry = join(paths.claude, 'CLAUDE.md');
    const extension = join(paths.pi, 'extensions/memux.ts');
    const blocked = join(paths.userHome, 'blocked');
    await writeAtomic(entry, original);
    await mkdir(blocked);
    await expect(
      applyBackupPlans(
        paths,
        [
          { cli: 'claude', changes: [{ kind: 'file', path: entry, content: replacement }] },
          { cli: 'pi', changes: [{ kind: 'file', path: extension, content: replacement }] },
        ],
        { commit: () => writeAtomic(blocked, original) },
      ),
    ).rejects.toMatchObject({ code: 'UNSAFE_WRITE' });
    expect(await readFile(entry)).toEqual(original);
    await expect(lstat(extension)).rejects.toMatchObject({ code: 'ENOENT' });
    await restoreBackups(paths, ['claude', 'pi']);
    expect(await activeBackupIds(paths)).toEqual([]);
  });

  it('isolates adapter backups and supports ejecting them independently', async () => {
    const paths = await sandbox();
    const claude = join(paths.claude, 'CLAUDE.md');
    const codex = join(paths.codex, 'AGENTS.md');
    await writeAtomic(claude, original);
    await writeAtomic(codex, changedByUser);
    await applyBackupPlans(paths, [
      { cli: 'claude', changes: [{ kind: 'file', path: claude, content: replacement }] },
      { cli: 'codex', changes: [{ kind: 'file', path: codex, content: replacement }] },
    ]);
    await restoreBackups(paths, ['claude']);
    expect(await readFile(claude)).toEqual(original);
    expect(await readFile(codex)).toEqual(replacement);
    expect(await activeBackupIds(paths)).toEqual(['codex']);
    await restoreBackups(paths, ['codex']);
    expect(await readFile(codex)).toEqual(changedByUser);
  });

  it('backs up project instruction files and restores them with project-only eject', async () => {
    const paths = await sandbox();
    const project = join(paths.userHome, 'project');
    const projectFile = join(project, 'CLAUDE.md');
    const hostFile = join(paths.claude, 'CLAUDE.md');
    await writeAtomic(projectFile, original);
    await writeAtomic(hostFile, original);
    await applyBackupPlans(paths, [
      {
        cli: 'claude',
        projectRoot: project,
        changes: [
          { kind: 'file', path: projectFile, content: replacement },
          { kind: 'file', path: hostFile, content: replacement },
        ],
      },
    ]);
    const { manifest } = await currentManifest(paths);
    expect(manifest.files.find((record) => record.originalPath === projectFile)?.projectRoot).toBe(project);
    await restoreBackups(paths, ['claude'], { projectOnly: true });
    expect(await readFile(projectFile)).toEqual(original);
    expect(await readFile(hostFile)).toEqual(replacement);
    await restoreBackups(paths, ['claude']);
    expect(await readFile(hostFile)).toEqual(original);
    expect(await activeBackupIds(paths)).toEqual([]);
  });

  it('rejects project paths outside the approved instruction files', async () => {
    const paths = await sandbox();
    const project = join(paths.userHome, 'project');
    await expect(
      applyBackupPlans(paths, [
        {
          cli: 'claude',
          projectRoot: project,
          changes: [{ kind: 'file', path: join(project, 'src/index.ts'), content: original }],
        },
      ]),
    ).rejects.toMatchObject({ code: 'BACKUP_UNSAFE' });
  });
});
