import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAdapters } from '../../src/adapters/registry.js';
import { pathExists, readJson, readToml, readYaml, writeAtomic } from '../../src/core/config-file.js';
import { getPaths } from '../../src/core/paths.js';
import { renderPiExtension } from '../../src/templates/pi-extension.js';
import type { Change } from '../../src/types/adapter.js';

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

async function workspace() {
  const scratch = resolve('.work', 'adapter-tests');
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'run-'));
  directories.push(directory);
  const paths = getPaths({ HOME: directory, USERPROFILE: directory });
  return {
    directory,
    paths,
    adapters: createAdapters(paths),
    options: { cwd: directory, installHooks: true, suppressNativeMemory: true },
  };
}

async function commit(changes: Change[]): Promise<void> {
  for (const change of changes) {
    if (change.kind === 'file') await writeAtomic(change.path, change.content);
    else if (change.kind === 'remove') await rm(change.path);
    else throw new Error('Links are committed by lifecycle tests.');
  }
}

describe('adapter planning and filesystem boundaries', () => {
  it('plans all five without writes, commits real files, then produces empty plans', async () => {
    const { directory, adapters, options } = await workspace();
    expect(adapters.map((adapter) => adapter.id)).toEqual(['claude', 'codex', 'antigravity', 'pi', 'omp']);
    for (const adapter of adapters) {
      const changes = await adapter.plan(options);
      expect(changes.length).toBeGreaterThan(0);
      expect(await readdir(directory)).toEqual([]);
    }
    for (const adapter of adapters) {
      await commit(await adapter.plan(options));
      expect(await adapter.plan(options)).toEqual([]);
      const health = await adapter.checkHealth(options);
      expect(health.filter((entry) => entry.level === 'error')).toEqual([]);
      expect((await adapter.detect()).installed).toBe(true);
    }
  });

  it('preserves existing entry and configuration state when changing options', async () => {
    const { paths, adapters, options } = await workspace();
    const claude = adapters[0];
    if (!claude) throw new Error('Missing Claude adapter.');
    await commit(await claude.plan(options));
    const entryPath = join(paths.claude, 'CLAUDE.md');
    const entry = await readFile(entryPath, 'utf8');
    const second = await claude.plan({ ...options, installHooks: false });
    await commit(second);
    expect(await readFile(entryPath, 'utf8')).toBe(entry);
    const settings = await readJson<{ autoMemoryEnabled: boolean; hooks: object }>(
      join(paths.claude, 'settings.json'),
    );
    expect(settings?.autoMemoryEnabled).toBe(false);
    expect(settings?.hooks).toEqual({});
    expect(await claude.plan({ ...options, installHooks: false })).toEqual([]);
  });

  it('disables the Codex memories feature when the host enables it', async () => {
    const { paths, adapters, options } = await workspace();
    await writeAtomic(join(paths.codex, 'config.toml'), '[features]\nmemories = true\n');
    const codex = adapters.find((adapter) => adapter.id === 'codex');
    if (!codex) throw new Error('Missing Codex adapter.');
    await commit(await codex.plan(options));
    const config = await readToml(join(paths.codex, 'config.toml'));
    expect(config?.features).toMatchObject({ memories: false });
  });

  it('generates real TOML and YAML documents accepted by their parsers', async () => {
    const { paths, adapters, options } = await workspace();
    for (const adapter of adapters) await commit(await adapter.plan(options));
    const toml = await readToml(join(paths.codex, 'config.toml'));
    expect(toml?.memories).toMatchObject({ generate_memories: false, use_memories: false });
    const yaml = await readYaml(join(paths.omp, 'agent', 'config.yml'));
    expect(yaml?.getIn(['memory', 'backend'])).toBe('off');
    expect(await pathExists(join(paths.omp, 'config.yml'))).toBe(false);
  });

  it('plans opt-in Claude directory links without creating them', async () => {
    const { paths, adapters, options } = await workspace();
    const claude = adapters[0];
    if (!claude) throw new Error('Missing Claude adapter.');
    expect((await claude.plan(options)).some((change) => change.kind === 'link')).toBe(false);
    const changes = await claude.plan({ ...options, symlinkNativeDir: true });
    const link = changes.find((change) => change.kind === 'link');
    expect(link?.path).toContain(join(paths.claude, 'projects'));
    expect(await pathExists(paths.claude)).toBe(false);
  });

  it('scans actual generated files and reports their filesystem timestamps', async () => {
    const { paths, adapters, options } = await workspace();
    const adapter = adapters[3];
    if (!adapter) throw new Error('Missing Pi adapter.');
    await commit(await adapter.plan(options));
    const { scanMemories } = await import('../../src/adapters/shared/files.js');
    const items = await scanMemories('pi', [{ path: paths.pi, scope: 'global' }]);
    const item = items.find((entry) => entry.originalPath.endsWith('AGENTS.md'));
    expect(item?.content).toContain('Shared memory');
    expect(item?.mtime).toBeInstanceOf(Date);
  });

  it('generates the actual prompt representation for each Pi-family host', () => {
    expect(renderPiExtension('pi')).toContain('systemPrompt: string');
    expect(renderPiExtension('omp')).toContain('systemPrompt: string[]');
    expect(renderPiExtension('omp')).toContain('[memory, ...event.systemPrompt]');
  });
});
