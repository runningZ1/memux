import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAtomic } from '../../src/core/config-file.js';
import { type MemuxPaths, getPaths } from '../../src/core/paths.js';
import { searchMemory, tokenize } from '../../src/core/search.js';
import { saveMemory, scopeDirectory } from '../../src/core/store.js';

let sandboxDirectory: string;
let cwd: string;
let paths: MemuxPaths;

beforeEach(async () => {
  await mkdir(resolve('.work'), { recursive: true });
  sandboxDirectory = await mkdtemp(resolve('.work/search-'));
  cwd = join(sandboxDirectory, 'project');
  await mkdir(cwd);
  paths = getPaths({
    HOME: sandboxDirectory,
    USERPROFILE: sandboxDirectory,
    MEMUX_HOME: join(sandboxDirectory, 'memux'),
  });
});

afterEach(async () => {
  await rm(sandboxDirectory, { recursive: true, force: true });
});

describe('search', () => {
  it('tokenizes CJK bigrams, standalone characters, and English identifiers', () => {
    expect(tokenize('记忆架构 人 autoMemoryEnabled CONFIG.toml foo_bar a-b')).toEqual([
      '记忆',
      '忆架',
      '架构',
      '人',
      'automemoryenabled',
      'config.toml',
      'foo_bar',
      'a-b',
    ]);
  });

  it('returns empty results without initializing the store', async () => {
    expect(await searchMemory(paths, cwd, { query: 'memory' })).toEqual([]);
    expect(existsSync(paths.home)).toBe(false);
    expect(await searchMemory(paths, cwd, { query: '😀' })).toEqual([]);
  });

  it('retrieves Chinese, English identifiers, mixed queries and scope filters', async () => {
    await saveMemory(paths, cwd, {
      scope: 'project',
      topic: 'architecture',
      summary: '记忆架构',
      content: '在 config.toml 配置 autoMemoryEnabled，保存持久偏好。',
    });
    await saveMemory(paths, cwd, {
      scope: 'global',
      topic: 'workflow',
      summary: '工作流程',
      content: '全局 config.toml 使用约定。',
    });
    expect((await searchMemory(paths, cwd, { query: '记忆架构' }))[0]?.scope).toBe('project');
    expect((await searchMemory(paths, cwd, { query: 'autoMemoryEnabled' }))[0]?.topic).toBe('architecture');
    const mixed = await searchMemory(paths, cwd, { query: '记忆 config.toml' });
    expect(mixed[0]?.scope).toBe('project');
    expect(mixed[0]?.snippet).toMatch(/\*\*(记忆|config.toml)\*\*/);
    expect(
      (await searchMemory(paths, cwd, { query: 'config.toml', scope: 'global' })).every(
        (result) => result.scope === 'global',
      ),
    ).toBe(true);
    expect(await searchMemory(paths, cwd, { query: 'unmatched' })).toEqual([]);
  });

  it('weights summary and tags above a body-only match', async () => {
    const directory = await scopeDirectory(paths, cwd, 'project');
    await writeAtomic(join(directory, 'topics/title.md'), '---\ntags: []\n---\n## needle\nother\n');
    await writeAtomic(join(directory, 'topics/body.md'), '---\ntags: []\n---\n## other\nneedle\n');
    await writeAtomic(join(directory, 'topics/tag.md'), '---\ntags: [needle]\n---\n## other\nother\n');
    const results = await searchMemory(paths, cwd, { query: 'needle' });
    expect(results.map((result) => result.topic)).toEqual(['title', 'tag', 'body']);
    expect(results[0]?.score).toBeGreaterThan(results[1]?.score ?? 0);
    expect(results[1]?.score).toBeGreaterThan(results[2]?.score ?? 0);
  });

  it('reports actual source line numbers and keeps fenced headings in their section', async () => {
    const saved = await saveMemory(paths, cwd, {
      scope: 'project',
      topic: 'details',
      summary: 'first',
      content: 'ordinary text',
    });
    await writeAtomic(
      saved.topicPath,
      '---\ntopic: details\ntags: []\n---\n\n## Second section\nneedle\n```md\n## Embedded heading\nneedle again\n```\n',
    );
    const results = await searchMemory(paths, cwd, { query: 'needle', scope: 'project' });
    expect(results).toHaveLength(1);
    expect(results[0]?.line).toBe(6);
    expect(results[0]?.summary).toBe('Second section');
    const sourceLines = (await readFile(results[0]?.path ?? '', 'utf8')).split('\n');
    expect(sourceLines[(results[0]?.line ?? 0) - 1]).toBe('## Second section');
  });

  it('limits results deterministically, highlights literal punctuation and validates limits', async () => {
    for (const topic of ['first', 'second']) {
      await saveMemory(paths, cwd, {
        scope: 'project',
        topic,
        summary: 'config.toml',
        content: 'Read config.toml before editing.',
      });
    }
    const results = await searchMemory(paths, cwd, { query: 'config.toml', limit: 1 });
    expect(results).toHaveLength(1);
    expect(results[0]?.snippet).toContain('**config.toml**');
    expect(await searchMemory(paths, cwd, { query: 'config.toml', limit: 1 })).toEqual(results);
    await expect(searchMemory(paths, cwd, { query: 'config.toml', limit: 0 })).rejects.toMatchObject({
      exitCode: 2,
    });
  });
});
