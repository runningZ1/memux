import { eject as applyEject } from '../core/lifecycle.js';
import { type CommandResult, MemuxError } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { type CommandOptions, adapterIds, workingDirectory } from './shared.js';

export interface EjectCommandOptions extends CommandOptions {
  all?: boolean;
  dryRun?: boolean;
  project?: boolean;
}

export async function eject(
  paths: MemuxPaths,
  ids: string[],
  options: EjectCommandOptions,
): Promise<CommandResult> {
  if (options.all && ids.length) {
    throw new MemuxError('INVALID_ARGUMENTS', 'Use CLI names or --all.', 2);
  }
  if (options.all && options.project) {
    throw new MemuxError('INVALID_ARGUMENTS', 'Use --project without --all.', 2);
  }
  const data = await applyEject(paths, workingDirectory(options), adapterIds(ids), {
    dryRun: options.dryRun,
    all: options.all,
    project: options.project,
  });
  return { data, text: JSON.stringify(data, null, 2), warnings: data.warnings };
}
