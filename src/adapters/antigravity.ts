import { basename, isAbsolute, join } from 'node:path';
import { pathExists, readJson, readText } from '../core/config-file.js';
import { MemuxError } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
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
import { geminiProjects } from './shared/gemini-projects.js';
import {
  hasAntigravityHook,
  hasGeminiHook,
  mergeAntigravityHook,
  mergeGeminiHook,
} from './shared/json-hook-helper.js';

export class AntigravityAdapter implements CliAdapter {
  readonly id = 'antigravity';
  readonly displayName = 'Google Antigravity';
  constructor(private readonly paths: MemuxPaths) {}

  private async entryFile(): Promise<string> {
    const agents = join(this.paths.antigravity, 'AGENTS.md');
    const gemini = join(this.paths.antigravity, 'GEMINI.md');
    return !(await pathExists(agents)) && (await pathExists(gemini)) ? gemini : agents;
  }

  private skillFile(): string {
    return join(this.paths.antigravity, 'skills', 'memux', 'SKILL.md');
  }

  private async settings(): Promise<Record<string, unknown>> {
    const path = join(this.paths.antigravity, 'settings.json');
    await assertOwnedPath(path, this.paths.antigravity);
    return object((await readJson(path)) ?? {}, path);
  }

  private async contextFileNames(): Promise<string[]> {
    const settings = await this.settings();
    const context = settings.context === undefined ? {} : object(settings.context, 'Gemini context');
    const value = context.fileName ?? settings.contextFileName;
    const names = typeof value === 'string' ? [value] : Array.isArray(value) ? value : ['GEMINI.md'];
    const result = names.map((name) => {
      if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') {
        throw new MemuxError('CONFIG_PARSE_ERROR', 'Gemini context file names must be plain file names.');
      }
      return name;
    });
    return result.length > 0 ? result : ['GEMINI.md'];
  }

  async detect() {
    const memoryPaths: string[] = [];
    for (const directory of await childDirectories(join(this.paths.antigravity, 'tmp'))) {
      const memory = join(directory, 'memory');
      if (await pathExists(memory)) memoryPaths.push(memory);
    }
    return {
      installed: await isInstalled('agy', this.paths.antigravity),
      configDir: this.paths.antigravity,
      entryFile: await this.entryFile(),
      nativeMemoryPaths: memoryPaths,
    };
  }

  async plan(options: AdapterOptions): Promise<Change[]> {
    const hooksPath = join(this.paths.antigravity, 'config', 'hooks.json');
    const settingsPath = join(this.paths.antigravity, 'settings.json');
    const hooks = object((await readJson(hooksPath)) ?? {}, hooksPath);
    const merged = mergeAntigravityHook(hooks, this.id, options.installHooks);
    const settings = await this.settings();
    const mergedSettings = mergeGeminiHook(settings, options.installHooks);
    const changes = await planEntry(await this.entryFile(), this.paths.antigravity);
    changes.push(...(await planSkill(this.skillFile(), this.paths.antigravity)));
    if (options.manageProjectFiles && options.projectRoot) {
      const projectroot = options.projectRoot;
      const agents = join(projectroot, 'AGENTS.md');
      const gemini = join(projectroot, 'GEMINI.md');
      const target = !(await pathExists(agents)) && (await pathExists(gemini)) ? gemini : agents;
      changes.push(...(await planProjectEntry(target, projectroot)));
    }
    if (JSON.stringify(hooks) !== JSON.stringify(merged)) {
      changes.push(
        ...(await planFile(hooksPath, jsonText(merged, await readText(hooksPath)), this.paths.antigravity)),
      );
    }
    if (JSON.stringify(settings) !== JSON.stringify(mergedSettings)) {
      changes.push(
        ...(await planFile(
          settingsPath,
          jsonText(mergedSettings, await readText(settingsPath)),
          this.paths.antigravity,
        )),
      );
    }
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await entryHealth(await this.entryFile());
    issues.push(...(await skillHealth(this.skillFile())));
    const hooksPath = join(this.paths.antigravity, 'config', 'hooks.json');
    const hooks = object((await readJson(hooksPath)) ?? {}, hooksPath);
    if (options.installHooks && !hasAntigravityHook(hooks, this.id)) {
      issues.push(issue('MEMUX_E005', 'Antigravity SessionStart hook is missing or disabled.'));
    }
    const settings = await this.settings();
    if (options.installHooks && !hasGeminiHook(settings)) {
      issues.push(issue('MEMUX_E005', 'Gemini CLI SessionStart hook is missing or disabled.'));
    }
    return issues;
  }

  async scanNativeMemories(): Promise<NativeMemoryItem[]> {
    const items: NativeMemoryItem[] = [];
    const projects = await geminiProjects(this.paths.antigravity);
    const contextNames = await this.contextFileNames();
    for (const directory of await childDirectories(join(this.paths.antigravity, 'tmp'))) {
      const mapped = projects.get(basename(directory));
      const projectHint = mapped && isAbsolute(mapped) && (await pathExists(mapped)) ? mapped : undefined;
      const memory = join(directory, 'memory');
      items.push(
        ...(await scanMemories(
          this.id,
          [{ path: memory, scope: 'project', projectHint }],
          (relativePath) => !relativePath.split('/').includes('skills'),
        )),
      );
      if (await pathExists(join(memory, 'MEMORY.md'))) continue;
      for (const name of contextNames) {
        const file = join(directory, name);
        if (!(await pathExists(file))) continue;
        items.push(...(await scanMemories(this.id, [{ path: file, scope: 'project', projectHint }])));
      }
    }
    return items;
  }
}
