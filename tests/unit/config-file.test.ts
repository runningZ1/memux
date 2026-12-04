import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readJson, readToml, readYaml, withLock, writeAtomic } from '../../src/core/config-file.js';

const directories: string[] = [];
async function directory(): Promise<string> {
  await mkdir('.work', { recursive: true });
  const path = await mkdtemp(resolve('.work/config-'));
  directories.push(path);
  return path;
}

afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

it('reads real JSON, TOML and YAML files and preserves YAML comments', async () => {
  const path = await directory();
  const json = join(path, 'config.json');
  const toml = join(path, 'config.toml');
  const yaml = join(path, 'config.yml');
  await writeAtomic(json, '{"version":1}\r\n');
  await writeAtomic(toml, 'version = 1\n');
  await writeAtomic(yaml, '# User configuration\nmemory:\n  backend: local # Selected backend\n');
  expect(await readJson(json)).toEqual({ version: 1 });
  expect(await readToml(toml)).toEqual({ version: 1 });
  const document = await readYaml(yaml);
  expect(document).toBeDefined();
  document?.setIn(['memory', 'backend'], 'off');
  await writeAtomic(yaml, String(document));
  expect(await readFile(yaml, 'utf8')).toContain('# Selected backend');
  expect(await readFile(yaml, 'utf8')).toContain('# User configuration');
});

it('rejects malformed configurations at their read boundary', async () => {
  const path = await directory();
  await writeAtomic(join(path, 'invalid.json'), '{');
  await expect(readJson(join(path, 'invalid.json'))).rejects.toMatchObject({ code: 'CONFIG_PARSE_ERROR' });
});

it('excludes concurrent writers and releases its lock', async () => {
  const path = await directory();
  await withLock(path, async () => {
    await expect(withLock(path, async () => 'blocked')).rejects.toMatchObject({ code: 'STORE_BUSY' });
  });
  await expect(withLock(path, async () => 'available')).resolves.toBe('available');
});
