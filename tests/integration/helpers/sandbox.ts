import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomic } from '../../../src/core/config-file.js';

const packageDirectory = fileURLToPath(new URL('../../../', import.meta.url));

export interface Sandbox {
  directory: string;
  home: string;
  memux: string;
  projects: string[];
  env: NodeJS.ProcessEnv;
  run(
    args: string[],
    input?: string,
    project?: number,
  ): { status: number | null; stdout: string; stderr: string };
  close(): Promise<void>;
}

export async function createSandbox(): Promise<Sandbox> {
  const work = join(packageDirectory, '.work', 'integration');
  await mkdir(work, { recursive: true });
  const directory = await mkdtemp(join(work, 'cli-'));
  const home = join(directory, 'home');
  const memux = join(home, '.memux');
  const projects = [join(directory, 'alpha'), join(directory, 'beta')];
  await mkdir(home, { recursive: true });
  for (const project of projects) {
    await mkdir(project, { recursive: true });
    execFileSync('git', ['init', '--quiet', project], { cwd: directory });
  }
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    MEMUX_HOME: memux,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    PI_CODING_AGENT_DIR: join(home, '.pi', 'agent'),
    MEMUX_ANTIGRAVITY_DIR: join(home, '.gemini'),
    MEMUX_OMP_DIR: join(home, '.omp'),
    GIT_CONFIG_GLOBAL: join(directory, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    MEMUX_NO_COLOR: '1',
    MEMUX_DEBUG: '0',
  };
  return {
    directory,
    home,
    memux,
    projects,
    env,
    run(args, input, project = 0) {
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', resolve(packageDirectory, 'src/cli.ts'), ...args],
        {
          cwd: projects[project],
          env,
          encoding: 'utf8',
          input: input ?? '',
          timeout: 20000,
        },
      );
      if (result.error) throw result.error;
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    },
    async close() {
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export async function installHostDirectories(sandbox: Sandbox): Promise<Map<string, string>> {
  const originals = new Map<string, string>([
    [join(sandbox.home, '.claude', 'CLAUDE.md'), '# Engineering rules\r\n\r\nKeep functions readable.\r\n'],
    [join(sandbox.home, '.claude', 'settings.json'), '{\n  "autoMemoryEnabled": true\n}\n'],
    [join(sandbox.home, '.codex', 'AGENTS.md'), '# Coding rules\n\nUse strict TypeScript.\n'],
    [join(sandbox.home, '.codex', 'config.toml'), '# Personal configuration\nmodel = "gpt-5"\n'],
    [join(sandbox.home, '.gemini', 'AGENTS.md'), '# Workspace guidance\n\nPreserve existing APIs.\n'],
    [join(sandbox.home, '.gemini', 'settings.json'), '{\n  "theme": "dark"\n}\n'],
    [join(sandbox.home, '.pi', 'agent', 'AGENTS.md'), '# Project practices\n\nRun the existing tests.\n'],
    [join(sandbox.home, '.omp', 'agent', 'AGENTS.md'), '# Development rules\n\nUse atomic file writes.\n'],
    [
      join(sandbox.home, '.omp', 'agent', 'config.yml'),
      '# Preserve this comment\nmemory:\n  backend: local\n',
    ],
  ]);
  for (const [path, content] of originals) await writeAtomic(path, content);
  return originals;
}
