import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { claudeManagedDirectory, getPaths } from '../../src/core/paths.js';

it('respects all user and upstream configuration directory overrides', () => {
  const home = resolve('.work/path-check/home');
  const paths = getPaths({
    HOME: home,
    USERPROFILE: home,
    MEMUX_HOME: resolve('.work/path-check/memux'),
    CLAUDE_CONFIG_DIR: resolve('.work/path-check/claude'),
    CODEX_HOME: resolve('.work/path-check/codex'),
    PI_CODING_AGENT_DIR: resolve('.work/path-check/pi'),
    MEMUX_OMP_DIR: resolve('.work/path-check/omp'),
    MEMUX_ANTIGRAVITY_DIR: resolve('.work/path-check/agy'),
  });
  expect(paths.userHome).toBe(home);
  expect(paths.home).toBe(resolve('.work/path-check/memux'));
  expect(paths.claude).toBe(resolve('.work/path-check/claude'));
  expect(paths.codex).toBe(resolve('.work/path-check/codex'));
  expect(paths.pi).toBe(resolve('.work/path-check/pi'));
  expect(paths.omp).toBe(resolve('.work/path-check/omp'));
  expect(paths.antigravity).toBe(resolve('.work/path-check/agy'));
});

it('expands a home-relative memory directory and rejects ambiguous relative overrides', () => {
  const home = resolve('.work/path-check/home');
  expect(getPaths({ HOME: home, USERPROFILE: home, MEMUX_HOME: '~/.memux' }).home).toBe(
    resolve(home, '.memux'),
  );
  expect(() => getPaths({ HOME: home, USERPROFILE: home, CODEX_HOME: 'relative' })).toThrow('absolute');
});

it('selects the managed Claude policy directory per platform', () => {
  expect(claudeManagedDirectory('win32', { ProgramFiles: 'C:\\Program Files' })).toBe(
    join('C:\\Program Files', 'ClaudeCode'),
  );
  expect(claudeManagedDirectory('darwin')).toBe('/Library/Application Support/ClaudeCode');
  expect(claudeManagedDirectory('linux')).toBe('/etc/claude-code');
});
