import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizePath, normalizeRemote, resolveProject } from '../../src/core/project-id.js';

const directories: string[] = [];
async function directory(): Promise<string> {
  await mkdir('.work', { recursive: true });
  const path = await mkdtemp(resolve('.work/project-'));
  directories.push(path);
  return path;
}

afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

describe('project identity', () => {
  it('normalizes SSH, HTTPS, mixed case and suffixes', () => {
    expect(normalizeRemote('git@GitHub.com:RunningZ1/Memux.git')).toBe('github.com/runningz1/memux');
    expect(normalizeRemote('ssh://git@github.com/RunningZ1/Memux.git/')).toBe('github.com/runningz1/memux');
    expect(normalizeRemote('https://github.com/RunningZ1/Memux.git')).toBe('github.com/runningz1/memux');
    expect(normalizePath('D:\\Projects\\memux')).toBe('d:/Projects/memux');
  });

  it('gives a repository and its nested directories the same identity', async () => {
    const path = await directory();
    execFileSync('git', ['init', '-b', 'main', path], { stdio: 'ignore' });
    execFileSync('git', ['-C', path, 'remote', 'add', 'origin', 'https://github.com/runningZ1/memux.git']);
    const nested = join(path, 'src', 'nested');
    await mkdir(nested, { recursive: true });
    expect(resolveProject(path).projectId).toBe('memux-6f360cf6');
    expect(resolveProject(nested).projectId).toBe(resolveProject(path).projectId);
  });

  it.skipIf(process.platform !== 'win32')(
    'resolves an extended Windows path to the same project',
    async () => {
      const path = await directory();
      const nested = join(path, '工作 目录');
      await mkdir(nested);
      execFileSync('git', ['init', '--quiet', path]);
      expect(resolveProject(`\\\\?\\${nested}`)).toEqual(resolveProject(nested));
    },
  );

  it('resolves directory junctions to a stable identity', async () => {
    const path = await directory();
    const target = join(path, 'source');
    const link = join(path, 'linked');
    await mkdir(target);
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(resolveProject(link).projectId).toBe(resolveProject(target).projectId);
  });
});
