import { importMemories } from '../core/importer.js';
import type { CommandResult } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { type CommandOptions, adapterIds, memoryScope, workingDirectory } from './shared.js';

export interface ImportCommandOptions extends CommandOptions {
  dryRun?: boolean;
  scope?: string;
  redact?: boolean;
  archive?: boolean;
}

export async function importCommand(
  paths: MemuxPaths,
  ids: string[],
  options: ImportCommandOptions,
): Promise<CommandResult> {
  const data = await importMemories(paths, workingDirectory(options), adapterIds(ids), {
    dryRun: options.dryRun,
    scope: options.scope ? memoryScope(options.scope) : undefined,
    redact: options.redact,
    archive: options.archive,
  });
  return { data, text: JSON.stringify(data, null, 2), warnings: data.warnings };
}
