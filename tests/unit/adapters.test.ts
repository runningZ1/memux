import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeProjectDirectory } from '../../src/adapters/claude.js';
import { createAdapters } from '../../src/adapters/registry.js';
import { ANTIGRAVITY_COMMAND, GEMINI_COMMAND } from '../../src/adapters/shared/json-hook-helper.js';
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
    await writeAtomic(entryPath, `用户规则保留在协议块之后\n${await readFile(entryPath, 'utf8')}`);
    const second = await claude.plan({ ...options, installHooks: false });
    await commit(second);
    const entry = await readFile(entryPath, 'utf8');
    expect(entry).toContain('用户规则保留在协议块之后');
    expect(entry).toContain('run `memux context --brief` before the first task');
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

  it('disables OMP autolearn while preserving YAML comments', async () => {
    const { paths, adapters, options } = await workspace();
    const omp = adapters.find((adapter) => adapter.id === 'omp');
    if (!omp) throw new Error('Missing OMP adapter.');
    const path = join(paths.omp, 'agent', 'config.yml');
    await writeAtomic(
      path,
      '# Preserve this comment\nautolearn:\n  enabled: true\nmemory:\n  backend: local\n',
    );
    await commit(await omp.plan(options));
    const text = await readFile(path, 'utf8');
    expect(text).toContain('# Preserve this comment');
    const document = await readYaml(path);
    expect(document?.getIn(['autolearn', 'enabled'])).toBe(false);
    expect(document?.getIn(['memory', 'backend'])).toBe('off');
    expect((await omp.checkHealth(options)).filter((entry) => entry.level === 'error')).toEqual([]);
  });

  it('encodes long Claude project directories with a base-36 hash suffix', () => {
    const long = `C:\\${'projects-'.repeat(30)}final`;
    const encoded = encodeProjectDirectory(long);
    const prefix = long.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200);
    expect(encoded.startsWith(`${prefix}-`)).toBe(true);
    expect(encoded.slice(prefix.length + 1)).toMatch(/^[0-9a-z]+$/);
  });

  it('reports and repairs the Claude forced-enable environment switch', async () => {
    const { paths, adapters, options } = await workspace();
    const claude = adapters[0];
    if (!claude) throw new Error('Missing Claude adapter.');
    const path = join(paths.claude, 'settings.json');
    await writeAtomic(
      path,
      `${JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' } }, null, 2)}\n`,
    );
    const before = await claude.checkHealth(options);
    expect(before.some((entry) => entry.code === 'MEMUX_E007')).toBe(true);
    await commit(await claude.plan(options));
    const settings = await readJson<{ env: Record<string, string>; autoMemoryEnabled: boolean }>(path);
    expect(settings?.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
    expect(settings?.autoMemoryEnabled).toBe(false);
    const after = await claude.checkHealth(options);
    expect(after.some((entry) => entry.code === 'MEMUX_E007')).toBe(false);
  });

  it('warns about Claude directory overrides and managed memory policy', async () => {
    const { directory, paths, adapters, options } = await workspace();
    const claude = adapters[0];
    if (!claude) throw new Error('Missing Claude adapter.');
    await writeAtomic(
      join(paths.claude, 'settings.json'),
      `${JSON.stringify({ autoMemoryDirectory: join(directory, 'custom-memory') }, null, 2)}\n`,
    );
    expect((await claude.checkHealth(options)).some((entry) => entry.code === 'MEMUX_W007')).toBe(true);
    paths.claudeManaged = join(directory, 'managed');
    await writeAtomic(join(paths.claudeManaged, 'CLAUDE.md'), '# Managed\n');
    await writeAtomic(
      join(paths.claudeManaged, 'managed-settings.json'),
      `${JSON.stringify({ autoMemoryEnabled: true }, null, 2)}\n`,
    );
    const issues = await claude.checkHealth(options);
    expect(issues.some((entry) => entry.code === 'MEMUX_I001')).toBe(true);
    expect(issues.some((entry) => entry.code === 'MEMUX_W006')).toBe(true);
  });

  it('scans Gemini project memory through the projects mapping and skips skills', async () => {
    const { directory, paths, adapters } = await workspace();
    const antigravity = adapters.find((adapter) => adapter.id === 'antigravity');
    if (!antigravity) throw new Error('Missing Antigravity adapter.');
    await writeAtomic(
      join(paths.antigravity, 'projects.json'),
      `${JSON.stringify({ projects: { [directory]: 'mapped' } }, null, 2)}\n`,
    );
    await writeAtomic(join(paths.antigravity, 'tmp', 'mapped', 'memory', 'MEMORY.md'), '# Notes\n');
    await writeAtomic(join(paths.antigravity, 'tmp', 'mapped', 'memory', 'skills', 'x.md'), '# Skill\n');
    await writeAtomic(join(paths.antigravity, 'tmp', 'legacy', 'GEMINI.md'), '# Legacy\n');
    const items = await antigravity.scanNativeMemories();
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.originalPath.endsWith('MEMORY.md'))?.projectHint).toBe(directory);
    expect(items.find((item) => item.originalPath.endsWith('GEMINI.md'))?.projectHint).toBeUndefined();
    const detection = await antigravity.detect();
    expect(detection.nativeMemoryPaths).toEqual([join(paths.antigravity, 'tmp', 'mapped', 'memory')]);
  });

  it('warns when Codex writes both memory layouts', async () => {
    const { paths, adapters, options } = await workspace();
    await writeAtomic(join(paths.codex, 'config.toml'), '[memories]\ndual_write = true\n');
    const codex = adapters.find((adapter) => adapter.id === 'codex');
    if (!codex) throw new Error('Missing Codex adapter.');
    await commit(await codex.plan(options));
    expect((await codex.checkHealth(options)).some((entry) => entry.code === 'MEMUX_W005')).toBe(true);
  });

  it('treats Codex hook trust state as metadata instead of inline hooks', async () => {
    const { paths, adapters, options } = await workspace();
    const codex = adapters.find((adapter) => adapter.id === 'codex');
    if (!codex) throw new Error('Missing Codex adapter.');
    await writeAtomic(
      join(paths.codex, 'config.toml'),
      "[hooks.state.'C:/hooks.json:session_start:0:0']\nenabled = true\n",
    );
    await writeAtomic(join(paths.codex, 'hooks.json'), `${JSON.stringify({ hooks: {} }, null, 2)}\n`);
    const hooks = (await codex.plan(options)).find(
      (change) => change.kind === 'file' && change.path === join(paths.codex, 'hooks.json'),
    );
    expect(hooks?.kind).toBe('file');
    if (hooks?.kind === 'file') {
      expect(String(hooks.content)).toContain('memux hook session-start --cli codex');
    }
  });

  it('writes Gemini CLI hooks into settings.json and Antigravity hooks into config/hooks.json', async () => {
    const { paths, adapters, options } = await workspace();
    const antigravity = adapters.find((adapter) => adapter.id === 'antigravity');
    if (!antigravity) throw new Error('Missing Antigravity adapter.');
    await commit(await antigravity.plan(options));
    const settings = await readJson<{
      hooks: { SessionStart: { hooks: { command: string }[] }[] };
    }>(join(paths.antigravity, 'settings.json'));
    expect(settings?.hooks.SessionStart[0]?.hooks[0]?.command).toBe(GEMINI_COMMAND);
    const hooks = await readJson<{ memux: { SessionStart: { command: string }[] } }>(
      join(paths.antigravity, 'config', 'hooks.json'),
    );
    expect(hooks?.memux.SessionStart[0]?.command).toBe(ANTIGRAVITY_COMMAND);
    expect((await antigravity.checkHealth(options)).filter((entry) => entry.level === 'error')).toEqual([]);
  });

  it('injects the protocol into project instruction files when enabled', async () => {
    const { directory, adapters } = await workspace();
    const options = {
      cwd: directory,
      installHooks: true,
      suppressNativeMemory: true,
      manageProjectFiles: true,
      projectRoot: directory,
    };
    const expected = new Map([
      ['claude', 'CLAUDE.md'],
      ['codex', 'AGENTS.md'],
      ['antigravity', 'AGENTS.md'],
      ['pi', 'AGENTS.md'],
      ['omp', 'AGENTS.md'],
    ]);
    for (const adapter of adapters) {
      const changes = await adapter.plan(options);
      const projectChange = changes.find(
        (change) => change.kind === 'file' && change.path === join(directory, expected.get(adapter.id) ?? ''),
      );
      expect(projectChange, adapter.id).toBeDefined();
      if (projectChange?.kind === 'file') {
        expect(String(projectChange.content).startsWith('<!-- MEMUX:START')).toBe(true);
      }
    }
  });

  it('registers the memux skill in every host skills directory', async () => {
    const { paths, adapters, options } = await workspace();
    const expected = new Map([
      ['claude', join(paths.claude, 'skills', 'memux', 'SKILL.md')],
      ['codex', join(paths.codex, 'skills', 'memux', 'SKILL.md')],
      ['antigravity', join(paths.antigravity, 'skills', 'memux', 'SKILL.md')],
      ['pi', join(paths.pi, 'skills', 'memux', 'SKILL.md')],
      ['omp', join(paths.omp, 'agent', 'skills', 'memux', 'SKILL.md')],
    ]);
    for (const adapter of adapters) {
      const skill = (await adapter.plan(options)).find(
        (change) => change.kind === 'file' && change.path === expected.get(adapter.id),
      );
      expect(skill, adapter.id).toBeDefined();
      if (skill?.kind === 'file') expect(String(skill.content)).toContain('name: memux');
    }
    const claude = adapters[0];
    if (!claude) throw new Error('Missing Claude adapter.');
    await commit(await claude.plan(options));
    await rm(expected.get('claude') as string);
    expect((await claude.checkHealth(options)).some((entry) => entry.code === 'MEMUX_E008')).toBe(true);
  });
});
