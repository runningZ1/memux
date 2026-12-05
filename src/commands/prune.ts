import type { CommandResult } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { pruneCandidates } from '../core/store.js';
import { type CommandOptions, positiveInteger, scope, workingDirectory } from './shared.js';

export interface PruneCommandOptions extends CommandOptions {
  days?: string;
  scope?: string;
  dryRun?: boolean;
}

export async function prune(paths: MemuxPaths, options: PruneCommandOptions): Promise<CommandResult> {
  const candidates = await pruneCandidates(paths, workingDirectory(options), {
    days: positiveInteger(options.days) ?? 90,
    scope: scope(options.scope),
  });
  return {
    data: { dryRun: true, candidates },
    text: candidates.map((item) => `${item.reason}\t${item.updatedAt}\t${item.path}`).join('\n'),
  };
}
