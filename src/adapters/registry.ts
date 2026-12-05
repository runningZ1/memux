import type { MemuxPaths } from '../core/paths.js';
import type { CliAdapter } from '../types/adapter.js';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { OmpAdapter } from './omp.js';
import { PiAdapter } from './pi.js';

export function createAdapters(paths: MemuxPaths): CliAdapter[] {
  return [
    new ClaudeAdapter(paths),
    new CodexAdapter(paths),
    new AntigravityAdapter(paths),
    new PiAdapter(paths),
    new OmpAdapter(paths),
  ];
}
