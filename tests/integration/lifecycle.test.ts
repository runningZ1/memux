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
}, 60000);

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
