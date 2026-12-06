import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { posix } from 'node:path';

export interface ProjectIdentity {
  projectId: string;
  slug: string;
  gitRemote?: string;
  projectDirectory: string;
}

export function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^[A-Z](?=:)/, (letter) => letter.toLowerCase());
}

export function filesystemPath(path: string): string {
  if (process.platform !== 'win32') return path;
  return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
}

export function normalizeRemote(remote: string): string {
  const value = remote.trim();
  const scp = /^(?:[^@/:]+@)?([^/:]+):(.+)$/.exec(value);
  let normalized = value;
  if (/^(?:https?|ssh|git):\/\//i.test(value)) {
    const url = new URL(value);
    normalized = `${url.host}${url.pathname}`;
  } else if (scp && !/^[a-z]:[\\/]/i.test(value)) {
    normalized = `${scp[1]}/${scp[2]}`;
  }
  return normalizePath(normalized)
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
}

function git(cwd: string, args: string[]): string | undefined {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 2500,
  });
  if (result.error && (result.error as NodeJS.ErrnoException).code !== 'ENOENT') throw result.error;
  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

export function resolveProject(cwd: string): ProjectIdentity {
  const real = realpathSync(filesystemPath(cwd));
  const gitDirectory = git(real, ['rev-parse', '--show-toplevel']);
  const projectDirectory = gitDirectory ? realpathSync(gitDirectory) : real;
  const origin = gitDirectory ? git(projectDirectory, ['config', '--get', 'remote.origin.url']) : undefined;
  const gitRemote = origin ? normalizeRemote(origin) : undefined;
  const identity = gitRemote || normalizePath(projectDirectory);
  const slug =
    posix
      .basename(identity)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .slice(0, 32)
      .replace(/^-+|-+$/g, '') || 'project';
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 8);
  return { projectId: `${slug}-${hash}`, slug, gitRemote, projectDirectory };
}
