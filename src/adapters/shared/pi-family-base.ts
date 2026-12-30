import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathExists, readText } from '../../core/config-file.js';
import { MemuxError } from '../../core/output.js';
import { isManagedExtension, renderPiExtension } from '../../templates/pi-extension.js';
import type {
  AdapterOptions,
  Change,
  CliAdapter,
  HealthIssue,
  NativeMemoryItem,
} from '../../types/adapter.js';
import {
  assertOwnedPath,
  childDirectories,
  entryHealth,
  isInstalled,
  isNativeMemoryFile,
  issue,
  planEntry,
  planFile,
  planProjectEntry,
  planSkill,
  scanMemories,
  skillHealth,
} from './files.js';
import { sessionProject } from './pi-family-sessions.js';

// OMP 以 `--<drive>--<segments>--` 形式编码项目目录，仅接受能还原到真实路径的名称。
function decodeMemoriesProject(name: string): string | undefined {
  const trimmed = name.replace(/^-+|-+$/g, '');
  const match = /^([a-zA-Z])--(.+)$/.exec(trimmed);
  if (!match?.[1] || !match[2]) return undefined;
  return `${match[1].toUpperCase()}:\\${match[2].replaceAll('-', '\\')}`;
}

export abstract class PiFamilyBase implements CliAdapter {
  abstract readonly id: 'pi' | 'omp';
  abstract readonly displayName: string;
  protected abstract readonly configDir: string;
  protected abstract readonly agentDir: string;
  protected abstract readonly conflictFile: string;

  private skillFile(): string {
    return join(this.agentDir, 'skills', 'memux', 'SKILL.md');
  }

  async detect() {
    return {
      installed: await isInstalled(this.id, this.configDir),
      configDir: this.configDir,
      entryFile: join(this.agentDir, 'AGENTS.md'),
      nativeMemoryPaths: [join(this.agentDir, 'memory'), join(this.agentDir, 'memories')],
    };
  }

  async plan(options: AdapterOptions): Promise<Change[]> {
    const extension = join(this.agentDir, 'extensions', 'memux.ts');
    await assertOwnedPath(extension, this.configDir);
    const original = await readText(extension);
    if (original !== undefined && !isManagedExtension(original)) {
      throw new MemuxError('EXTENSION_CONFLICT', `User-owned extension at ${extension}.`);
    }
    const changes = await planEntry(join(this.agentDir, 'AGENTS.md'), this.configDir);
    changes.push(...(await planSkill(this.skillFile(), this.configDir)));
    if (options.manageProjectFiles && options.projectRoot) {
      changes.push(...(await planProjectEntry(join(options.projectRoot, 'AGENTS.md'), options.projectRoot)));
    }
    if (options.installHooks)
      changes.push(...(await planFile(extension, renderPiExtension(this.id), this.configDir)));
    else if (original !== undefined) changes.push({ kind: 'remove', path: extension });
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await entryHealth(join(this.agentDir, 'AGENTS.md'));
    issues.push(...(await skillHealth(this.skillFile())));
    const extension = join(this.agentDir, 'extensions', 'memux.ts');
    if (options.installHooks && (await readText(extension)) !== renderPiExtension(this.id)) {
      issues.push(issue('MEMUX_E005', `Missing or modified ${this.id} memux extension.`));
    }
    const conflict = join(this.agentDir, this.conflictFile);
    if (await pathExists(conflict)) {
      issues.push(
        issue('MEMUX_W002', `Additional system instructions at ${conflict}.`, `Review ${conflict}.`),
      );
    }
    for (const directory of ['extensions', 'hooks']) {
      const path = join(this.agentDir, directory);
      if (!(await pathExists(path))) continue;
      const names = await readdir(path);
      if (names.some((name) => name !== 'memux.ts' && /memory|memories|autolearn/i.test(name))) {
        issues.push(
          issue('MEMUX_W003', `Third-party memory extension in ${path}.`, 'Review memory extensions.'),
        );
      }
    }
    return issues;
  }

  async scanNativeMemories(): Promise<NativeMemoryItem[]> {
    const items = await scanMemories(this.id, [{ path: join(this.agentDir, 'memory'), scope: 'global' }]);
    const memories = join(this.agentDir, 'memories');
    items.push(
      ...(await scanMemories(
        this.id,
        [{ path: memories, scope: 'global' }],
        (relativePath) => !relativePath.includes('/') && isNativeMemoryFile(relativePath),
      )),
    );
    for (const directory of await childDirectories(memories)) {
      const decoded = decodeMemoriesProject(basename(directory));
      const projectHint =
        (decoded && (await pathExists(decoded)) ? decoded : undefined) ??
        (await sessionProject(join(this.agentDir, 'sessions'), basename(directory)));
      items.push(
        ...(await scanMemories(
          this.id,
          [{ path: directory, scope: 'project', projectHint }],
          isNativeMemoryFile,
        )),
      );
    }
    return items;
  }
}
