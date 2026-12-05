import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { type CommandResult, MemuxError } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { resolveProject } from '../core/project-id.js';
import { type CommandOptions, memoryScope, workingDirectory } from './shared.js';

export interface OpenCommandOptions extends CommandOptions {
  scope?: string;
  editor?: boolean;
}

export async function open(paths: MemuxPaths, options: OpenCommandOptions): Promise<CommandResult> {
  const selectedScope = memoryScope(options.scope ?? 'project');
  const project = await resolveProject(workingDirectory(options));
  const directory =
    selectedScope === 'global' ? join(paths.home, 'global') : join(paths.home, 'projects', project.projectId);
  if (options.editor) {
    const editor = process.env.EDITOR;
    if (!editor) throw new MemuxError('EDITOR_MISSING', 'Set EDITOR before using --editor.', 2);
    await mkdir(directory, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const child = spawn(editor, [directory], { stdio: 'inherit', shell: false });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new MemuxError('EDITOR_FAILED', `Editor exited with code ${code}.`));
      });
    });
  }
  return { data: { scope: selectedScope, path: directory }, text: directory };
}
