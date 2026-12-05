import { type CommandResult, MemuxError } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { saveMemory } from '../core/store.js';
import { type CommandOptions, adapterId, memoryScope, readStdin, workingDirectory } from './shared.js';

export interface SaveCommandOptions extends CommandOptions {
  scope: string;
  topic: string;
  summary: string;
  content?: string;
  stdin?: boolean;
  tags?: string;
  source?: string;
  redact?: boolean;
}

export async function save(paths: MemuxPaths, options: SaveCommandOptions): Promise<CommandResult> {
  if ((options.content !== undefined) === Boolean(options.stdin)) {
    throw new MemuxError('INVALID_CONTENT', 'Provide exactly one of --content or --stdin.', 2);
  }
  const data = await saveMemory(paths, workingDirectory(options), {
    scope: memoryScope(options.scope),
    topic: options.topic,
    summary: options.summary,
    content: options.stdin ? await readStdin() : (options.content ?? ''),
    tags: options.tags
      ?.split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    source: options.source && options.source !== 'manual' ? adapterId(options.source) : 'manual',
    redact: options.redact,
  });
  return { data, text: `Saved ${data.topicPath}`, warnings: data.warnings };
}
