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
  planProjectEntry,
  planSkill,
  scanMemories,
  skillHealth,
} from './shared/files.js';
import { hasSessionStartHook, mergeSessionStartHook } from './shared/json-hook-helper.js';

const PROJECT_DIRECTORY_LIMIT = 200;
const PROJECT_DIRECTORY_NAME = /^[A-Za-z0-9_-]{1,64}$/;

function javaStringHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return hash;
}

function environmentDirectory(value: string, userHome: string): string | undefined {
  if (/^~[\\/]/.test(value)) return resolve(userHome, value.slice(2));
  return isAbsolute(value) ? resolve(value) : undefined;
}

export function encodeProjectDirectory(projectDirectory: string): string {
  const encoded = projectDirectory.replace(/[^a-zA-Z0-9]/g, '-');
  if (encoded.length <= PROJECT_DIRECTORY_LIMIT) return encoded;
  return `${encoded.slice(0, PROJECT_DIRECTORY_LIMIT)}-${Math.abs(javaStringHash(projectDirectory)).toString(36)}`;
}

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

  private skillFile(): string {
    return join(this.paths.claude, 'skills', 'memux', 'SKILL.md');
  }

  async detect() {
    const override = this.directoryOverride(this.paths.userHome);
    return {
      installed: await isInstalled('claude', this.paths.claude),
      configDir: this.paths.claude,
      entryFile: join(this.paths.claude, 'CLAUDE.md'),
      nativeMemoryPaths: override
        ? [override.path]
        : (await childDirectories(join(this.paths.claude, 'projects'))).map((directory) =>
            join(directory, 'memory'),
          ),
    };
  }

  private async settings(): Promise<Record<string, unknown>> {
    const path = join(this.paths.claude, 'settings.json');
    await assertOwnedPath(path, this.paths.claude);
    return object((await readJson(path)) ?? {}, path);
  }

  private directoryOverride(userHome: string): { path: string; variable: string } | undefined {
    const cowork = process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE;
    if (cowork) {
      const path = environmentDirectory(cowork, userHome);
      if (path) return { path, variable: 'CLAUDE_COWORK_MEMORY_PATH_OVERRIDE' };
    }
    const remote = process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR;
    if (remote) {
      const path = environmentDirectory(remote, userHome);
      if (path) return { path, variable: 'CLAUDE_CODE_REMOTE_MEMORY_DIR' };
    }
    const name = process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
    if (name && process.env.CLAUDE_CONFIG_DIR && PROJECT_DIRECTORY_NAME.test(name)) {
      return {
        path: join(this.paths.claude, 'projects', name, 'memory'),
        variable: 'CLAUDE_CODE_PROJECT_DIR_NAME',
      };
    }
    return undefined;
  }

  private nativeDirectory(cwd: string): string {
    const override = this.directoryOverride(this.paths.userHome);
    if (override) return override.path;
    const project = resolveProject(cwd);
    return join(this.paths.claude, 'projects', encodeProjectDirectory(project.projectDirectory), 'memory');
  }

  async plan(options: AdapterOptions): Promise<Change[]> {
    const settings = await this.settings();
    const merged = mergeSessionStartHook(settings, this.id, options.installHooks);
    if (options.suppressNativeMemory) {
      merged.autoMemoryEnabled = false;
      const env = merged.env === undefined ? {} : object(merged.env, 'Claude env');
      if (env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === '0') {
        env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
        merged.env = env;
      }
    }
    const changes = await planEntry(join(this.paths.claude, 'CLAUDE.md'), this.paths.claude);
    changes.push(...(await planSkill(this.skillFile(), this.paths.claude)));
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
    if (options.manageProjectFiles && options.projectRoot) {
      const projectroot = options.projectRoot;
      const claude = join(projectroot, 'CLAUDE.md');
      const agents = join(projectroot, 'AGENTS.md');
      const target = !(await pathExists(claude)) && (await pathExists(agents)) ? agents : claude;
      changes.push(...(await planProjectEntry(target, projectroot)));
    }
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await entryHealth(join(this.paths.claude, 'CLAUDE.md'));
    issues.push(...(await skillHealth(this.skillFile())));
    const settings = await this.settings();
    if (options.suppressNativeMemory && settings.autoMemoryEnabled !== false) {
      issues.push(issue('MEMUX_E004', 'Claude autoMemoryEnabled must be false.'));
    }
    const env = settings.env === undefined ? {} : object(settings.env, 'Claude env');
    if (options.suppressNativeMemory && env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === '0') {
      issues.push(
        issue(
          'MEMUX_E007',
          'CLAUDE_CODE_DISABLE_AUTO_MEMORY=0 forces native memory on.',
          'Set CLAUDE_CODE_DISABLE_AUTO_MEMORY to 1 in settings.json.',
        ),
      );
    }
    if (options.suppressNativeMemory && process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === '0') {
      issues.push(
        issue(
          'MEMUX_E007',
          'The process environment sets CLAUDE_CODE_DISABLE_AUTO_MEMORY=0.',
          'Unset CLAUDE_CODE_DISABLE_AUTO_MEMORY in the process environment.',
        ),
      );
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
    const override = this.directoryOverride(this.paths.userHome);
    if (override) {
      issues.push(
        issue(
          'MEMUX_W007',
          `${override.variable} changes the Claude memory directory, so memux directory links point elsewhere.`,
          `Unset ${override.variable} or review the redirected memory directory.`,
        ),
      );
    }
    if (settings.autoMemoryDirectory !== undefined) {
      issues.push(
        issue(
          'MEMUX_W007',
          'Claude autoMemoryDirectory takes precedence over the memux directory link.',
          'Remove autoMemoryDirectory or review the redirected directory.',
        ),
      );
    }
    issues.push(...(await this.managedPolicyIssues(settings)));
    return issues;
  }

  private async managedPolicyIssues(settings: Record<string, unknown>): Promise<HealthIssue[]> {
    const issues: HealthIssue[] = [];
    if (await pathExists(join(this.paths.claudeManaged, 'CLAUDE.md'))) {
      issues.push({
        level: 'info',
        code: 'MEMUX_I001',
        message: 'Claude managed CLAUDE.md loads before the memux protocol block.',
        fixHint: 'Review the enterprise instruction file.',
      });
    }
    const managed: string[] = [];
    if (await pathExists(join(this.paths.claudeManaged, 'managed-settings.json'))) {
      managed.push(join(this.paths.claudeManaged, 'managed-settings.json'));
    }
    const fragmentDirectory = join(this.paths.claudeManaged, 'managed-settings.d');
    if (await pathExists(fragmentDirectory)) {
      for (const name of await readdir(fragmentDirectory)) {
        if (name.endsWith('.json')) managed.push(join(fragmentDirectory, name));
      }
    }
    for (const path of managed) {
      const policy = object((await readJson(path)) ?? {}, path);
      const policyEnv = policy.env === undefined ? {} : object(policy.env, `${path} env`);
      if (
        policy.autoMemoryEnabled !== undefined ||
        policy.autoMemoryDirectory !== undefined ||
        policyEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== undefined
      ) {
        issues.push(
          issue(
            'MEMUX_W006',
            `Managed Claude settings at ${path} override memory settings, so memux changes may not take effect.`,
            'Ask the organization administrator to review the managed policy.',
          ),
        );
      }
    }
    return issues;
  }

  async scanNativeMemories(): Promise<NativeMemoryItem[]> {
    const override = this.directoryOverride(this.paths.userHome);
    if (override) {
      return scanMemories(this.id, [{ path: override.path, scope: 'project' }]);
    }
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
