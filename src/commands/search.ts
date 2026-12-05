import type { CommandResult } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { searchMemory } from '../core/search.js';
import { type CommandOptions, positiveInteger, scope, workingDirectory } from './shared.js';

export interface SearchCommandOptions extends CommandOptions {
  scope?: string;
  limit?: string;
}

export async function search(
  paths: MemuxPaths,
  query: string,
  options: SearchCommandOptions,
): Promise<CommandResult> {
  const data = await searchMemory(paths, workingDirectory(options), {
    query,
    scope: scope(options.scope),
    limit: positiveInteger(options.limit),
  });
  const text = data.map((hit) => `${hit.path}:${hit.line} ${hit.summary}\n${hit.snippet}`).join('\n\n');
  return { data, text };
}
