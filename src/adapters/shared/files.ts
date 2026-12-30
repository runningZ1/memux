import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { pathExists, readText } from '../../core/config-file.js';
import { hasManagedBlock, injectTop, isManagedBlockAtTop } from '../../core/managed-block.js';
import { MemuxError } from '../../core/output.js';
import { renderProtocolBlock } from '../../templates/protocol-block.js';
import { SKILL_MD } from '../../templates/skill-md.js';
import type { Change, HealthIssue, NativeMemoryItem } from '../../types/adapter.js';
import type { AdapterId } from '../../types/config.js';

export function object(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MemuxError('CONFIG_PARSE_ERROR', `Expected an object in ${description}.`);
  }
  return value as Record<string, unknown>;
}

export async function assertOwnedPath(path: string, configDir: string): Promise<void> {
  let current = resolve(path);
  const boundary = resolve(configDir);
  while (true) {
    if (await pathExists(current)) {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new MemuxError('UNSAFE_WRITE', `Symbolic link at ${current}.`);
    }
    if (current === boundary) return;
    const parent = dirname(current);
    if (parent === current || relative(boundary, parent).startsWith('..')) {
      throw new MemuxError('UNSAFE_WRITE', `Path is outside configuration directory: ${path}`);
    }
    current = parent;
  }
}

export async function planFile(path: string, content: string, configDir: string): Promise<Change[]> {
  await assertOwnedPath(path, configDir);
  return (await readText(path)) === content ? [] : [{ kind: 'file', path, content }];
}

export async function planEntry(path: string, configDir: string): Promise<Change[]> {
  await assertOwnedPath(path, configDir);
  const text = (await readText(path)) ?? '';
  return planFile(path, injectTop(text, renderProtocolBlock()), configDir);
}

export async function planProjectEntry(path: string, projectRoot: string): Promise<Change[]> {
  await assertOwnedPath(path, projectRoot);
  const text = (await readText(path)) ?? '';
  return planFile(path, injectTop(text, renderProtocolBlock()), projectRoot);
}

export async function entryHealth(path: string): Promise<HealthIssue[]> {
  const text = (await readText(path)) ?? '';
  if (!hasManagedBlock(text)) return [issue('MEMUX_E002', `Missing protocol in ${path}.`)];
  if (!isManagedBlockAtTop(text))
    return [issue('MEMUX_E003', `Protocol must appear once at the top of ${path}.`)];
  if (injectTop(text, renderProtocolBlock()) !== text)
    return [issue('MEMUX_E003', `Protocol is outdated in ${path}.`)];
  return [];
}

export async function planSkill(skillPath: string, configDir: string): Promise<Change[]> {
  await assertOwnedPath(skillPath, configDir);
  return planFile(skillPath, SKILL_MD, configDir);
}

export async function skillHealth(skillPath: string): Promise<HealthIssue[]> {
  if ((await readText(skillPath)) === SKILL_MD) return [];
  return [issue('MEMUX_E008', `Missing or outdated memux skill at ${skillPath}.`)];
}

export function issue(code: string, message: string, fixHint = 'Run memux doctor --fix.'): HealthIssue {
  return { level: code.startsWith('MEMUX_W') ? 'warn' : 'error', code, message, fixHint };
}

export async function isInstalled(command: string, configDir: string): Promise<boolean> {
  if (await pathExists(configDir)) return true;
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${command}${extension}`);
      if (await pathExists(candidate)) {
        const info = await lstat(candidate);
        if (info.isFile() || info.isSymbolicLink()) return true;
      }
    }
  }
  return false;
}

export interface MemoryLocation {
  path: string;
  scope: 'global' | 'project';
  projectHint?: string;
}

export async function scanMemories(
  sourceCli: AdapterId,
  locations: MemoryLocation[],
  accept: (relativePath: string) => boolean = () => true,
): Promise<NativeMemoryItem[]> {
  const items: NativeMemoryItem[] = [];
  const visited = new Set<string>();
  async function visit(path: string, location: MemoryLocation): Promise<void> {
    if (!(await pathExists(path))) return;
    const info = await lstat(path);
    // 跳过目录链接，避免将 memux 接管后的目录重新导入。
    if (info.isSymbolicLink()) return;
    const canonical = await realpath(path);
    if (visited.has(canonical)) return;
    visited.add(canonical);
    if (info.isDirectory()) {
      for (const name of (await readdir(path)).sort()) await visit(join(path, name), location);
    } else if (info.isFile() && /\.md$/i.test(path)) {
      const relativePath = relative(location.path, path).replaceAll('\\', '/');
      if (!accept(relativePath)) return;
      items.push({
        sourceCli,
        scope: location.scope,
        originalPath: path,
        projectHint: location.projectHint,
        content: await readFile(path, 'utf8'),
        mtime: info.mtime,
      });
    }
  }
  for (const location of locations) await visit(location.path, location);
  return items;
}

export const NATIVE_MEMORY_FILES = new Set([
  'MEMORY.md',
  'memory_summary.md',
  'raw_memories.md',
  'learned.md',
]);

export function isNativeMemoryFile(relativePath: string): boolean {
  const path = relativePath.replaceAll('\\', '/');
  if (path.split('/').includes('skills')) return false;
  if (path === 'phase2_workspace_diff.md') return false;
  if (path.startsWith('.git/') || path.startsWith('.codex-baseline/')) return false;
  return (
    NATIVE_MEMORY_FILES.has(path) ||
    path.startsWith('rollout_summaries/') ||
    path.startsWith('daily-journal/') ||
    /^extensions\/[^/]+\/instructions\.md$/.test(path) ||
    /^extensions\/[^/]+\/notes\/.+\.md$/.test(path) ||
    /^extensions\/[^/]+\/resources\/.+\.md$/.test(path)
  );
}

export async function childDirectories(path: string): Promise<string[]> {
  if (!(await pathExists(path))) return [];
  if ((await lstat(path)).isSymbolicLink()) return [];
  return (await readdir(path, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => join(path, entry.name))
    .sort();
}

export function jsonText(value: unknown, original = ''): string {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const indent = /\n([\t ]+)"/.exec(original)?.[1] ?? '  ';
  return `${JSON.stringify(value, null, indent).replace(/\n/g, eol)}${eol}`;
}
