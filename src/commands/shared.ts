import { resolve } from 'node:path';
import type { Command } from 'commander';
import { MemuxError } from '../core/output.js';
import { ADAPTER_IDS, type AdapterId, type MemoryScope, type Scope } from '../types/config.js';

export interface CommandOptions {
  cwd?: string;
  json?: boolean;
  brief?: boolean;
}

export function workingDirectory(options: CommandOptions): string {
  return resolve(options.cwd ?? process.cwd());
}

export function scope(value: string | undefined, projectOnly = false): Scope {
  const result = value ?? 'all';
  const allowed = projectOnly ? ['global', 'project'] : ['global', 'project', 'all'];
  if (!allowed.includes(result)) {
    throw new MemuxError('INVALID_SCOPE', 'Scope must be global, project, or all.', 2);
  }
  return result as Scope;
}

export function memoryScope(value: string): MemoryScope {
  return scope(value, true) as MemoryScope;
}

export function adapterId(value: string): AdapterId {
  if (!ADAPTER_IDS.includes(value as AdapterId)) {
    throw new MemuxError('INVALID_ADAPTER', `Unknown CLI "${value}". Choose ${ADAPTER_IDS.join(', ')}.`, 2);
  }
  return value as AdapterId;
}

export function adapterIds(values: string[]): AdapterId[] {
  return [...new Set(values.map(adapterId))];
}

export function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new MemuxError('INVALID_NUMBER', `Expected a positive integer, received "${value}".`, 2);
  }
  return number;
}

export async function readStdin(): Promise<string> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

export function options(command: Command): CommandOptions {
  return command.optsWithGlobals<CommandOptions>();
}
