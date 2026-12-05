import { join } from 'node:path';
import { readJson } from '../../core/config-file.js';
import { MemuxError } from '../../core/output.js';

const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;

// `~/.gemini/projects.json` 保存项目路径到 `tmp` 短目录名的映射。
export async function geminiProjects(geminiDir: string): Promise<Map<string, string>> {
  const path = join(geminiDir, 'projects.json');
  const raw = await readJson(path);
  const projects = new Map<string, string>();
  if (raw === undefined) return projects;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new MemuxError('CONFIG_PARSE_ERROR', `Expected an object in ${path}.`);
  }
  const entries = (raw as Record<string, unknown>).projects;
  if (entries === undefined) return projects;
  if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) {
    throw new MemuxError('CONFIG_PARSE_ERROR', `Expected a projects mapping in ${path}.`);
  }
  for (const [projectPath, id] of Object.entries(entries)) {
    if (typeof id !== 'string' || !PROJECT_ID.test(id)) {
      throw new MemuxError('CONFIG_PARSE_ERROR', `Invalid project identifier for ${projectPath}.`);
    }
    if (!projects.has(id)) projects.set(id, projectPath);
  }
  return projects;
}
