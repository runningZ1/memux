import { lstat, open, readdir, readlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathExists, readJson, readText } from '../core/config-file.js';
import type { MemuxPaths } from '../core/paths.js';
import { resolveProject } from '../core/project-id.js';
import type { AdapterOptions, Change, CliAdapter, HealthIssue, NativeMemoryItem } from '../types/adapter.js';
import {
  assertOwnedPath,
  childDirectories,
  entryHealth,
  isInstalled,
  issue,
  jsonText,
  object,
  planEntry,
  planFile,
  scanMemories,
} from './shared/files.js';
import { hasSessionStartHook, mergeSessionStartHook } from './shared/json-hook-helper.js';

// 会话记录的首屏包含真实 cwd，用它还原编码目录对应的项目路径。
async function transcriptProject(directory: string): Promise<string | undefined> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.jsonl')).sort();
  for (const name of names.slice(0, 3)) {
    const handle = await open(join(directory, name), 'r');
    try {
      const buffer = Buffer.alloc(131072);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      const complete = text.slice(0, text.lastIndexOf('\n') + 1);
      for (const line of complete.split('\n')) {
        if (!line.includes('"cwd"')) continue;
        const entry = JSON.parse(line) as { cwd?: unknown };
        if (typeof entry.cwd === 'string' && isAbsolute(entry.cwd)) return entry.cwd;
      }
    } finally {
      await handle.close();
    }
  }
  return undefined;
}

export class ClaudeAdapter implements CliAdapter {
  readonly id = 'claude';
  readonly displayName = 'Claude Code';
  constructor(private readonly paths: MemuxPaths) {}

  async detect() {
    return {
      installed: await isInstalled('claude', this.paths.claude),
      configDir: this.paths.claude,
      entryFile: join(this.paths.claude, 'CLAUDE.md'),
      nativeMemoryPaths: (await childDirectories(join(this.paths.claude, 'projects'))).map((directory) =>
        join(directory, 'memory'),
      ),
    };
  }

  private async settings(): Promise<Record<string, unknown>> {
    const path = join(this.paths.claude, 'settings.json');
    await assertOwnedPath(path, this.paths.claude);
    return object((await readJson(path)) ?? {}, path);
  }

  private nativeDirectory(cwd: string): string {
    const project = resolveProject(cwd);
    const encoded = project.projectDirectory.replace(/[^a-zA-Z0-9]/g, '-');
    return join(this.paths.claude, 'projects', encoded, 'memory');
  }

  async plan(options: AdapterOptions): Promise<Change[]> {
    const settings = await this.settings();
    const merged = mergeSessionStartHook(settings, this.id, options.installHooks);
    if (options.suppressNativeMemory) merged.autoMemoryEnabled = false;
    const changes = await planEntry(join(this.paths.claude, 'CLAUDE.md'), this.paths.claude);
    const path = join(this.paths.claude, 'settings.json');
    if (JSON.stringify(settings) !== JSON.stringify(merged)) {
      changes.push(...(await planFile(path, jsonText(merged, await readText(path)), this.paths.claude)));
    }
    if (options.symlinkNativeDir) {
      const native = this.nativeDirectory(options.cwd);
      const target = join(this.paths.home, 'projects', resolveProject(options.cwd).projectId);
      // 链接本身由生命周期负责备份和替换，父目录必须属于当前配置目录。
      await assertOwnedPath(join(native, '..'), this.paths.claude);
      if (
        !(await pathExists(native)) ||
        !(await lstat(native)).isSymbolicLink() ||
        resolve(await readlink(native)) !== resolve(target)
      ) {
        changes.push({ kind: 'link', path: native, target });
      }
    }
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await entryHealth(join(this.paths.claude, 'CLAUDE.md'));
    const settings = await this.settings();
    if (options.suppressNativeMemory && settings.autoMemoryEnabled !== false) {
      issues.push(issue('MEMUX_E004', 'Claude autoMemoryEnabled must be false.'));
    }
    if (
      options.installHooks &&
      (!hasSessionStartHook(settings, this.id) || settings.disableAllHooks === true)
    ) {
      issues.push(issue('MEMUX_E005', 'Claude SessionStart hook is missing or disabled.'));
    }
    if (options.symlinkNativeDir) {
      const native = this.nativeDirectory(options.cwd);
      const target = join(this.paths.home, 'projects', resolveProject(options.cwd).projectId);
      if (
        !(await pathExists(native)) ||
        !(await lstat(native)).isSymbolicLink() ||
        resolve(await readlink(native)) !== resolve(target) ||
        !(await pathExists(target))
      ) {
        issues.push(issue('MEMUX_E006', `Claude memory link needs repair: ${native}`));
      }
    }
    return issues;
  }

  async scanNativeMemories(): Promise<NativeMemoryItem[]> {
    const directories = await childDirectories(join(this.paths.claude, 'projects'));
    const hints = await Promise.all(directories.map(transcriptProject));
    return scanMemories(
      this.id,
      directories.map((directory, index) => ({
        path: join(directory, 'memory'),
        scope: 'project',
        projectHint: hints[index],
      })),
    );
  }
}
