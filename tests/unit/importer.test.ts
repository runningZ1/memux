import { execFileSync } from 'node:child_process';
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

it('routes Codex rollout summaries by their recorded cwd and leaves mixed summaries unassigned', async () => {
  const { paths, cwd } = await setup();
  const other = join(cwd, '..', 'other-project');
  await mkdir(other);
  for (const directory of [cwd, other]) execFileSync('git', ['init', '--quiet', directory]);
  const source = await readFile(resolve('AGENTS.md'), 'utf8');
  const root = join(paths.codex, 'memories_v2');
  const rolloutPath = join(root, 'rollout_summaries', 'project.md');
  const summaryPath = join(root, 'memory_summary.md');
  const recordedCwd = process.platform === 'win32' ? `\\\\?\\${cwd}` : cwd;
  await writeAtomic(rolloutPath, `cwd: ${recordedCwd}\n\n${source}`);
  await writeAtomic(summaryPath, `# Project notes\n\ncwd: ${cwd}\n\n${source}`);

  const preview = await importMemories(paths, other, ['codex'], { dryRun: true });
  expect(preview.items).toMatchObject([{ originalPath: rolloutPath, scope: 'project', projectHint: cwd }]);
  expect(preview.warnings.some((warning) => warning.includes(summaryPath))).toBe(true);
  expect(await pathExists(join(paths.home, 'imports.json'))).toBe(false);
  expect((await importMemories(paths, other, ['codex'])).imported).toBe(1);
  expect((await importMemories(paths, other, ['codex'])).skipped).toBe(1);
  expect((await memoryStats(paths, cwd)).project.topics).toBe(1);
  expect((await memoryStats(paths, other)).project.topics).toBe(0);
  expect((await memoryStats(paths, other)).global.topics).toBe(0);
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
  expect((await memoryStats(paths, cwd)).project.topics).toBe(1);
});

it('groups one host import into a single topic and index entry', async () => {
  const { paths, cwd } = await setup();
  for (const name of ['MEMORY.md', 'rollout_summaries/session.md', 'daily-journal/day.md']) {
    await writeAtomic(join(paths.codex, 'memories_v2', name), `# ${name}\n\nfact ${name}\n`);
  }
  const imported = await importMemories(paths, cwd, ['codex'], { scope: 'global' });
  expect(imported.imported).toBe(3);
  const stats = await memoryStats(paths, cwd);
  expect(stats.global.topics).toBe(1);
  expect(stats.global.entries).toBe(1);
  const topic = await readFile(join(paths.home, 'global', 'topics', 'imported-codex.md'), 'utf8');
  expect(topic).toContain('fact daily-journal/day.md');
  expect(topic).toContain('fact rollout_summaries/session.md');
  const more = await importMemories(paths, cwd, ['codex'], { scope: 'global' });
  expect(more.imported).toBe(0);
  expect(more.skipped).toBe(3);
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

it('archives native memory with unresolved projects when requested', async () => {
  const { paths, cwd } = await setup();
  await writeAtomic(
    join(paths.claude, 'projects', 'gone', 'memory', 'MEMORY.md'),
    '# Lost project\n\nRecording from a removed directory.\n',
  );
  const gated = await importMemories(paths, cwd, ['claude']);
  expect(gated.imported).toBe(0);
  expect(gated.warnings).toHaveLength(1);
  const archived = await importMemories(paths, cwd, ['claude'], { archive: true });
  expect(archived.imported).toBe(1);
  const stats = await memoryStats(paths, cwd);
  expect(stats.global.topics).toBe(1);
  expect(stats.project.topics).toBe(0);
  const topic = await readFile(join(paths.home, 'global', 'topics', 'imported-claude-archive.md'), 'utf8');
  expect(topic).toContain('Recording from a removed directory.');
});

it('imports Codex memories_v2 entries and excludes skills and workspace diffs', async () => {
  const { paths, cwd } = await setup();
  const root = join(paths.codex, 'memories_v2');
  const accepted = [
    'memory_summary.md',
    'rollout_summaries/session.md',
    'extensions/ad_hoc/instructions.md',
    'extensions/ad_hoc/notes/note.md',
    'extensions/external_agent_import/resources/project/file.md',
    'daily-journal/2026-12-04.md',
  ];
  for (const name of accepted) await writeAtomic(join(root, name), `# ${name}\n\nunique ${name}\n`);
  await writeAtomic(join(root, 'skills/deploy/SKILL.md'), '# Skill\n\nDeploy.\n');
  await writeAtomic(join(root, 'phase2_workspace_diff.md'), '# Diff\n\nWorkspace.\n');
  await writeAtomic(join(root, '.codex-baseline/state.md'), '# Baseline\n\nState.\n');
  const preview = await importMemories(paths, cwd, ['codex'], { dryRun: true, scope: 'global' });
  expect(preview.items).toHaveLength(accepted.length);
  expect(preview.items.every((item) => item.status === 'planned')).toBe(true);
  const imported = await importMemories(paths, cwd, ['codex'], { scope: 'global' });
  expect(imported.imported).toBe(accepted.length);
  expect(imported.warnings).toEqual([]);
});

it('imports Gemini project memory mapped through projects.json without skills', async () => {
  const { paths, cwd } = await setup();
  await writeAtomic(
    join(paths.antigravity, 'projects.json'),
    `${JSON.stringify({ projects: { [cwd]: 'alpha' } }, null, 2)}\n`,
  );
  await writeAtomic(
    join(paths.antigravity, 'tmp', 'alpha', 'memory', 'MEMORY.md'),
    '# Profile\n\nUse pnpm.\n',
  );
  await writeAtomic(join(paths.antigravity, 'tmp', 'alpha', 'memory', 'skills', 'deploy.md'), '# Skill\n');
  const imported = await importMemories(paths, cwd, ['antigravity']);
  expect(imported.imported).toBe(1);
  expect(imported.warnings).toEqual([]);
  expect((await memoryStats(paths, cwd)).project.topics).toBe(1);
});

it('resolves hyphenated OMP and Pi project paths from session records', async () => {
  const { paths, cwd } = await setup();
  const project = join(cwd, 'grade7-learning-web');
  await mkdir(project);
  const segments = project.split(/[\\/]/);
  const drive = segments[0]?.[0] ?? 'C';
  const encoded = `--${drive}--${segments.slice(1).join('-')}--`;
  for (const [index, agentDir] of [join(paths.omp, 'agent'), paths.pi].entries()) {
    await writeAtomic(
      join(agentDir, 'memories', encoded.toLowerCase(), 'MEMORY.md'),
      `# Notes\n\n错题本项目 ${index}。\n`,
    );
    await writeAtomic(
      join(agentDir, 'sessions', encoded, 'session.jsonl'),
      `${JSON.stringify({
        type: 'session',
        version: 3,
        id: 'session-1',
        timestamp: '2026-12-04T00:00:00.000Z',
        cwd: project,
      })}\n`,
    );
  }
  const omp = await importMemories(paths, cwd, ['omp']);
  expect(omp.imported).toBe(1);
  expect(omp.warnings).toEqual([]);
  const pi = await importMemories(paths, cwd, ['pi']);
  expect(pi.imported).toBe(1);
  expect(pi.warnings).toEqual([]);
  expect((await memoryStats(paths, project)).project.topics).toBe(2);
});
