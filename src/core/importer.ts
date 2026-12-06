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
  options: { dryRun?: boolean; scope?: MemoryScope; redact?: boolean } = {},
): Promise<{ imported: number; skipped: number; items: ImportRecord[]; warnings: string[] }> {
  const config = await loadConfig(paths);
  const warnings: string[] = [];
  const candidates: { item: NativeMemoryItem; cwd: string; scope: MemoryScope; hash: string }[] = [];
  for (const adapter of createAdapters(paths).filter((entry) => ids.length === 0 || ids.includes(entry.id))) {
    for (const item of await adapter.scanNativeMemories()) {
      const scope = options.scope ?? item.scope;
      if (scope === 'unassigned') {
        warnings.push(
          `Unassigned memory ${item.originalPath}; review it before importing with an explicit scope.`,
        );
        continue;
      }
      const projectCwd = projectLocation(item, cwd, options.scope);
      if (!projectCwd || !(await pathExists(projectCwd)) || !(await stat(projectCwd)).isDirectory()) {
        warnings.push(`Cannot resolve project directory for ${item.originalPath}.`);
        continue;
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
        cwd: projectCwd,
        scope,
        hash: contentHash(item.content),
      });
    }
  }
  const processCandidates = async () => {
    const items: ImportRecord[] = [];
    const ledgerPath = join(paths.home, 'imports.json');
    const previewLedger = (await readJson<ImportLedger>(ledgerPath)) ?? { version: 1, hashes: {} };
    validateLedger(previewLedger);
    const planned = new Set<string>();
    for (const candidate of candidates) {
      const { item, hash, scope } = candidate;
      const topic = `import-${hash.slice(0, 12)}`;
      const record: ImportRecord = {
        sourceCli: item.sourceCli,
        originalPath: item.originalPath,
        scope,
        topic,
        status: 'planned',
        projectHint: item.projectHint,
      };
      const key = `${scope}:${scope === 'project' ? resolveProject(candidate.cwd).projectId : ''}:${hash}`;
      const ledger = options.dryRun
        ? previewLedger
        : ((await readJson<ImportLedger>(ledgerPath)) ?? { version: 1, hashes: {} });
      validateLedger(ledger);
      const prior = ledger.hashes[key];
      const destination = join(
        paths.home,
        scope === 'global' ? 'global' : join('projects', resolveProject(candidate.cwd).projectId),
        'topics',
        `${topic}.md`,
      );
      if (
        planned.has(key) ||
        (prior && (await pathExists(prior.topicPath))) ||
        (await pathExists(destination))
      ) {
        record.status = 'skipped';
      } else if (!options.dryRun) {
        const result = await saveMemory(paths, candidate.cwd, {
          scope,
          topic,
          summary: `Imported ${item.sourceCli} memory ${hash.slice(0, 12)}`,
          content: item.content,
          source: item.sourceCli,
          redact: options.redact,
        });
        await withLock(paths.home, async () => {
          const current = (await readJson<ImportLedger>(ledgerPath)) ?? { version: 1, hashes: {} };
          validateLedger(current);
          current.hashes[key] = { topicPath: result.topicPath };
          await writeJson(ledgerPath, current);
        });
        record.status = 'imported';
        warnings.push(...result.warnings);
      }
      planned.add(key);
      items.push(record);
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
