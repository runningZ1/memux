import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { MemuxError } from './output.js';

export interface MemuxPaths {
  home: string;
  userHome: string;
  claude: string;
  claudeManaged: string;
  codex: string;
  antigravity: string;
  pi: string;
  omp: string;
}

function pathFrom(value: string | undefined, defaultPath: string, userHome: string): string {
  if (!value) return defaultPath;
  if (/^~[\\/]/.test(value)) return resolve(userHome, value.slice(2));
  if (!isAbsolute(value)) throw new MemuxError('INVALID_PATH', 'Configuration directories must be absolute.');
  return resolve(value);
}

export function getPaths(env: NodeJS.ProcessEnv = process.env): MemuxPaths {
  const userHome = resolve(
    (process.platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || homedir(),
  );
  return {
    home: pathFrom(env.MEMUX_HOME, join(userHome, '.memux'), userHome),
    userHome,
    claude: pathFrom(env.CLAUDE_CONFIG_DIR, join(userHome, '.claude'), userHome),
    claudeManaged: claudeManagedDirectory(process.platform, env),
    codex: pathFrom(env.CODEX_HOME, join(userHome, '.codex'), userHome),
    antigravity: pathFrom(env.MEMUX_ANTIGRAVITY_DIR, join(userHome, '.gemini'), userHome),
    pi: pathFrom(env.PI_CODING_AGENT_DIR, join(userHome, '.pi', 'agent'), userHome),
    omp: pathFrom(env.MEMUX_OMP_DIR, join(userHome, '.omp'), userHome),
  };
}

export function claudeManagedDirectory(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'win32') return join(env.ProgramFiles || 'C:\\Program Files', 'ClaudeCode');
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  return '/etc/claude-code';
}
