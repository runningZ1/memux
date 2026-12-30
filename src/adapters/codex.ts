import { isAbsolute, join, relative } from 'node:path';
import TOML from '@iarna/toml';
import { pathExists, readJson, readText, readToml } from '../core/config-file.js';
import { MemuxError } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { filesystemPath } from '../core/project-id.js';
import type { AdapterOptions, Change, CliAdapter, HealthIssue, NativeMemoryItem } from '../types/adapter.js';
import {
  assertOwnedPath,
  entryHealth,
  isInstalled,
  isNativeMemoryFile,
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

export class CodexAdapter implements CliAdapter {
  readonly id = 'codex';
  readonly displayName = 'Codex CLI';
  constructor(private readonly paths: MemuxPaths) {}

  private skillFile(): string {
    return join(this.paths.codex, 'skills', 'memux', 'SKILL.md');
  }

  async detect() {
    return {
      installed: await isInstalled('codex', this.paths.codex),
      configDir: this.paths.codex,
      entryFile: join(this.paths.codex, 'AGENTS.md'),
      nativeMemoryPaths: [join(this.paths.codex, 'memories'), join(this.paths.codex, 'memories_v2')],
    };
  }

  private async configuration() {
    const tomlPath = join(this.paths.codex, 'config.toml');
    const hookPath = join(this.paths.codex, 'hooks.json');
    await assertOwnedPath(tomlPath, this.paths.codex);
    await assertOwnedPath(hookPath, this.paths.codex);
    const config = (await readToml(tomlPath)) ?? {};
    const external = object((await readJson(hookPath)) ?? {}, hookPath);
    // Codex 把 /hooks 的信任记录写在 hooks.state 下，它不是钩子定义。
    const inline =
      config.hooks !== undefined &&
      typeof config.hooks === 'object' &&
      config.hooks !== null &&
      !Array.isArray(config.hooks) &&
      Object.keys(config.hooks).some((key) => key !== 'state');
    if (inline && external.hooks !== undefined) {
      throw new MemuxError(
        'HOOK_SOURCE_CONFLICT',
        'Codex has both inline hooks and hooks.json. Select one source.',
      );
    }
    return { config, external, tomlPath, hookPath, inline };
  }

  async plan(options: AdapterOptions): Promise<Change[]> {
    const { config, external, tomlPath, hookPath, inline } = await this.configuration();
    const before = JSON.stringify(config);
    const features = config.features === undefined ? {} : object(config.features, 'Codex features');
    if (options.installHooks && features.hooks === false) {
      throw new MemuxError('HOOKS_DISABLED', 'Enable Codex hooks or use --no-hooks.');
    }
    if (options.suppressNativeMemory) {
      const memories = config.memories === undefined ? {} : object(config.memories, 'Codex memories');
      config.memories = {
        ...memories,
        generate_memories: false,
        use_memories: false,
        disable_on_external_context: true,
      } as TOML.JsonMap;
      if (features.memories === true) {
        features.memories = false;
        config.features = features as TOML.JsonMap;
      }
    }
    const changes: Change[] = await planEntry(join(this.paths.codex, 'AGENTS.md'), this.paths.codex);
    changes.push(...(await planSkill(this.skillFile(), this.paths.codex)));
    if (options.manageProjectFiles && options.projectRoot) {
      changes.push(...(await planProjectEntry(join(options.projectRoot, 'AGENTS.md'), options.projectRoot)));
    }
    if (inline) {
      config.hooks = mergeSessionStartHook({ hooks: config.hooks }, this.id, options.installHooks, {
        additionalContextLimit: 0,
      }).hooks as TOML.JsonMap;
    } else {
      const hooks = mergeSessionStartHook(external, this.id, options.installHooks, {
        additionalContextLimit: 0,
      });
      if (JSON.stringify(hooks) !== JSON.stringify(external)) {
        changes.push(
          ...(await planFile(hookPath, jsonText(hooks, await readText(hookPath)), this.paths.codex)),
        );
      }
    }
    if (before !== JSON.stringify(config)) {
      const original = (await readText(tomlPath)) ?? '';
      changes.push(
        ...(await planFile(
          tomlPath,
          TOML.stringify(config).replace(/\r?\n/g, original.includes('\r\n') ? '\r\n' : '\n'),
          this.paths.codex,
        )),
      );
    }
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await entryHealth(join(this.paths.codex, 'AGENTS.md'));
    issues.push(...(await skillHealth(this.skillFile())));
    const { config, external, inline } = await this.configuration();
    if (await pathExists(join(this.paths.codex, 'AGENTS.override.md'))) {
      issues.push(
        issue(
          'MEMUX_W002',
          'Codex AGENTS.override.md can override the memux entry.',
          'Review AGENTS.override.md.',
        ),
      );
    }
    const memories = config.memories === undefined ? {} : object(config.memories, 'Codex memories');
    const features = config.features === undefined ? {} : object(config.features, 'Codex features');
    if (
      options.suppressNativeMemory &&
      (memories.generate_memories !== false || memories.use_memories !== false || features.memories === true)
    ) {
      issues.push(issue('MEMUX_E004', 'Codex native memory generation or use is enabled.'));
    }
    if (memories.dual_write === true) {
      issues.push(
        issue(
          'MEMUX_W005',
          'Codex memories.dual_write writes both v1 and v2 memory directories.',
          'Set memories.dual_write to false.',
        ),
      );
    }
    const source = inline ? { hooks: config.hooks } : external;
    if (options.installHooks && (!hasSessionStartHook(source, this.id) || features.hooks === false)) {
      issues.push(issue('MEMUX_E005', 'Codex SessionStart hook is missing or disabled.'));
    }
    if (options.installHooks)
      issues.push({
        level: 'info',
        code: 'CODEX_HOOK_TRUST',
        message: 'Codex requires review of the installed hook.',
        fixHint: 'Open /hooks in Codex and trust the memux hook.',
      });
    return issues;
  }

  async scanNativeMemories(): Promise<NativeMemoryItem[]> {
    const roots = ['memories', 'memories_v2'].map((name) => join(this.paths.codex, name));
    const items = await scanMemories(
      this.id,
      roots.map((path) => ({ path, scope: 'global' })),
      isNativeMemoryFile,
    );
    return items.map((item) => {
      const isRollout = roots.some((root) =>
        /^rollout_summaries[\\/]/.test(relative(root, item.originalPath)),
      );
      const [header = ''] = isRollout ? item.content.split(/\r?\n\r?\n/, 1) : [];
      const hints = [...header.matchAll(/^cwd:[ \t]*(.+)$/gm)];
      const recordedCwd = hints.length === 1 ? hints[0]?.[1]?.trim() : undefined;
      const cwd = recordedCwd ? filesystemPath(recordedCwd) : undefined;
      const projectHint = cwd && isAbsolute(cwd) ? cwd : undefined;
      return { ...item, scope: projectHint ? 'project' : 'unassigned', projectHint };
    });
  }
}
