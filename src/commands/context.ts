import type { CommandResult } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { readContext } from '../core/store.js';
import { type CommandOptions, positiveInteger, scope, workingDirectory } from './shared.js';

export interface ContextCommandOptions extends CommandOptions {
  scope?: string;
  maxChars?: string;
  maxTokens?: string;
  maxLines?: string;
}

export async function context(paths: MemuxPaths, options: ContextCommandOptions): Promise<CommandResult> {
  const data = await readContext(paths, workingDirectory(options), {
    scope: scope(options.scope),
    brief: options.brief,
    reportState: true,
    maxChars: positiveInteger(options.maxChars),
    maxTokens: positiveInteger(options.maxTokens),
    maxLines: positiveInteger(options.maxLines),
  });
  return { data, text: data.text };
}
