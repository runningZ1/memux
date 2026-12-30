import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createAdapters } from '../adapters/registry.js';
import type { NativeMemoryItem } from '../types/adapter.js';
import type { AdapterId, MemoryScope } from '../types/config.js';
import { pathExists, readJson, withLock, writeJson } from './config-file.js';
import { MemuxError } from './output.js';
import type { MemuxPaths } from './paths.js';
import { resolveProject } from './project-id.js';
import { scan } from './redactor.js';
import { loadConfig, saveMemory } from './store.js';

interface ImportRecord {
  sourceCli: AdapterId;
  originalPath: string;
  scope: MemoryScope;
  topic: string;
  status: 'imported' | 'skipped' | 'planned';
  projectHint?: string;
}

interface ImportLedger {
  version: 1;
  hashes: Record<string, { topicPath: string }>;
}

function contentHash(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n').trim()).digest('hex');
}

function projectLocation(item: NativeMemoryItem, cwd: string, forcedScope?: MemoryScope): string | undefined {
  if (forcedScope || item.scope === 'global') return cwd;
  return item.projectHint && isAbsolute(item.projectHint) ? item.projectHint : undefined;
}

function validateLedger(ledger: ImportLedger): void {
  if (ledger.version !== 1 || typeof ledger.hashes !== 'object' || ledger.hashes === null) {
    throw new MemuxError('CONFIG_PARSE_ERROR', 'Invalid import ledger.');
  }
}

export async function importMemories(
  paths: MemuxPaths,
  cwd: string,
  ids: AdapterId[],
  options: { dryRun?: boolean; scope?: MemoryScope; redact?: boolean; archive?: boolean } = {},
): Promise<{ imported: number; skipped: number; items: ImportRecord[]; warnings: string[] }> {
  const config = await loadConfig(paths);
  const warnings: string[] = [];
  const candidates: {
    item: NativeMemoryItem;
    cwd: string;
    scope: MemoryScope;
    archive?: boolean;
    hash: string;
  }[] = [];
  for (const adapter of createAdapters(paths).filter((entry) => ids.length === 0 || ids.includes(entry.id))) {
    for (const item of await adapter.scanNativeMemories()) {
      const scope = options.scope ?? item.scope;
      const resolvedScope: MemoryScope = scope === 'unassigned' ? 'global' : scope;
      const projectCwd = projectLocation(item, cwd, options.scope);
      const resolvable =
        scope !== 'unassigned' &&
        projectCwd !== undefined &&
        (await pathExists(projectCwd)) &&
        (await stat(projectCwd)).isDirectory();
      if (!resolvable && !options.archive) {
        warnings.push(
          scope === 'unassigned'
            ? `Unassigned memory ${item.originalPath}; review it before importing with an explicit scope.`
            : `Cannot resolve project directory for ${item.originalPath}.`,
        );
        continue;
      }
      if (!resolvable) {
        warnings.push(`Archived memory ${item.originalPath}; its project directory no longer resolves.`);
      }
      if (
        config.redaction.enabled &&
        !options.redact &&
        config.redaction.mode === 'block' &&
        scan(item.content).length
      ) {
        throw new MemuxError('SECRET_DETECTED', `Sensitive information found in ${item.originalPath}`, 3);
      }
      candidates.push({
        item,
        cwd: resolvable && projectCwd ? projectCwd : cwd,
        scope: resolvable ? resolvedScope : 'global',
        ...(resolvable ? {} : { archive: true }),
        hash: contentHash(item.content),
      });
    }
  }
  const processCandidates = async () => {
    const ledgerPath = join(paths.home, 'imports.json');
    const readLedger = async (): Promise<ImportLedger> => {
      const ledger = (await readJson<ImportLedger>(ledgerPath)) ?? { version: 1, hashes: {} };
      validateLedger(ledger);
      return ledger;
    };
    // 同一来源的文件聚合到一个主题，索引只增加一条记录。
    const ledger = await readLedger();
    const items: ImportRecord[] = [];
    const planned = new Set<string>();
    const groups = new Map<
      string,
      {
        cli: AdapterId;
        cwd: string;
        scope: MemoryScope;
        archive: boolean;
        pending: { content: string; originalPath: string; key: string; record: ImportRecord }[];
      }
    >();
    for (const candidate of candidates) {
      const { item, hash, scope } = candidate;
      const archive = candidate.archive === true;
      const topic = `imported-${item.sourceCli}${archive ? '-archive' : ''}`;
      const projectId = scope === 'project' ? resolveProject(candidate.cwd).projectId : '';
      const key = `${scope}:${projectId}:${hash}`;
      const record: ImportRecord = {
        sourceCli: item.sourceCli,
        originalPath: item.originalPath,
        scope,
        topic,
        status: 'planned',
        projectHint: item.projectHint,
      };
      items.push(record);
      const prior = ledger.hashes[key];
      if (planned.has(key) || (prior && (await pathExists(prior.topicPath)))) {
        record.status = 'skipped';
        continue;
      }
      planned.add(key);
      const groupKey = `${scope}:${projectId}:${item.sourceCli}:${archive ? 'archive' : 'live'}`;
      const group = groups.get(groupKey) ?? {
        cli: item.sourceCli,
        cwd: candidate.cwd,
        scope,
        archive,
        pending: [],
      };
      group.pending.push({
        content: item.content.trim(),
        originalPath: item.originalPath,
        key,
        record,
      });
      groups.set(groupKey, group);
    }
    if (!options.dryRun) {
      for (const group of groups.values()) {
        const result = await saveMemory(paths, group.cwd, {
          scope: group.scope,
          topic: `imported-${group.cli}${group.archive ? '-archive' : ''}`,
          summary: group.archive
            ? `Archived ${group.pending.length} ${group.cli} native memory files from unresolved projects`
            : `Imported ${group.pending.length} ${group.cli} native memory files`,
          content: group.pending
            .map((entry) => `## ${entry.originalPath.replaceAll('\\', '/')}\n\n${entry.content}\n`)
            .join('\n'),
          source: group.cli,
          redact: options.redact,
        });
        warnings.push(...result.warnings);
        await withLock(paths.home, async () => {
          const current = await readLedger();
          for (const entry of group.pending) {
            current.hashes[entry.key] = { topicPath: result.topicPath };
          }
          await writeJson(ledgerPath, current);
        });
        for (const entry of group.pending) entry.record.status = 'imported';
      }
    }
    return {
      imported: items.filter((item) => item.status === 'imported').length,
      skipped: items.filter((item) => item.status === 'skipped').length,
      items,
      warnings,
    };
  };
  return options.dryRun ? processCandidates() : withLock(paths.home, processCandidates, '.import-lock');
}

export interface UnimportedNativeMemory {
  cli: AdapterId;
  path: string;
}

export async function unimportedNativeMemories(
  paths: MemuxPaths,
  ids: AdapterId[] = [],
): Promise<UnimportedNativeMemory[]> {
  const ledger = (await readJson<ImportLedger>(join(paths.home, 'imports.json'))) ?? {
    version: 1,
    hashes: {},
  };
  validateLedger(ledger);
  const imported = new Set(Object.keys(ledger.hashes).map((key) => key.slice(key.lastIndexOf(':') + 1)));
  const pending: UnimportedNativeMemory[] = [];
  for (const adapter of createAdapters(paths).filter((entry) => ids.length === 0 || ids.includes(entry.id))) {
    for (const item of await adapter.scanNativeMemories()) {
      if (!imported.has(contentHash(item.content))) {
        pending.push({ cli: adapter.id, path: item.originalPath });
      }
    }
  }
  return pending;
}
