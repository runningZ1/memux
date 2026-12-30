import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJson, withLock, writeAtomic, writeJson } from '../../src/core/config-file.js';
import { type MemuxPaths, getPaths } from '../../src/core/paths.js';
import {
  indexIssues,
  initStore,
  lineCount,
  loadConfig,
  memoryStats,
  parseMemory,
  pruneCandidates,
  readContext,
  registerProject,
  saveMemory,
  scopeDirectory,
} from '../../src/core/store.js';
import type { MemuxRegistry } from '../../src/types/config.js';

let sandboxDirectory: string;
let cwd: string;
let second: string;
let paths: MemuxPaths;

beforeEach(async () => {
  await mkdir(resolve('.work'), { recursive: true });
  sandboxDirectory = await mkdtemp(resolve('.work/store-'));
  cwd = join(sandboxDirectory, 'first');
  second = join(sandboxDirectory, 'second');
  await mkdir(cwd);
  await mkdir(second);
  for (const directory of [cwd, second]) {
    execFileSync('git', ['init', directory], { stdio: 'ignore' });
  }
  paths = getPaths({
    HOME: sandboxDirectory,
    USERPROFILE: sandboxDirectory,
    MEMUX_HOME: join(sandboxDirectory, 'memux'),
  });
});

afterEach(async () => {
  await rm(sandboxDirectory, { recursive: true, force: true });
});

const input = {
  scope: 'project' as const,
  topic: 'Architecture Notes',
  summary: '记忆 architecture',
  content: '使用 Markdown 保存项目决策。',
};

describe('store', () => {
  it('initializes idempotently and preserves existing configuration and skill', async () => {
    const config = await initStore(paths);
    expect(config.limits).toEqual({
      indexSoftLines: 150,
      indexHardLines: 200,
      hookMaxChars: 6000,
      hookMaxLines: 200,
    });
    const skill = join(paths.home, 'skills/memux/SKILL.md');
    expect(await readFile(skill, 'utf8')).toContain('name: memux');
    config.limits.hookMaxChars = 4500;
    await writeJson(join(paths.home, 'config.json'), config);
    await writeAtomic(skill, 'Custom skill\r\n');
    expect((await initStore(paths)).limits.hookMaxChars).toBe(4500);
    expect(await readFile(skill, 'utf8')).toBe('Custom skill\r\n');
  });

  it('reads empty memory without creating files', async () => {
    expect(await readContext(paths, cwd)).toEqual({ text: '', truncated: false });
    expect((await memoryStats(paths, cwd)).global).toEqual({ entries: 0, indexLines: 0, topics: 0 });
    expect(existsSync(paths.home)).toBe(false);
    await initStore(paths);
    expect((await readContext(paths, cwd)).text).toBe('');
  });

  it('reports the memory state with and without saved entries', async () => {
    await initStore(paths);
    const empty = await readContext(paths, cwd, { reportState: true });
    expect(empty.text.startsWith('# [memux] Memory state')).toBe(true);
    expect(empty.text).toContain('No memory is saved');
    await saveMemory(paths, cwd, input);
    const filled = await readContext(paths, cwd, { reportState: true, brief: true });
    expect(filled.text).toContain('Global memory: 0 entries.');
    expect(filled.text).toContain('1 entries.');
    expect(filled.text).toContain('# [memux] Project Memory');
    expect(filled.text.length).toBeLessThan(6000);
  });

  it('appends topics, merges tags, deduplicates entries, and isolates projects', async () => {
    const first = await saveMemory(paths, cwd, { ...input, tags: ['architecture'] });
    expect(first.topic).toBe('architecture-notes');
    await saveMemory(paths, cwd, { ...input, tags: ['architecture', 'markdown'] });
    let topic = parseMemory(await readFile(first.topicPath, 'utf8'));
    expect(topic.body.match(/^## /gm)).toHaveLength(1);
    expect(topic.data.tags).toEqual(['architecture', 'markdown']);
    await saveMemory(paths, cwd, { ...input, summary: 'New decision', content: 'Updated content.' });
    topic = parseMemory(await readFile(first.topicPath, 'utf8'));
    expect(topic.body.match(/^## /gm)).toHaveLength(2);
    expect((await memoryStats(paths, cwd)).project).toMatchObject({ topics: 1, entries: 2 });
    expect((await readContext(paths, second)).text).toBe('');
    expect((await readContext(paths, cwd)).text).toContain('记忆 architecture');
  });

  it('repairs an interrupted topic/index write on retry without duplicate detail', async () => {
    await initStore(paths);
    await registerProject(paths, cwd);
    const directory = await scopeDirectory(paths, cwd, 'project');
    const indexPath = join(directory, 'MEMORY.md');
    await rm(indexPath);
    await mkdir(indexPath);
    await expect(saveMemory(paths, cwd, input)).rejects.toThrow();
    await rm(indexPath, { recursive: true });
    const saved = await saveMemory(paths, cwd, input);
    await rm(indexPath);
    await saveMemory(paths, cwd, input);
    expect(parseMemory(await readFile(saved.topicPath, 'utf8')).body.match(/^## /gm)).toHaveLength(1);
    expect(await readFile(indexPath, 'utf8')).toContain('记忆 architecture');
  });

  it('normalizes summaries, preserves CRLF and appends within Entries', async () => {
    await initStore(paths);
    const directory = await scopeDirectory(paths, cwd, 'global');
    await writeAtomic(
      join(directory, 'MEMORY.md'),
      '# Memory\r\n\r\n## Entries\r\n\r\n## Other\r\nKeep me\r\n',
    );
    const result = await saveMemory(paths, cwd, {
      ...input,
      scope: 'global',
      summary: 'first\nsecond',
      content: 'line one\nline two',
    });
    const index = await readFile(result.indexPath, 'utf8');
    expect(result.summary).toBe('first second');
    expect(index.replaceAll('\r\n', '')).not.toContain('\n');
    expect(index.indexOf('- first second')).toBeLessThan(index.indexOf('## Other'));
    expect(index).toContain('Keep me');
  });

  it('blocks before mutations, redacts details and tags, and honors configured mode', async () => {
    // 只验证敏感规则的字符结构与写入流程。
    const structural = `sk-${'a'.repeat(20)}`;
    await expect(saveMemory(paths, cwd, { ...input, summary: structural })).rejects.toMatchObject({
      exitCode: 3,
    });
    expect(existsSync(join(paths.home, 'config.json'))).toBe(false);
    const result = await saveMemory(paths, cwd, {
      ...input,
      content: structural,
      tags: [structural],
      redact: true,
    });
    expect(result.redacted).toBe(true);
    expect(await readFile(result.topicPath, 'utf8')).not.toContain(structural);
    expect(await readFile(result.topicPath, 'utf8')).toContain('[REDACTED:OPENAI_KEY]');
    const config = await loadConfig(paths);
    config.redaction.mode = 'redact';
    await writeJson(join(paths.home, 'config.json'), config);
    expect((await saveMemory(paths, cwd, { ...input, summary: structural })).redacted).toBe(true);
  });

  it('validates input and malformed configuration without overwriting data', async () => {
    await expect(saveMemory(paths, cwd, { ...input, topic: '../escape' })).rejects.toMatchObject({
      exitCode: 2,
    });
    await expect(saveMemory(paths, cwd, { ...input, content: '' })).rejects.toMatchObject({ exitCode: 2 });
    await expect(loadConfig(paths)).rejects.toMatchObject({ code: 'MEMUX_E001' });
    const path = join(paths.home, 'config.json');
    await writeAtomic(path, '{broken');
    await expect(initStore(paths)).rejects.toMatchObject({ code: 'CONFIG_PARSE_ERROR' });
    expect(await readFile(path, 'utf8')).toBe('{broken');
  });

  it('rejects executable frontmatter without running it', () => {
    expect(() => parseMemory('---js\n({ title: process.exit(1) })\n---\nbody')).toThrow();
  });

  it('warns for both index thresholds and lists all project index issues', async () => {
    await initStore(paths);
    const config = await loadConfig(paths);
    config.limits.indexSoftLines = 6;
    config.limits.indexHardLines = 10;
    await writeJson(join(paths.home, 'config.json'), config);
    const soft = await saveMemory(paths, cwd, input);
    expect(soft.warnings.join(' ')).toContain('soft limit');
    const hard = await saveMemory(paths, second, { ...input, summary: 'long\nsummary' });
    await writeAtomic(hard.indexPath, `${await readFile(hard.indexPath, 'utf8')}\n\n\n\n`);
    expect(
      (await indexIssues(paths)).some(
        (issue) => issue.path === hard.indexPath && issue.message.includes('hard limit'),
      ),
    ).toBe(true);
  });

  it('bounds context by characters, tokens, and a truncation marker', async () => {
    await saveMemory(paths, cwd, { ...input, scope: 'global', summary: 'Global preference' });
    await saveMemory(paths, cwd, { ...input, summary: '项目 😀 决策' });
    const full = await readContext(paths, cwd, { brief: true });
    const capped = await readContext(paths, cwd, { maxChars: 100 });
    expect(capped.text.length).toBeLessThanOrEqual(100);
    expect(capped.truncated).toBe(true);
    expect(capped.text).toContain('Global Memory');
    expect(capped.text).toContain('[memux: truncated]');
    const tokens = await readContext(paths, cwd, { maxTokens: 80 });
    expect(Buffer.byteLength(tokens.text)).toBeLessThanOrEqual(80);
    expect(full.text).toContain('Project Memory');
    await expect(readContext(paths, cwd, { maxChars: 0 })).rejects.toMatchObject({ exitCode: 2 });
  });

  it('keeps project memory visible when the global index exceeds the shared budget', async () => {
    await saveMemory(paths, cwd, { ...input, summary: '项目维护决定' });
    await initStore(paths);
    const directory = await scopeDirectory(paths, cwd, 'global');
    const entries = Array.from({ length: 300 }, () => '- Shared configuration guidance').join('\n');
    await writeAtomic(join(directory, 'MEMORY.md'), `# Memory\n\n## Entries\n${entries}\n`);
    const result = await readContext(paths, cwd, { maxChars: 350, maxTokens: 350, maxLines: 13 });
    expect(result.text).toContain('Global Memory');
    expect(result.text).toContain('项目维护决定');
    expect(result.text.length).toBeLessThanOrEqual(350);
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(350);
    expect(lineCount(result.text)).toBeLessThanOrEqual(13);
    expect(result.truncated).toBe(true);
  });

  it('registers two real repositories sharing an origin under one identity', async () => {
    for (const directory of [cwd, second]) {
      execFileSync('git', ['init', directory], { stdio: 'ignore' });
      execFileSync('git', [
        '-C',
        directory,
        'remote',
        'add',
        'origin',
        'https://github.com/example/memux-test.git',
      ]);
    }
    const first = await registerProject(paths, cwd);
    const secondEntry = await registerProject(paths, second);
    expect(secondEntry.projectId).toBe(first.projectId);
    expect(secondEntry.paths).toHaveLength(2);
    const registry = await readJson<MemuxRegistry>(join(paths.home, 'registry.json'));
    expect(Object.keys(registry?.projects ?? {})).toHaveLength(1);
  });

  it('truncates injected context to the line limit before the character budget', async () => {
    await initStore(paths);
    const directory = await scopeDirectory(paths, cwd, 'global');
    const entries = Array.from({ length: 300 }, (_, index) => `- entry ${index}`).join('\n');
    await writeAtomic(join(directory, 'MEMORY.md'), `# Memory\n\n## Entries\n${entries}\n`);
    const context = await readContext(paths, cwd, { maxLines: 200 });
    expect(context.truncated).toBe(true);
    expect(lineCount(context.text)).toBeLessThanOrEqual(200);
    expect(context.text.endsWith('[memux: truncated]')).toBe(true);
    const complete = await readContext(paths, cwd, { maxLines: 400 });
    expect(complete.truncated).toBe(false);
  });

  it('warns when the index exceeds the Claude Code byte limit', async () => {
    await initStore(paths);
    const directory = await scopeDirectory(paths, cwd, 'global');
    await writeAtomic(join(directory, 'MEMORY.md'), `# Memory\n\n${'a'.repeat(26000)}\n`);
    expect((await indexIssues(paths)).some((issue) => issue.message.includes('25000'))).toBe(true);
  });

  it('fails concurrent mutations without corrupting the store and permits retry', async () => {
    await initStore(paths);
    await withLock(paths.home, async () => {
      await expect(saveMemory(paths, cwd, input)).rejects.toMatchObject({ code: 'STORE_BUSY' });
      await expect(initStore(paths)).rejects.toMatchObject({ code: 'STORE_BUSY' });
    });
    expect((await saveMemory(paths, cwd, input)).topic).toBe('architecture-notes');
  });

  it('lists stale and exact duplicate topics without removing them', async () => {
    const first = await saveMemory(paths, cwd, input);
    const original = parseMemory(await readFile(first.topicPath, 'utf8'));
    const old = `---\ntopic: old\nupdated_at: 2000-01-01T00:00:00.000Z\n---\n${original.body}`;
    const duplicate = join(await scopeDirectory(paths, cwd, 'project'), 'topics/z-duplicate.md');
    await writeAtomic(duplicate, old);
    const candidates = await pruneCandidates(paths, cwd, { days: 90 });
    expect(candidates).toContainEqual(expect.objectContaining({ path: duplicate, reason: 'duplicate' }));
    expect(existsSync(duplicate)).toBe(true);
    await expect(pruneCandidates(paths, cwd, { days: -1 })).rejects.toMatchObject({ exitCode: 2 });
  });
});
