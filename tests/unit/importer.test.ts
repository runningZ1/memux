import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { pathExists, writeAtomic } from '../../src/core/config-file.js';
import { importMemories } from '../../src/core/importer.js';
import { getPaths } from '../../src/core/paths.js';
import { initStore, memoryStats, readContext } from '../../src/core/store.js';

const directories: string[] = [];
async function setup() {
  await mkdir('.work', { recursive: true });
  const directory = await mkdtemp(resolve('.work/importer-'));
  directories.push(directory);
  const home = join(directory, 'home');
  const cwd = join(directory, 'project');
  await mkdir(cwd);
  await mkdir(home);
  const paths = getPaths({ HOME: home, USERPROFILE: home, MEMUX_HOME: join(directory, 'memory') });
  await initStore(paths);
  return { paths, cwd };
}

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

it('previews native Markdown without writes, imports it, then deduplicates exact content', async () => {
  const { paths, cwd } = await setup();
  const source = await readFile(resolve('AGENTS.md'), 'utf8');
  const native = join(paths.codex, 'memories', 'MEMORY.md');
  await writeAtomic(native, source);
  const before = await readFile(join(paths.home, 'config.json'));
  const preview = await importMemories(paths, cwd, ['codex'], { dryRun: true, scope: 'global' });
  expect(preview.items.some((item) => item.status === 'planned')).toBe(true);
  expect(await readFile(join(paths.home, 'config.json'))).toEqual(before);
  expect(await pathExists(join(paths.home, 'imports.json'))).toBe(false);
  expect((await memoryStats(paths, cwd)).global.topics).toBe(0);
  const imported = await importMemories(paths, cwd, ['codex'], { scope: 'global' });
  expect(imported.imported).toBe(1);
  const repeated = await importMemories(paths, cwd, ['codex'], { scope: 'global' });
  expect(repeated.imported).toBe(0);
  expect(repeated.skipped).toBe(1);
  expect((await memoryStats(paths, cwd)).global.topics).toBe(1);
});

it('resolves Claude project memory from session cwd without an explicit scope', async () => {
  const { paths, cwd } = await setup();
  const encoded = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  const projectDirectory = join(paths.claude, 'projects', encoded);
  await writeAtomic(join(projectDirectory, 'memory', 'MEMORY.md'), '# Profile\n\nUse pnpm.\n');
  await writeAtomic(join(projectDirectory, 'session.jsonl'), `${JSON.stringify({ type: 'user', cwd })}\n`);
  const imported = await importMemories(paths, cwd, ['claude']);
  expect(imported.imported).toBe(1);
  expect(imported.warnings).toEqual([]);
  expect((await memoryStats(paths, cwd)).project.topics).toBe(1);
  expect((await memoryStats(paths, cwd)).global.topics).toBe(0);
});

it('imports OMP memories and rollout summaries while skipping skills', async () => {
  const { paths, cwd } = await setup();
  const projectMemory = join(paths.omp, 'agent', 'memories', '--unmapped-project--');
  await writeAtomic(join(projectMemory, 'MEMORY.md'), '# Notes\n\nShip on Fridays.\n');
  await writeAtomic(
    join(projectMemory, 'rollout_summaries', 'session.md'),
    '# Summary\n\nReviewed the release flow.\n',
  );
  await writeAtomic(join(projectMemory, 'skills', 'deploy', 'SKILL.md'), '# Skill\n\nDeploy.\n');
  const preview = await importMemories(paths, cwd, ['omp'], { dryRun: true, scope: 'project' });
  expect(preview.items).toHaveLength(2);
  expect((await importMemories(paths, cwd, ['omp'])).warnings).toHaveLength(2);
  const imported = await importMemories(paths, cwd, ['omp'], { scope: 'project' });
  expect(imported.imported).toBe(2);
  expect((await memoryStats(paths, cwd)).project.topics).toBe(2);
});

it('limits Codex imports to memory files and rollout summaries', async () => {
  const { paths, cwd } = await setup();
  await writeAtomic(join(paths.codex, 'memories', 'MEMORY.md'), '# Memory\n\nUse TOML.\n');
  await writeAtomic(
    join(paths.codex, 'memories', 'rollout_summaries', 'session.md'),
    '# Summary\n\nChose atomic writes.\n',
  );
  await writeAtomic(join(paths.codex, 'memories', 'skills', 'deploy', 'SKILL.md'), '# Skill\n\nDeploy.\n');
  await writeAtomic(join(paths.codex, 'memories', 'task_plan.md'), '# Scratch\n\nTemporary plan.\n');
  const preview = await importMemories(paths, cwd, ['codex'], { dryRun: true, scope: 'global' });
  expect(preview.items).toHaveLength(2);
  const imported = await importMemories(paths, cwd, ['codex'], { scope: 'global' });
  expect(imported.imported).toBe(2);
});

it('requires an explicit destination for unresolved native project memory', async () => {
  const { paths, cwd } = await setup();
  await writeAtomic(
    join(paths.claude, 'projects', 'unresolved', 'memory', 'MEMORY.md'),
    await readFile(resolve('AGENTS.md'), 'utf8'),
  );
  const unresolved = await importMemories(paths, cwd, ['claude']);
  expect(unresolved.imported).toBe(0);
  expect(unresolved.warnings).toHaveLength(1);
  expect((await readContext(paths, cwd)).text).toBe('');
  expect((await importMemories(paths, cwd, ['claude'], { scope: 'project' })).imported).toBe(1);
  expect((await memoryStats(paths, cwd)).project.topics).toBe(1);
  expect((await memoryStats(paths, cwd)).global.topics).toBe(0);
});
