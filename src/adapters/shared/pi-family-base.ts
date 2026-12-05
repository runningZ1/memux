import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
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
  entryHealth,
  isInstalled,
  issue,
  planEntry,
  planFile,
  scanMemories,
} from './files.js';

export abstract class PiFamilyBase implements CliAdapter {
  abstract readonly id: 'pi' | 'omp';
  abstract readonly displayName: string;
  protected abstract readonly configDir: string;
  protected abstract readonly agentDir: string;
  protected abstract readonly conflictFile: string;

  async detect() {
    return {
      installed: await isInstalled(this.id, this.configDir),
      configDir: this.configDir,
      entryFile: join(this.agentDir, 'AGENTS.md'),
      nativeMemoryPaths: [join(this.agentDir, 'memory')],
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
    if (options.installHooks)
      changes.push(...(await planFile(extension, renderPiExtension(this.id), this.configDir)));
    else if (original !== undefined) changes.push({ kind: 'remove', path: extension });
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await entryHealth(join(this.agentDir, 'AGENTS.md'));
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
    return scanMemories(this.id, [{ path: join(this.agentDir, 'memory'), scope: 'global' }]);
  }
}
