import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type Sandbox, createSandbox, installHostDirectories } from './helpers/sandbox.js';

let sandbox: Sandbox;
beforeEach(async () => {
  sandbox = await createSandbox();
});
afterEach(async () => {
  await sandbox.close();
});

async function snapshot(directory: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(result, await snapshot(path));
    else result[path] = (await readFile(path)).toString('base64');
  }
  return result;
}

function run(args: string[], input?: string) {
  const result = sandbox.run([...args, '--json'], input);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  const envelope = JSON.parse(result.stdout);
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

it('runs five-host takeover, health, hooks, idempotence, and byte-exact eject', async () => {
  const originals = await installHostDirectories(sandbox);
  run(['init']);
  const nativePath = join(sandbox.home, '.claude', 'projects', 'previous', 'memory', 'MEMORY.md');
  const { writeAtomic } = await import('../../src/core/config-file.js');
  await writeAtomic(nativePath, '# Team workflow\n\nUse atomic writes for configuration updates.\n');
  const preview = await snapshot(sandbox.home);
  run(['import', 'claude', '--scope', 'project', '--dry-run']);
  expect(await snapshot(sandbox.home)).toEqual(preview);
  const imported = run(['import', 'claude', '--scope', 'project']);
  expect(imported.imported).toBeGreaterThan(0);
  expect(run(['import', 'claude', '--scope', 'project']).imported).toBe(0);
  const before = await snapshot(sandbox.home);
  const plan = run(['takeover', '--dry-run']);
  expect(plan.adapters).toHaveLength(5);
  expect(await snapshot(sandbox.home)).toEqual(before);
  const taken = run(['takeover']);
  expect(taken.adapters).toHaveLength(5);
  const managed = await snapshot(sandbox.home);
  run(['takeover']);
  expect(await snapshot(sandbox.home)).toEqual(managed);
  expect(run(['doctor']).issues.filter((issue: { level: string }) => issue.level === 'error')).toEqual([]);
  await writeAtomic(
    join(sandbox.home, '.codex', 'memories', 'MEMORY.md'),
    '# New native memory\n\nUnimported configuration detail.\n',
  );
  const warning = run(['doctor']).issues.find((issue: { code: string }) => issue.code === 'MEMUX_W004');
  expect(warning).toMatchObject({ level: 'warn' });
  for (const cli of ['claude', 'codex', 'antigravity']) {
    const result = sandbox.run(
      ['hook', 'session-start', '--cli', cli],
      JSON.stringify({ cwd: sandbox.projects[0] }),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(imported.items[0].topic);
  }
  const gemini = sandbox.run(
    ['hook', 'session-start', '--cli', 'antigravity', '--host', 'gemini'],
    JSON.stringify({ cwd: sandbox.projects[0] }),
  );
  expect(gemini.status).toBe(0);
  expect(JSON.parse(gemini.stdout).hookSpecificOutput.additionalContext).toContain(imported.items[0].topic);
  run(['eject', 'claude']);
  expect(await readFile(join(sandbox.home, '.claude', 'settings.json'), 'utf8')).toBe(
    originals.get(join(sandbox.home, '.claude', 'settings.json')),
  );
  const remaining = run(['status']).adapters;
  expect(remaining.find((adapter: { id: string }) => adapter.id === 'codex').enabled).toBe(true);
  run(['eject', '--all']);
  for (const [path, content] of originals) expect(await readFile(path, 'utf8')).toBe(content);
  const after = await snapshot(sandbox.home);
  for (const path of [
    join(sandbox.home, '.codex', 'hooks.json'),
    join(sandbox.home, '.gemini', 'config', 'hooks.json'),
    join(sandbox.home, '.pi', 'agent', 'extensions', 'memux.ts'),
    join(sandbox.home, '.omp', 'agent', 'extensions', 'memux.ts'),
  ])
    expect(after[path]).toBeUndefined();
}, 120000);

it('manages and restores project instruction files byte-exactly', async () => {
  await installHostDirectories(sandbox);
  run(['init']);
  const project = sandbox.projects[0] as string;
  const file = join(project, 'CLAUDE.md');
  const original = '# Project rules\n\nKeep tests real.\n';
  const { writeAtomic } = await import('../../src/core/config-file.js');
  await writeAtomic(file, original);
  execFileSync('git', ['add', '-A'], { cwd: project });
  execFileSync(
    'git',
    [
      '-c',
      'user.email=test@example.com',
      '-c',
      'user.name=Test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'initial',
    ],
    { cwd: project },
  );
  const clean = () => execFileSync('git', ['status', '--porcelain'], { cwd: project, encoding: 'utf8' });
  expect(clean().trim()).toBe('');
  const preview = run(['takeover', 'claude', '--project', '--dry-run']);
  expect(preview.impact.some((item: { path: string }) => item.path === file)).toBe(true);
  expect(await readFile(file, 'utf8')).toBe(original);
  run(['takeover', 'claude', '--project']);
  expect((await readFile(file, 'utf8')).startsWith('<!-- MEMUX:START')).toBe(true);
  run(['eject', 'claude', '--project']);
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(clean().trim()).toBe('');
});

it('migrates a version 1 configuration and keeps takeover working', async () => {
  await installHostDirectories(sandbox);
  run(['init']);
  const { writeAtomic } = await import('../../src/core/config-file.js');
  const configPath = join(sandbox.memux, 'config.json');
  const config = JSON.parse(await readFile(configPath, 'utf8')) as {
    version: number;
    limits: Record<string, number>;
    adapters: Record<string, Record<string, unknown>>;
  };
  config.version = 1;
  config.limits = Object.fromEntries(Object.entries(config.limits).filter(([key]) => key !== 'hookMaxLines'));
  config.adapters = Object.fromEntries(
    Object.entries(config.adapters).map(([id, adapter]) => [
      id,
      Object.fromEntries(Object.entries(adapter).filter(([key]) => key !== 'manageProjectFiles')),
    ]),
  );
  await writeAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`);
  const taken = run(['takeover', 'claude']);
  expect(taken.adapters).toEqual(['claude']);
  const migrated = JSON.parse(await readFile(configPath, 'utf8')) as {
    version: number;
    limits: Record<string, number>;
    adapters: Record<string, { manageProjectFiles: boolean }>;
  };
  expect(migrated.version).toBe(2);
  expect(migrated.limits.hookMaxLines).toBe(200);
  expect(migrated.adapters.claude?.manageProjectFiles).toBe(false);
  expect(run(['doctor']).issues.filter((issue: { level: string }) => issue.level === 'error')).toEqual([]);
}, 40000);

it('rejects malformed host configuration before any host mutation', async () => {
  await installHostDirectories(sandbox);
  const { writeAtomic } = await import('../../src/core/config-file.js');
  await writeAtomic(join(sandbox.home, '.claude', 'settings.json'), '{ invalid JSON');
  run(['init']);
  const before = await snapshot(sandbox.home);
  const result = sandbox.run(['takeover', 'claude', '--json']);
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout).ok).toBe(false);
  expect(await snapshot(sandbox.home)).toEqual(before);
});
