import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import TOML from '@iarna/toml';
import { type Document, parseDocument } from 'yaml';
import { MemuxError } from './output.js';

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function readJson<T = Record<string, unknown>>(path: string): Promise<T | undefined> {
  const content = await readText(path);
  if (content === undefined) return undefined;
  try {
    return JSON.parse(content) as T;
  } catch {
    throw new MemuxError('CONFIG_PARSE_ERROR', `Invalid JSON in ${path}`);
  }
}

export async function readToml(path: string): Promise<TOML.JsonMap | undefined> {
  const content = await readText(path);
  if (content === undefined) return undefined;
  try {
    return TOML.parse(content);
  } catch {
    throw new MemuxError('CONFIG_PARSE_ERROR', `Invalid TOML in ${path}`);
  }
}

export async function readYaml(path: string): Promise<Document | undefined> {
  const content = await readText(path);
  if (content === undefined) return undefined;
  const document = parseDocument(content);
  if (document.errors.length > 0) throw new MemuxError('CONFIG_PARSE_ERROR', `Invalid YAML in ${path}`);
  return document;
}

export async function writeAtomic(path: string, content: string | Buffer, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  let originalMode = mode;
  if (await pathExists(path)) {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new MemuxError('UNSAFE_WRITE', `Expected a regular file at ${path}`);
    }
    originalMode ??= stat.mode & 0o777;
  }
  const temporary = join(dirname(path), `.memux.tmp.${process.pid}.${randomBytes(8).toString('hex')}`);
  const file = await open(temporary, 'wx', originalMode ?? 0o600);
  try {
    try {
      if (originalMode !== undefined) await file.chmod(originalMode);
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function withLock<T>(
  directory: string,
  operation: () => Promise<T>,
  lockName = '.write-lock',
): Promise<T> {
  await mkdir(directory, { recursive: true });
  const lockPath = join(directory, lockName);
  try {
    await mkdir(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new MemuxError('STORE_BUSY', `Another operation holds ${lockPath}. Retry after it completes.`);
    }
    throw error;
  }
  try {
    await access(directory, constants.W_OK);
    return await operation();
  } finally {
    await rm(lockPath, { recursive: true });
  }
}
