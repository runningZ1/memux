import { join } from 'node:path';
import { pathExists, readJson, readText } from '../core/config-file.js';
import type { MemuxPaths } from '../core/paths.js';
import type { AdapterOptions, Change, CliAdapter, HealthIssue, NativeMemoryItem } from '../types/adapter.js';
import {
  assertOwnedPath,
  entryHealth,
  isInstalled,
  issue,
  jsonText,
  object,
  planEntry,
  planFile,
} from './shared/files.js';
import { hasSessionStartHook, mergeSessionStartHook } from './shared/json-hook-helper.js';

export class AntigravityAdapter implements CliAdapter {
  readonly id = 'antigravity';
  readonly displayName = 'Google Antigravity';
  constructor(private readonly paths: MemuxPaths) {}

  private async entryFile(): Promise<string> {
    const agents = join(this.paths.antigravity, 'AGENTS.md');
    const gemini = join(this.paths.antigravity, 'GEMINI.md');
    return !(await pathExists(agents)) && (await pathExists(gemini)) ? gemini : agents;
  }

  async detect() {
    return {
      installed: await isInstalled('agy', this.paths.antigravity),
      configDir: this.paths.antigravity,
      entryFile: await this.entryFile(),
      nativeMemoryPaths: [],
    };
  }

  async plan(options: AdapterOptions): Promise<Change[]> {
    const path = join(this.paths.antigravity, 'config', 'hooks.json');
    await assertOwnedPath(path, this.paths.antigravity);
    const hooks = object((await readJson(path)) ?? {}, path);
    const merged = mergeSessionStartHook(hooks, this.id, options.installHooks);
    const changes = await planEntry(await this.entryFile(), this.paths.antigravity);
    if (JSON.stringify(hooks) !== JSON.stringify(merged)) {
      changes.push(...(await planFile(path, jsonText(merged, await readText(path)), this.paths.antigravity)));
    }
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await entryHealth(await this.entryFile());
    const path = join(this.paths.antigravity, 'config', 'hooks.json');
    const hooks = object((await readJson(path)) ?? {}, path);
    if (options.installHooks && !hasSessionStartHook(hooks, this.id)) {
      issues.push(issue('MEMUX_E005', 'Antigravity SessionStart hook is missing or disabled.'));
    }
    return issues;
  }

  async scanNativeMemories(): Promise<NativeMemoryItem[]> {
    return [];
  }
}
