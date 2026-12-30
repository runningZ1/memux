import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeAtomic } from '../../src/core/config-file.js';
import { memoryConflicts } from '../../src/core/memory-conflicts.js';
import { getPaths } from '../../src/core/paths.js';

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

async function workspace() {
  const directory = await mkdtemp(resolve('.work', 'conflicts-'));
  directories.push(directory);
  const paths = getPaths({ HOME: directory, USERPROFILE: directory });
  return { directory, paths };
}

describe('memory conflicts', () => {
  it('reports project memory documents and memory servers', async () => {
    const { directory, paths } = await workspace();
    await writeAtomic(join(directory, 'docs', 'PROJECT_MEMORY.md'), '# Project memory\n');
    await writeAtomic(
      join(paths.claude, 'settings.json'),
      `${JSON.stringify({ mcpServers: { mem0: { url: 'https://example.test/mcp' } } }, null, 2)}\n`,
    );
    await writeAtomic(join(paths.codex, 'config.toml'), '[mcp_servers.memory-bank]\nurl = "x"\n');
    const issues = await memoryConflicts(paths, directory);
    expect(issues.filter((entry) => entry.code === 'MEMUX_W008')).toHaveLength(1);
    expect(issues.filter((entry) => entry.code === 'MEMUX_W009')).toHaveLength(2);
  });

  it('stays silent without other memory entry points', async () => {
    const { directory, paths } = await workspace();
    await mkdir(join(directory, 'docs'), { recursive: true });
    await writeAtomic(join(paths.codex, 'config.toml'), '[mcp_servers.magpie]\nurl = "x"\n');
    expect(await memoryConflicts(paths, directory)).toEqual([]);
  });
});
