#!/usr/bin/env node
import { Command, CommanderError } from 'commander';
import { context } from './commands/context.js';
import { doctor } from './commands/doctor.js';
import { eject } from './commands/eject.js';
import { hook } from './commands/hook.js';
import { importCommand } from './commands/import.js';
import { init } from './commands/init.js';
import { open } from './commands/open.js';
import { prune } from './commands/prune.js';
import { save } from './commands/save.js';
import { search } from './commands/search.js';
import { status } from './commands/status.js';
import { takeover } from './commands/takeover.js';
import { type CommandResult, MemuxError, emit } from './core/output.js';
import { getPaths } from './core/paths.js';

export function createProgram(): Command {
  const program = new Command();
  program.name('memux').description('Local Markdown memory for coding agent CLIs').version('0.1.0');
  program.option('--json', 'output a single JSON envelope');
  program.option('--brief', 'use concise text output');
  program.option('--cwd <path>', 'resolve project from this working directory');
  program.exitOverride();
  program.configureOutput({ writeErr: () => {} });

  async function execute(command: Command, handler: () => Promise<CommandResult>): Promise<void> {
    const result = await handler();
    process.exitCode = emit(command.name(), result, Boolean(command.optsWithGlobals().json));
  }

  program
    .command('init')
    .description('initialize the memory store and skill')
    .action(async (_options, command: Command) => execute(command, () => init(getPaths())));

  program
    .command('takeover [cli...]')
    .description('take over installed coding agent CLIs')
    .option('--dry-run', 'preview changes without writing files')
    .option('--no-hooks', 'disable hook installation')
    .option('--symlink', 'redirect Claude native project memory')
    .option('--project', 'also manage project instruction files')
    .action(async (ids: string[], _options, command: Command) =>
      execute(command, () => takeover(getPaths(), ids, command.optsWithGlobals())),
    );

  program
    .command('eject [cli...]')
    .description('restore original host files from snapshots')
    .option('--all', 'eject all enabled adapters')
    .option('--project', 'restore project instruction files only')
    .option('--dry-run', 'preview changes without writing files')
    .action(async (ids: string[], _options, command: Command) =>
      execute(command, () => eject(getPaths(), ids, command.optsWithGlobals())),
    );

  program
    .command('import [cli...]')
    .description('import native memories into the shared store')
    .option('--dry-run', 'preview imports without writing files')
    .option('--scope <scope>', 'select global or current project destination')
    .option('--redact', 'replace sensitive information before writing')
    .option('--archive', 'import native memory with unresolved projects into a global archive topic')
    .action(async (ids: string[], _options, command: Command) =>
      execute(command, () => importCommand(getPaths(), ids, command.optsWithGlobals())),
    );

  program
    .command('doctor')
    .description('check memory and adapter health')
    .option('--fix', 'repair supported adapter issues')
    .action(async (_options, command: Command) =>
      execute(command, () => doctor(getPaths(), command.optsWithGlobals())),
    );

  program
    .command('status')
    .description('show current project, adapters, and memory statistics')
    .action(async (_options, command: Command) =>
      execute(command, () => status(getPaths(), command.optsWithGlobals())),
    );

  program
    .command('context')
    .description('read global and current project memory indexes')
    .option('--scope <scope>', 'global, project, or all', 'all')
    .option('--max-chars <number>', 'limit context characters')
    .option('--max-tokens <number>', 'limit approximate context tokens')
    .option('--max-lines <number>', 'limit context lines')
    .action(async (_options, command: Command) =>
      execute(command, () => context(getPaths(), command.optsWithGlobals())),
    );

  program
    .command('search <query>')
    .description('search English and Chinese memories')
    .option('--scope <scope>', 'global, project, or all', 'all')
    .option('--limit <number>', 'maximum number of results', '10')
    .action(async (query: string, _options, command: Command) =>
      execute(command, () => search(getPaths(), query, command.optsWithGlobals())),
    );

  program
    .command('save')
    .description('append a topic and update its memory index')
    .requiredOption('--scope <scope>', 'global or project')
    .requiredOption('--topic <name>', 'topic name, normalized to kebab-case')
    .requiredOption('--summary <text>', 'single-line summary, up to 200 characters')
    .option('--content <text>', 'detail text')
    .option('--stdin', 'read detail text from standard input')
    .option('--tags <tags>', 'comma-separated tags')
    .option('--source <cli>', 'source CLI or manual', 'manual')
    .option('--redact', 'replace sensitive information before writing')
    .action(async (_options, command: Command) =>
      execute(command, () => save(getPaths(), command.optsWithGlobals())),
    );

  program
    .command('hook <event>')
    .description('handle a coding agent hook')
    .requiredOption('--cli <id>', 'calling coding agent CLI')
    .option('--host <host>', 'antigravity or gemini hook format', 'antigravity')
    .action(async (event: string, options: { cli: string; host: string }) => {
      await hook(getPaths(), event, options.cli, options.host);
      process.exitCode = 0;
    });

  program
    .command('open')
    .description('print or open a memory directory')
    .option('--scope <scope>', 'global or project', 'project')
    .option('--editor', 'open with EDITOR')
    .action(async (_options, command: Command) =>
      execute(command, () => open(getPaths(), command.optsWithGlobals())),
    );

  program
    .command('prune')
    .description('list stale or duplicate topics for review')
    .option('--scope <scope>', 'global, project, or all', 'all')
    .option('--days <number>', 'stale age in days', '90')
    .option('--dry-run', 'list candidates without deleting files')
    .action(async (_options, command: Command) =>
      execute(command, () => prune(getPaths(), command.optsWithGlobals())),
    );
  return program;
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const program = createProgram();
  let command = 'memux';
  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (error) {
    command = program.args[0] ?? command;
    if (error instanceof CommanderError && error.exitCode === 0) return;
    if (command === 'hook') {
      process.stderr.write(`memux hook: ${error instanceof Error ? error.message : String(error)}\n`);
      process.stdout.write('{}\n');
      process.exitCode = 0;
      return;
    }
    const failure =
      error instanceof MemuxError
        ? error
        : new MemuxError(
            error instanceof CommanderError ? 'INVALID_ARGUMENTS' : 'RUNTIME_ERROR',
            error instanceof Error ? error.message : String(error),
            error instanceof CommanderError ? 2 : 1,
          );
    if (process.env.MEMUX_DEBUG === '1' && error instanceof Error) process.stderr.write(`${error.stack}\n`);
    process.exitCode = emit(command, { error: failure }, argv.includes('--json'));
  }
}

await runCli();
