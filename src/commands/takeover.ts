import { takeover as applyTakeover } from '../core/lifecycle.js';
import type { CommandResult } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { type CommandOptions, adapterIds, workingDirectory } from './shared.js';

export interface TakeoverCommandOptions extends CommandOptions {
  dryRun?: boolean;
  hooks?: boolean;
  symlink?: boolean;
  project?: boolean;
}

export async function takeover(
  paths: MemuxPaths,
  ids: string[],
  options: TakeoverCommandOptions,
): Promise<CommandResult> {
  const data = await applyTakeover(paths, workingDirectory(options), adapterIds(ids), {
    dryRun: options.dryRun,
    hooks: options.hooks !== false,
    symlink: options.symlink,
    project: options.project,
  });
  return { data, text: JSON.stringify(data, null, 2), warnings: data.warnings };
}
