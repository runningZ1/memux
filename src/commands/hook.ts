import type { MemuxPaths } from '../core/paths.js';
import { readContext } from '../core/store.js';
import { adapterId, readStdin } from './shared.js';

export async function hook(
  paths: MemuxPaths,
  event: string,
  cli: string,
  host = 'antigravity',
): Promise<void> {
  try {
    const id = adapterId(cli);
    if (!['antigravity', 'gemini'].includes(host)) throw new Error(`Unknown host "${host}".`);
    if (event !== 'session-start') throw new Error(`Unsupported hook event "${event}".`);
    const input = process.stdin.isTTY ? '' : (await readStdin()).replace(/^\uFEFF/, '');
    const payload: unknown = input.trim() ? JSON.parse(input) : {};
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('Hook input must be a JSON object.');
    }
    const fields = payload as Record<string, unknown>;
    const cwd = fields.cwd ?? fields.workspace_dir ?? fields.project_dir ?? process.cwd();
    if (typeof cwd !== 'string') throw new Error('Hook working directory must be a string.');
    const { text } = await readContext(paths, cwd, {
      brief: true,
      absoluteTopicPaths: true,
      reportState: true,
    });
    let output: object = {};
    if (text) {
      output =
        id === 'antigravity' && host !== 'gemini'
          ? { inject_steps: [{ system_message: { system_message: text } }] }
          : { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } };
    }
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`memux hook: ${message}\n`);
    process.stdout.write('{}\n');
  }
}
