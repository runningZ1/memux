import { join } from 'node:path';
import type { HealthIssue } from '../types/adapter.js';
import { pathExists, readJson, readToml } from './config-file.js';
import type { MemuxPaths } from './paths.js';

const PROJECT_MEMORY_DOCUMENTS = [
  'PROJECT_MEMORY.md',
  'MEMORY.md',
  'docs/PROJECT_MEMORY.md',
  'docs/MEMORY.md',
];
const MEMORY_SERVER = /memor(?:y|ies)|remember|mem0/i;

function mentionsMemory(name: string, configuration: unknown): boolean {
  return MEMORY_SERVER.test(name) || MEMORY_SERVER.test(JSON.stringify(configuration ?? ''));
}

async function serverIssues(path: string, host: string): Promise<HealthIssue[]> {
  if (!(await pathExists(path))) return [];
  const source = path.endsWith('.toml') ? await readToml(path) : await readJson(path);
  if (typeof source !== 'object' || source === null || Array.isArray(source)) return [];
  const record = source as Record<string, unknown>;
  const servers = record.mcpServers ?? record.mcp_servers;
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) return [];
  const issues: HealthIssue[] = [];
  for (const [name, configuration] of Object.entries(servers)) {
    if (!mentionsMemory(name, configuration)) continue;
    issues.push({
      level: 'warn',
      code: 'MEMUX_W009',
      message: `${host} memory server "${name}" stores facts outside memux.`,
      fixHint: 'Disable the memory server, or move its facts into memux save.',
    });
  }
  return issues;
}

export async function memoryConflicts(paths: MemuxPaths, cwd: string): Promise<HealthIssue[]> {
  const issues: HealthIssue[] = [];
  for (const relative of PROJECT_MEMORY_DOCUMENTS) {
    const path = join(cwd, relative);
    if (!(await pathExists(path))) continue;
    issues.push({
      level: 'warn',
      code: 'MEMUX_W008',
      message: `Project memory document ${path} stores facts outside memux.`,
      fixHint: 'Move the facts into memux save, then delete the document.',
    });
  }
  issues.push(...(await serverIssues(join(paths.claude, 'settings.json'), 'Claude Code')));
  issues.push(...(await serverIssues(join(paths.codex, 'config.toml'), 'Codex CLI')));
  issues.push(...(await serverIssues(join(paths.antigravity, 'settings.json'), 'Gemini CLI')));
  return issues;
}
