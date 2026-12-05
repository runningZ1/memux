import { lstat, readlink } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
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
    return scanMemories(
      this.id,
      directories.map((directory) => ({
        path: join(directory, 'memory'),
        scope: 'project',
        projectHint: basename(directory),
      })),
    );
  }
}
