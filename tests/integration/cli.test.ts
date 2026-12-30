import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JsonEnvelope } from '../../src/core/output.js';
import { type Sandbox, createSandbox } from './helpers/sandbox.js';

let sandbox: Sandbox;
beforeEach(async () => {
  sandbox = await createSandbox();
});
afterEach(async () => {
  await sandbox.close();
});

function json<T>(args: string[], input?: string, project?: number): JsonEnvelope<T> {
  const result = sandbox.run([...args, '--json'], input, project);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
  const envelope = JSON.parse(result.stdout) as JsonEnvelope<T>;
  expect(envelope.ok).toBe(true);
  expect(envelope.warnings).toBeInstanceOf(Array);
  return envelope;
}

function save(scope: string, topic: string, summary: string, content: string): void {
  json(['save', '--scope', scope, '--topic', topic, '--summary', summary, '--stdin'], content);
}

describe('public memory CLI', () => {
  it('initializes idempotently and exposes version and help', async () => {
    expect(sandbox.run(['--version']).stdout.trim()).toBe('0.1.0');
    expect(sandbox.run(['--help']).stdout).toContain('takeover');
    json(['init']);
    const config = await readFile(join(sandbox.memux, 'config.json'), 'utf8');
    json(['init']);
    expect(await readFile(join(sandbox.memux, 'config.json'), 'utf8')).toBe(config);
    expect(await readFile(join(sandbox.memux, 'skills', 'memux', 'SKILL.md'), 'utf8')).toContain('memux');
    const empty = sandbox.run(['context']).stdout;
    expect(empty.startsWith('# [memux] Memory state')).toBe(true);
    expect(empty).toContain('No memory is saved');
  });

  it('routes global and isolated project memory through public commands', async () => {
    json(['init']);
    save('global', 'Preferences', 'Use strict TypeScript', 'Enable strict TypeScript for every package.');
    save(
      'project',
      'Architecture',
      '项目记忆架构',
      '项目记忆架构使用 Markdown 文件，并通过原子写入保持一致性。',
    );
    const first = json<{ text: string; projectId: string }>(['context', '--brief']);
    expect(first.data?.text).toContain('Use strict TypeScript');
    expect(first.data?.text).toContain('项目记忆架构');
    const second = json<{ text: string; projectId: string }>(['context', '--brief'], undefined, 1);
    expect(second.data?.text).toContain('Use strict TypeScript');
    expect(second.data?.text).not.toContain('项目记忆架构');
    expect(second.data?.projectId).not.toBe(first.data?.projectId);
    const hits = json<{ path: string; score: number }[]>(['search', '记忆架构']);
    expect(hits.data?.length).toBeGreaterThan(0);
    expect(hits.data?.[0]?.score).toBeGreaterThan(0);
    expect(json<{ projectId: string }>(['status']).data?.projectId).toBe(first.data?.projectId);
    const opened = json<{ path: string }>(['open']);
    expect(opened.data?.path).toContain(first.data?.projectId);
    const pruned = json<{ candidates: unknown[] }>(['prune', '--days', '90', '--dry-run']);
    expect(pruned.data?.candidates).toEqual([]);
    const topic = join(sandbox.memux, 'projects', first.data?.projectId ?? '', 'topics', 'architecture.md');
    expect(await readFile(topic, 'utf8')).toContain('Markdown');
  });

  it('honors cwd before or after commands and rejects invalid argument combinations', () => {
    json(['init']);
    const selected = json<{ projectId: string }>(['--cwd', sandbox.projects[1] ?? '', 'status']);
    const direct = json<{ projectId: string }>(['status', '--cwd', sandbox.projects[1] ?? '']);
    expect(selected.data?.projectId).toBe(direct.data?.projectId);
    const required = ['save', '--scope', 'global', '--topic', 'test', '--summary', 'Test'];
    for (const args of [
      required,
      [...required, '--content', 'Text', '--stdin'],
      ['search', 'query', '--limit', '-1'],
      ['context', '--scope', 'invalid'],
      ['takeover', 'invalid'],
    ]) {
      const result = sandbox.run([...args, '--json']);
      expect(result.status, result.stderr).toBe(2);
      const envelope = JSON.parse(result.stdout) as JsonEnvelope;
      expect(envelope.ok).toBe(false);
      expect(envelope.error?.code).toBeTruthy();
      expect(envelope.command).toBe(args[0]);
    }
    const missing = sandbox.run(['--cwd', sandbox.projects[0] ?? '', 'save', '--json']);
    expect(missing.status).toBe(2);
    expect(JSON.parse(missing.stdout).command).toBe('save');
  });

  it('reports uninitialized health and fails open for hook errors', async () => {
    const doctor = sandbox.run(['doctor', '--json']);
    expect(doctor.status).toBe(4);
    expect(JSON.parse(doctor.stdout).data.issues[0].code).toBe('MEMUX_E001');
    for (const args of [
      ['hook', 'session-start', '--cli', 'claude'],
      ['hook', 'invalid', '--cli', 'codex'],
      ['hook', 'session-start', '--cli', 'invalid'],
      ['hook', 'session-start'],
    ]) {
      const result = sandbox.run(args, '{invalid');
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({});
    }
    json(['init']);
    save('global', 'Workflow', 'Use atomic writes', 'Write then rename.');
    for (const cli of ['claude', 'codex', 'antigravity']) {
      const result = sandbox.run(
        ['hook', 'session-start', '--cli', cli],
        `\uFEFF${JSON.stringify({ workspace_dir: sandbox.projects[0] })}`,
      );
      expect(result.status).toBe(0);
      const payload = JSON.parse(result.stdout);
      const text =
        cli === 'antigravity'
          ? payload.inject_steps[0].system_message.system_message
          : payload.hookSpecificOutput.additionalContext;
      expect(text).toContain('Use atomic writes');
      expect(text).toContain(join(sandbox.memux, 'global', 'topics', 'workflow.md').replaceAll('\\', '/'));
    }
    expect(await readdir(join(sandbox.memux, 'global', 'topics'))).toEqual(['workflow.md']);
  });
});
