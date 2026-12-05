import { createAdapters } from '../adapters/registry.js';
import type { CommandResult } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { loadConfig, memoryStats } from '../core/store.js';
import { type CommandOptions, workingDirectory } from './shared.js';

export async function status(paths: MemuxPaths, options: CommandOptions): Promise<CommandResult> {
  const config = await loadConfig(paths);
  const stats = await memoryStats(paths, workingDirectory(options));
  const adapters = await Promise.all(
    createAdapters(paths).map(async (adapter) => ({
      id: adapter.id,
      ...(await adapter.detect()),
      ...config.adapters[adapter.id],
    })),
  );
  const data = { home: paths.home, ...stats, adapters };
  const text = options.brief
    ? `${stats.projectId}\n${adapters.map((adapter) => `${adapter.id}: ${adapter.enabled ? 'enabled' : 'disabled'}`).join('\n')}`
    : JSON.stringify(data, null, 2);
  return { data, text };
}
