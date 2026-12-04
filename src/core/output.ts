export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;
export const EXIT_SECRET_BLOCKED = 3;
export const EXIT_HEALTH_FAILED = 4;

export class MemuxError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly exitCode = EXIT_ERROR,
  ) {
    super(message);
    this.name = 'MemuxError';
  }
}

export interface JsonEnvelope<T = unknown> {
  ok: boolean;
  command: string;
  data?: T;
  warnings: string[];
  error?: { code: string; message: string };
}

export interface CommandResult {
  data?: unknown;
  text?: string;
  warnings?: string[];
  error?: MemuxError;
}

export function emit(command: string, result: CommandResult, json: boolean): number {
  const warnings = result.warnings ?? [];
  if (json) {
    const e: JsonEnvelope = { ok: !result.error, command, data: result.data, warnings };
    if (result.error) e.error = { code: result.error.code, message: result.error.message };
    process.stdout.write(`${JSON.stringify(e)}\n`);
  } else {
    if (result.text) process.stdout.write(`${result.text}\n`);
    for (const warning of warnings) process.stderr.write(`Warning: ${warning}\n`);
    if (result.error) process.stderr.write(`${result.error.message}\n`);
  }
  return result.error?.exitCode ?? EXIT_OK;
}
