import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import matter from 'gray-matter';
import { parse, stringify } from 'yaml';
import { SKILL_MD } from '../templates/skill-md.js';
import {
  ADAPTER_IDS,
  type MemoryScope,
  type MemuxConfig,
  type MemuxRegistry,
  type ProjectMeta,
  type RegistryEntry,
  type Scope,
} from '../types/config.js';
import type {
  ContextOptions,
  ContextResult,
  IndexIssue,
  MemoryStats,
  PruneCandidate,
  PruneOptions,
  SaveMemoryInput,
  SaveMemoryResult,
  ScopeStats,
} from '../types/memory.js';
import { readJson, readText, withLock, writeAtomic, writeJson } from './config-file.js';
import { MemuxError } from './output.js';
import type { MemuxPaths } from './paths.js';
import { type ProjectIdentity, resolveProject } from './project-id.js';
import { protectText } from './redactor.js';

const TOPIC_FILE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const EMPTY_INDEX = '# Memory\n\n## Entries\n';
export type StoredConfig = Omit<MemuxConfig, 'version'> & { version: number };

export interface MemoryFile {
  scope: MemoryScope;
  path: string;
  topic: string;
  raw: string;
  body: string;
  data: Record<string, unknown>;
  bodyLine: number;
}

function invalidConfig(): never {
  throw new MemuxError('MEMUX_E001', 'Invalid or missing memux configuration. Run memux init.');
}

function validateConfig(config: StoredConfig): MemuxConfig {
  if (!config || config.version !== 2 || !config.limits || !config.adapters || !config.redaction) {
    invalidConfig();
  }
  const { indexSoftLines, indexHardLines, hookMaxChars, hookMaxLines } = config.limits;
  if (
    ![indexSoftLines, indexHardLines, hookMaxChars, hookMaxLines].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    indexHardLines < indexSoftLines
  ) {
    invalidConfig();
  }
  if (typeof config.redaction.enabled !== 'boolean' || !['block', 'redact'].includes(config.redaction.mode)) {
    invalidConfig();
  }
  for (const id of ADAPTER_IDS) {
    const adapter = config.adapters[id];
    if (
      !adapter ||
      [adapter.enabled, adapter.installHooks, adapter.suppressNativeMemory, adapter.manageProjectFiles].some(
        (value) => typeof value !== 'boolean',
      ) ||
      (adapter.symlinkNativeDir !== undefined && typeof adapter.symlinkNativeDir !== 'boolean')
    ) {
      invalidConfig();
    }
  }
  return config as MemuxConfig;
}

function migrateConfig(config: StoredConfig): MemuxConfig {
  const limits = { ...config.limits, hookMaxLines: config.limits.hookMaxLines ?? 200 };
  const adapters = Object.fromEntries(
    ADAPTER_IDS.map((id) => {
      const adapter = config.adapters[id] ?? {};
      return [id, { ...adapter, manageProjectFiles: adapter.manageProjectFiles ?? false }];
    }),
  ) as MemuxConfig['adapters'];
  return { ...config, version: 2, limits, adapters };
}

export async function loadConfig(paths: MemuxPaths): Promise<MemuxConfig> {
  const config = await readJson<StoredConfig>(join(paths.home, 'config.json'));
  if (config === undefined || config.version !== 2) invalidConfig();
  return validateConfig(config);
}

function defaultConfig(): MemuxConfig {
  return {
    version: 2,
    limits: { indexSoftLines: 150, indexHardLines: 200, hookMaxChars: 6000, hookMaxLines: 200 },
    adapters: Object.fromEntries(
      ADAPTER_IDS.map((id) => [
        id,
        { enabled: false, installHooks: true, suppressNativeMemory: true, manageProjectFiles: false },
      ]),
    ) as MemuxConfig['adapters'],
    redaction: { enabled: true, mode: 'block' },
  };
}

async function initUnlocked(paths: MemuxPaths): Promise<MemuxConfig> {
  const configPath = join(paths.home, 'config.json');
  const existing = await readJson<StoredConfig>(configPath);
  const config =
    existing === undefined
      ? defaultConfig()
      : existing.version === 1
        ? migrateConfig(existing)
        : validateConfig(existing);
  const registryPath = join(paths.home, 'registry.json');
  const registry = await readJson<MemuxRegistry>(registryPath);
  if (
    registry !== undefined &&
    (!registry ||
      registry.version !== 1 ||
      !registry.projects ||
      typeof registry.projects !== 'object' ||
      Array.isArray(registry.projects))
  ) {
    throw new MemuxError('REGISTRY_INVALID', 'Invalid project registry.');
  }
  for (const directory of ['global/topics', 'projects', 'skills/memux', 'backups']) {
    await mkdir(join(paths.home, directory), { recursive: true });
  }
  if (existing === undefined || existing.version === 1) await writeJson(configPath, config);
  if (registry === undefined) await writeJson(registryPath, { version: 1, projects: {} });
  if ((await readText(join(paths.home, 'global/MEMORY.md'))) === undefined) {
    await writeAtomic(join(paths.home, 'global/MEMORY.md'), EMPTY_INDEX);
  }
  const skillPath = join(paths.home, 'skills/memux/SKILL.md');
  if ((await readText(skillPath)) === undefined) await writeAtomic(skillPath, SKILL_MD);
  return config;
}

export async function initStore(paths: MemuxPaths): Promise<MemuxConfig> {
  return withLock(paths.home, () => initUnlocked(paths));
}

export async function scopeDirectory(paths: MemuxPaths, cwd: string, scope: MemoryScope): Promise<string> {
  if (scope === 'global') return join(paths.home, 'global');
  if (scope !== 'project') {
    throw new MemuxError('INVALID_SCOPE', 'Scope must be global or project.', 2);
  }
  return join(paths.home, 'projects', resolveProject(cwd).projectId);
}

async function registerUnlocked(paths: MemuxPaths, project: ProjectIdentity): Promise<RegistryEntry> {
  const now = new Date().toISOString();
  const registryPath = join(paths.home, 'registry.json');
  const registry = await readJson<MemuxRegistry>(registryPath);
  if (
    !registry ||
    registry.version !== 1 ||
    !registry.projects ||
    typeof registry.projects !== 'object' ||
    Array.isArray(registry.projects)
  ) {
    throw new MemuxError('REGISTRY_INVALID', 'Invalid project registry.');
  }
  const previous = registry.projects[project.projectId];
  if (
    previous &&
    (!Array.isArray(previous.paths) || previous.paths.some((path) => typeof path !== 'string'))
  ) {
    throw new MemuxError('REGISTRY_INVALID', 'Project paths must be a list of strings.');
  }
  const entry: RegistryEntry = {
    projectId: project.projectId,
    slug: project.slug,
    ...(project.gitRemote ? { gitRemote: project.gitRemote } : {}),
    paths: [...new Set([...(previous?.paths ?? []), project.projectDirectory])],
    lastAccessedAt: now,
  };
  const directory = join(paths.home, 'projects', project.projectId);
  const metaPath = join(directory, 'meta.json');
  const previousMeta = await readJson<ProjectMeta>(metaPath);
  if (
    previousMeta !== undefined &&
    (!previousMeta ||
      previousMeta.version !== 1 ||
      previousMeta.projectId !== project.projectId ||
      !Number.isFinite(Date.parse(previousMeta.createdAt)))
  ) {
    throw new MemuxError('MEMORY_FORMAT_INVALID', `Invalid project metadata in ${metaPath}.`);
  }
  const meta: ProjectMeta = {
    version: 1,
    projectId: project.projectId,
    slug: project.slug,
    ...(project.gitRemote ? { gitRemote: project.gitRemote } : {}),
    createdAt: previousMeta?.createdAt ?? now,
    updatedAt: now,
  };
  await mkdir(join(directory, 'topics'), { recursive: true });
  await writeJson(metaPath, meta);
  if ((await readText(join(directory, 'MEMORY.md'))) === undefined) {
    await writeAtomic(join(directory, 'MEMORY.md'), EMPTY_INDEX);
  }
  registry.projects[project.projectId] = entry;
  await writeJson(registryPath, registry);
  return entry;
}

export async function registerProject(paths: MemuxPaths, cwd: string): Promise<RegistryEntry> {
  return withLock(paths.home, async () => {
    await initUnlocked(paths);
    return registerUnlocked(paths, resolveProject(cwd));
  });
}

export function parseMemory(raw: string): {
  body: string;
  data: Record<string, unknown>;
  bodyLine: number;
} {
  const rejectScript = (): never => {
    throw new MemuxError('MEMORY_FORMAT_INVALID', 'Memory frontmatter must use YAML.');
  };
  const parsed = matter(raw, {
    engines: {
      yaml: { parse, stringify },
      js: rejectScript,
      javascript: rejectScript,
      json: rejectScript,
    },
  });
  if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
    throw new MemuxError('MEMORY_FORMAT_INVALID', 'Memory frontmatter must be a YAML mapping.');
  }
  return {
    body: parsed.content,
    data: parsed.data,
    bodyLine: raw.slice(0, raw.length - parsed.content.length).split('\n').length,
  };
}

function serializeMemory(body: string, data: Record<string, unknown>, original: string): string {
  const text = matter.stringify(body, data, { engines: { yaml: { parse, stringify } } });
  return original.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text;
}

export function lineCount(text: string): number {
  return text === '' ? 0 : text.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

const CLAUDE_INDEX_BYTE_LIMIT = 25000;

function indexWarnings(lines: number, bytes: number, config: MemuxConfig): string[] {
  const warnings: string[] = [];
  if (lines > config.limits.indexHardLines) {
    warnings.push(
      `MEMORY.md has ${lines} lines, exceeding hard limit ${config.limits.indexHardLines}. Summarize the index or run memux prune.`,
    );
  } else if (lines > config.limits.indexSoftLines) {
    warnings.push(
      `MEMORY.md has ${lines} lines, exceeding soft limit ${config.limits.indexSoftLines}. Summarize the index or run memux prune.`,
    );
  }
  if (bytes > CLAUDE_INDEX_BYTE_LIMIT) {
    warnings.push(
      `MEMORY.md has ${bytes} bytes, exceeding the ${CLAUDE_INDEX_BYTE_LIMIT}-byte Claude Code index limit. Claude Code loads only the first ${CLAUDE_INDEX_BYTE_LIMIT} bytes.`,
    );
  }
  return warnings;
}

function normalize(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase();
}

export function normalizeTopic(topic: string): string {
  const normalized = topic
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)) {
    throw new MemuxError('INVALID_TOPIC', 'Topic must use lowercase letters, digits, and single hyphens.', 2);
  }
  return normalized;
}

export async function saveMemory(
  paths: MemuxPaths,
  cwd: string,
  input: SaveMemoryInput,
): Promise<SaveMemoryResult> {
  if (!['global', 'project'].includes(input.scope)) {
    throw new MemuxError('INVALID_SCOPE', 'Scope must be global or project.', 2);
  }
  const topic = normalizeTopic(input.topic);
  if (!input.summary.trim() || !input.content.trim()) {
    throw new MemuxError('INVALID_MEMORY', 'Summary and content must be nonempty.', 2);
  }
  const source = input.source ?? 'manual';
  if (source !== 'manual' && !ADAPTER_IDS.includes(source)) {
    throw new MemuxError('INVALID_SOURCE', 'Unknown source CLI.', 2);
  }
  return withLock(paths.home, async () => {
    // 在任何记忆和注册表写入之前完成敏感内容检查。
    const existingConfig = await readJson<StoredConfig>(join(paths.home, 'config.json'));
    const config = existingConfig === undefined ? defaultConfig() : validateConfig(existingConfig);
    const mode = input.redact ? 'redact' : config.redaction.mode;
    const protect = (text: string) =>
      config.redaction.enabled || input.redact ? protectText(text, mode) : { text, redacted: false };
    const safeSummary = protect(input.summary);
    const safeContent = protect(input.content);
    const safeTags = (input.tags ?? []).map(protect);
    const summary = Array.from(safeSummary.text.replace(/\s+/g, ' ').trim()).slice(0, 200).join('');
    const tags = [...new Set(safeTags.map(({ text }) => text.trim()).filter(Boolean))];
    const project = input.scope === 'project' ? resolveProject(cwd) : undefined;
    const projectId = project?.projectId;
    const directory = project ? join(paths.home, 'projects', project.projectId) : join(paths.home, 'global');
    const topicPath = join(directory, 'topics', `${topic}.md`);
    const indexPath = join(directory, 'MEMORY.md');
    const originalTopic = (await readText(topicPath)) ?? '';
    const originalIndex = (await readText(indexPath)) ?? EMPTY_INDEX;
    const previousTopic = parseMemory(originalTopic);
    const previousIndex = parseMemory(originalIndex);
    const now = new Date().toISOString();
    const oldTags = previousTopic.data.tags ?? [];
    if (!Array.isArray(oldTags) || oldTags.some((tag) => typeof tag !== 'string')) {
      throw new MemuxError('MEMORY_FORMAT_INVALID', 'Topic tags must be a list of strings.');
    }
    const content = safeContent.text.trim().replace(/\r\n/g, '\n');
    const entryHash = createHash('sha256')
      .update(JSON.stringify([summary, content]))
      .digest('hex');
    const previousHashes = previousTopic.data.entry_hashes ?? [];
    if (!Array.isArray(previousHashes) || previousHashes.some((hash) => typeof hash !== 'string')) {
      throw new MemuxError('MEMORY_FORMAT_INVALID', 'Topic entry_hashes must be a list of strings.');
    }
    // 同一条记忆重试时复用已写入的详情，仍然继续修复索引。
    const topicBody = previousHashes.includes(entryHash)
      ? previousTopic.body
      : `${previousTopic.body.trimEnd()}\n\n## ${now.slice(0, 10)} - ${summary}\n\n${content}\n`.trimStart();
    const topicText = serializeMemory(
      topicBody,
      {
        ...previousTopic.data,
        topic,
        tags: [...new Set([...oldTags, ...tags])],
        updated_at: now,
        source_cli: source,
        entry_hashes: [...new Set([...previousHashes, entryHash])],
      },
      originalTopic,
    );
    const entry = `- ${summary} -> [topics/${topic}.md](topics/${topic}.md)`;
    const lines = previousIndex.body.replace(/\r\n/g, '\n').trimEnd().split('\n');
    if (!lines.some((line) => normalize(line) === normalize(entry))) {
      const entriesHeading = lines.findIndex((line) => /^## Entries\s*$/.test(line));
      if (entriesHeading === -1) lines.push('', '## Entries', entry);
      else {
        const nextHeading = lines.findIndex(
          (line, index) => index > entriesHeading && /^#{1,2}\s/.test(line),
        );
        lines.splice(nextHeading === -1 ? lines.length : nextHeading, 0, entry);
      }
    }
    const indexText = serializeMemory(
      `${lines.join('\n')}\n`,
      { ...previousIndex.data, updated_at: now },
      originalIndex,
    );
    await initUnlocked(paths);
    if (project) await registerUnlocked(paths, project);
    // 详情先写入，索引只会指向已经存在的主题文件。
    await writeAtomic(topicPath, topicText);
    await writeAtomic(indexPath, indexText);
    const indexLines = lineCount(indexText);
    return {
      scope: input.scope,
      ...(projectId ? { projectId } : {}),
      topic,
      summary,
      topicPath,
      indexPath,
      indexLines,
      redacted: [safeSummary, safeContent, ...safeTags].some((value) => value.redacted),
      warnings: indexWarnings(indexLines, Buffer.byteLength(indexText), config),
    };
  });
}

export function memoryScopes(scope: Scope = 'all'): MemoryScope[] {
  if (scope === 'all') return ['global', 'project'];
  if (scope === 'global' || scope === 'project') return [scope];
  throw new MemuxError('INVALID_SCOPE', 'Scope must be global, project, or all.', 2);
}

export async function readMemoryFiles(
  paths: MemuxPaths,
  cwd: string,
  scope: Scope = 'all',
): Promise<MemoryFile[]> {
  const files: MemoryFile[] = [];
  for (const selected of memoryScopes(scope)) {
    const directory = await scopeDirectory(paths, cwd, selected);
    const indexPath = join(directory, 'MEMORY.md');
    const index = await readText(indexPath);
    if (index !== undefined) {
      files.push({ scope: selected, path: indexPath, topic: 'MEMORY', raw: index, ...parseMemory(index) });
    }
    const topicsDirectory = join(directory, 'topics');
    if (!existsSync(topicsDirectory)) continue;
    const entries = await readdir(topicsDirectory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !TOPIC_FILE.test(entry.name)) continue;
      const path = join(topicsDirectory, entry.name);
      const raw = await readText(path);
      if (raw !== undefined) {
        files.push({ scope: selected, path, topic: entry.name.slice(0, -3), raw, ...parseMemory(raw) });
      }
    }
  }
  return files;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new MemuxError('INVALID_LIMIT', `${name} must be a positive integer.`, 2);
  }
  return value;
}

function contextBudget(text: string) {
  return { chars: text.length, lines: lineCount(text), bytes: Buffer.byteLength(text) };
}

function clipContext(text: string, budget: ReturnType<typeof contextBudget>): string {
  if (budget.lines <= 0 || budget.chars <= 0 || budget.bytes <= 0) return '';
  const lineBounded = text.split('\n', budget.lines).join('\n');
  let chars = 0;
  let bytes = 0;
  for (const character of lineBounded) {
    bytes += Buffer.byteLength(character);
    if (chars + character.length > budget.chars || bytes > budget.bytes) break;
    chars += character.length;
  }
  return lineBounded.slice(0, chars).trimEnd();
}

function entryCount(body: string): number {
  return body.split(/\r?\n/).filter((line) => /^\s*[-*+]\s+/.test(line)).length;
}

// 钩子必须给出确定状态，模型才能区分“没有记忆”和“没有注入”。
function memoryState(scope: Scope, entries: Map<MemoryScope, number>, projectId: string | undefined): string {
  const counts: string[] = [];
  if (scope !== 'project') counts.push(`Global memory: ${entries.get('global') ?? 0} entries.`);
  if (scope !== 'global')
    counts.push(`Project memory (${projectId ?? 'unknown'}): ${entries.get('project') ?? 0} entries.`);
  const total = [...entries.values()].reduce((sum, count) => sum + count, 0);
  const body =
    total === 0
      ? 'No memory is saved for this machine or this project. Answer from the conversation and the repository, and state that no memory is saved when the user asks about memory.'
      : `${counts.join(' ')} Read the topic files listed below when a task depends on them.`;
  return `# [memux] Memory state\n${body}`;
}

function clipSections(
  sections: string[],
  budget: ReturnType<typeof contextBudget>,
): { text: string; truncated: boolean } {
  const content = sections.join('\n\n');
  if (clipContext(content, budget) === content) return { text: content, truncated: false };

  const marker = '[memux: truncated]';
  const fitsMarker =
    budget.lines >= 2 && budget.chars > marker.length + 1 && budget.bytes > marker.length + 1;
  const available = fitsMarker
    ? {
        chars: budget.chars - marker.length - 1,
        lines: budget.lines - 1,
        bytes: budget.bytes - marker.length - 1,
      }
    : budget;
  let text = clipContext(sections.at(-1) ?? '', available);
  const [global, project] = sections;
  if (global && project) {
    const projectSize = contextBudget(project);
    const globalPart = clipContext(global, {
      chars: available.chars - 2 - Math.min(projectSize.chars, Math.ceil(available.chars / 2)),
      lines: available.lines - 1 - Math.min(projectSize.lines, Math.ceil(available.lines / 2)),
      bytes: available.bytes - 2 - Math.min(projectSize.bytes, Math.ceil(available.bytes / 2)),
    });
    const globalSize = contextBudget(globalPart);
    if (globalPart) {
      const projectPart = clipContext(project, {
        chars: available.chars - globalSize.chars - 2,
        lines: available.lines - globalSize.lines - 1,
        bytes: available.bytes - globalSize.bytes - 2,
      });
      if (projectPart) text = `${globalPart}\n\n${projectPart}`;
    }
  }
  return { text: fitsMarker && text ? `${text}\n${marker}` : text, truncated: true };
}

export async function readContext(
  paths: MemuxPaths,
  cwd: string,
  options: ContextOptions = {},
): Promise<ContextResult> {
  const config = existsSync(join(paths.home, 'config.json')) ? await loadConfig(paths) : defaultConfig();
  const budget = {
    chars: positiveInteger(options.maxChars ?? config.limits.hookMaxChars, 'maxChars'),
    lines: positiveInteger(options.maxLines ?? config.limits.hookMaxLines, 'maxLines'),
    bytes:
      options.maxTokens === undefined
        ? Number.POSITIVE_INFINITY
        : positiveInteger(options.maxTokens, 'maxTokens'),
  };
  // 以每个 UTF-8 字节计一个 token 提供保守上限，无需绑定具体模型。
  const scopes = memoryScopes(options.scope);
  const projectId = scopes.includes('project') ? resolveProject(cwd).projectId : undefined;
  const entries = new Map<MemoryScope, number>(scopes.map((selected) => [selected, 0]));
  const sections: string[] = [];
  for (const selected of scopes) {
    const directory = await scopeDirectory(paths, cwd, selected);
    const raw = await readText(join(directory, 'MEMORY.md'));
    if (raw === undefined) continue;
    let body = parseMemory(raw).body.trim().replace(/\r\n/g, '\n');
    if (!body.replace(/^#{1,6}\s+.*$/gm, '').trim()) continue;
    entries.set(selected, entryCount(body));
    if (options.brief) {
      body = body.replace(/\r\n/g, '\n').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n');
    }
    if (options.absoluteTopicPaths) {
      body = body.replace(
        /\[topics\/([a-z0-9]+(?:-[a-z0-9]+)*\.md)\]\(topics\/\1\)/g,
        (_link, name: string) => `\`${join(directory, 'topics', name).replaceAll('\\', '/')}\``,
      );
    }
    const heading = selected === 'global' ? 'Global Memory' : `Project Memory (${projectId})`;
    sections.push(`# [memux] ${heading}\n${body}`);
  }
  const state = options.reportState ? memoryState(options.scope ?? 'all', entries, projectId) : '';
  const stateSize = contextBudget(state);
  const clipped = clipSections(sections, {
    chars: budget.chars - (state ? stateSize.chars + 2 : 0),
    lines: budget.lines - (state ? stateSize.lines + 1 : 0),
    bytes: budget.bytes - (state ? stateSize.bytes + 2 : 0),
  });
  const text = state && clipped.text ? `${state}\n\n${clipped.text}` : state || clipped.text;
  const result = { ...(sections.length && projectId ? { projectId } : {}) };
  return { ...result, text, truncated: clipped.truncated };
}

export async function memoryStats(paths: MemuxPaths, cwd: string): Promise<MemoryStats> {
  const files = await readMemoryFiles(paths, cwd);
  const stats = (scope: MemoryScope): ScopeStats => {
    const selected = files.filter((file) => file.scope === scope);
    const index = selected.find((file) => file.topic === 'MEMORY');
    return {
      indexLines: lineCount(index?.raw ?? ''),
      topics: selected.filter((file) => file.topic !== 'MEMORY').length,
      entries: index?.body.split(/\r?\n/).filter((line) => /^\s*[-*+]\s+/.test(line)).length ?? 0,
    };
  };
  return {
    projectId: resolveProject(cwd).projectId,
    global: stats('global'),
    project: stats('project'),
  };
}

export async function pruneCandidates(
  paths: MemuxPaths,
  cwd: string,
  options: PruneOptions,
): Promise<PruneCandidate[]> {
  if (!Number.isFinite(options.days) || options.days < 0) {
    throw new MemuxError('INVALID_DAYS', 'Days must be a nonnegative number.', 2);
  }
  const cutoff = Date.now() - options.days * 86_400_000;
  const files = (await readMemoryFiles(paths, cwd, options.scope)).filter((file) => file.topic !== 'MEMORY');
  const hashes = new Set<string>();
  const candidates: PruneCandidate[] = [];
  for (const file of files) {
    const updatedAt =
      file.data.updated_at === undefined
        ? (await stat(file.path)).mtime.toISOString()
        : String(file.data.updated_at);
    if (!Number.isFinite(Date.parse(updatedAt))) {
      throw new MemuxError('MEMORY_FORMAT_INVALID', `Invalid updated_at in ${file.path}.`);
    }
    const digest = createHash('sha256').update(normalize(file.body)).digest('hex');
    const duplicate = hashes.has(digest);
    hashes.add(digest);
    if (duplicate || Date.parse(updatedAt) < cutoff) {
      candidates.push({
        scope: file.scope,
        path: file.path,
        topic: file.topic,
        updatedAt,
        reason: duplicate ? 'duplicate' : 'stale',
      });
    }
  }
  return candidates;
}

export async function indexIssues(paths: MemuxPaths): Promise<IndexIssue[]> {
  const config = await loadConfig(paths);
  const indexPaths = [join(paths.home, 'global/MEMORY.md')];
  const projects = join(paths.home, 'projects');
  if (existsSync(projects)) {
    for (const entry of await readdir(projects, { withFileTypes: true })) {
      if (entry.isDirectory()) indexPaths.push(join(projects, entry.name, 'MEMORY.md'));
    }
  }
  const issues: IndexIssue[] = [];
  for (const path of indexPaths) {
    const raw = await readText(path);
    const text = raw ?? '';
    for (const message of indexWarnings(lineCount(text), Buffer.byteLength(text), config)) {
      issues.push({ code: 'MEMUX_W001', severity: 'warn', path, message });
    }
  }
  return issues;
}
