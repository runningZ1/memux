import type { Stats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createAdapters } from '../adapters/registry.js';
import type { AdapterOptions, CliAdapter, HealthIssue } from '../types/adapter.js';
import { ADAPTER_IDS, type AdapterId, type MemuxConfig } from '../types/config.js';
import {
  type BackupPlan,
  type LifecycleImpact,
  activeBackupIds,
  applyBackupPlans,
  assertSafeParents,
  restoreBackups,
} from './backup.js';
import { readJson, withLock, writeJson } from './config-file.js';
import { MemuxError } from './output.js';
import type { MemuxPaths } from './paths.js';
import { resolveProject } from './project-id.js';
import { type StoredConfig, initStore, loadConfig, registerProject } from './store.js';

export interface TakeoverOptions {
  dryRun?: boolean;
  hooks?: boolean;
  symlink?: boolean;
  project?: boolean;
}
export interface EjectOptions {
  all?: boolean;
  dryRun?: boolean;
  project?: boolean;
}
export interface LifecycleResult {
  dryRun: boolean;
  adapters: AdapterId[];
  impact: LifecycleImpact[];
  warnings: string[];
}
export interface AdapterHealthResult {
  issues: HealthIssue[];
  fixed: AdapterId[];
  impact: LifecycleImpact[];
  warnings: string[];
}

function validateIds(ids: AdapterId[]): AdapterId[] {
  for (const id of ids)
    if (!ADAPTER_IDS.includes(id)) throw new MemuxError('INVALID_ADAPTER', `Unknown adapter: ${id}`, 2);
  return [...new Set(ids)];
}
async function safeMetadata(paths: MemuxPaths): Promise<void> {
  for (const path of [join(paths.home, 'config.json'), join(paths.home, 'backups', 'latest.json')]) {
    await assertSafeParents(path);
    let stat: Stats | undefined;
    try {
      stat = await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (stat && (!stat.isFile() || stat.isSymbolicLink()))
      throw new MemuxError('BACKUP_UNSAFE', `Unsafe lifecycle metadata: ${path}`);
  }
}
function adapterOptions(
  cwd: string,
  config: MemuxConfig | undefined,
  id: AdapterId,
  options: TakeoverOptions,
  projectRoot: string,
): AdapterOptions {
  return {
    cwd,
    installHooks: options.hooks ?? config?.adapters[id].installHooks ?? true,
    suppressNativeMemory: true,
    manageProjectFiles: options.project ?? config?.adapters[id].manageProjectFiles ?? false,
    projectRoot,
    symlinkNativeDir: id === 'claude' && (options.symlink ?? config?.adapters[id].symlinkNativeDir ?? false),
  };
}
async function prepare(
  paths: MemuxPaths,
  cwd: string,
  ids: AdapterId[],
  config: MemuxConfig | undefined,
  options: TakeoverOptions,
): Promise<{ plans: BackupPlan[]; adapters: CliAdapter[]; warnings: string[] }> {
  const requested = validateIds(ids);
  const adapters: CliAdapter[] = [];
  const plans: BackupPlan[] = [];
  const warnings: string[] = [];
  const projectRoot = resolveProject(cwd).projectDirectory;
  for (const adapter of createAdapters(paths)) {
    if (requested.length && !requested.includes(adapter.id)) continue;
    await assertSafeParents(join(paths[adapter.id], 'entry'));
    const detection = await adapter.detect();
    if (!detection.installed && !requested.includes(adapter.id)) continue;
    if (!detection.installed)
      warnings.push(
        `${adapter.displayName} was not detected. Explicitly requested configuration will be created.`,
      );
    const settings = adapterOptions(cwd, config, adapter.id, options, projectRoot);
    plans.push({
      cli: adapter.id,
      changes: await adapter.plan(settings),
      ...(settings.manageProjectFiles ? { projectRoot } : {}),
    });
    adapters.push(adapter);
    const issues = await adapter.checkHealth(settings);
    warnings.push(...issues.filter((issue) => issue.level === 'warn').map((issue) => issue.message));
  }
  return { plans, adapters, warnings };
}

export async function takeover(
  paths: MemuxPaths,
  cwd: string,
  ids: AdapterId[],
  options: TakeoverOptions = {},
): Promise<LifecycleResult> {
  await safeMetadata(paths);
  const existing = await readJson<StoredConfig>(join(paths.home, 'config.json'));
  // 旧版配置由初始化迁移，预检阶段不写文件。
  const config = existing?.version === 2 ? await loadConfig(paths) : undefined;
  const preview = await prepare(paths, cwd, ids, config, options);
  const checked = await applyBackupPlans(paths, preview.plans, { dryRun: true, repair: true });
  if (options.dryRun)
    return {
      dryRun: true,
      adapters: preview.adapters.map((adapter) => adapter.id),
      impact: checked.impact,
      warnings: [...preview.warnings, ...checked.warnings],
    };
  // 初始化与注册项目在事务锁外执行，store 使用相同的锁目录。
  await initStore(paths);
  if (preview.plans.some((plan) => plan.changes.some((change) => change.kind === 'link'))) {
    await registerProject(paths, cwd);
  }
  return withLock(paths.home, async () => {
    await safeMetadata(paths);
    const currentConfig = await loadConfig(paths);
    const prepared = await prepare(paths, cwd, ids, currentConfig, options);
    const nextConfig = structuredClone(currentConfig);
    for (const adapter of prepared.adapters) {
      const settings = adapterOptions(
        cwd,
        currentConfig,
        adapter.id,
        options,
        resolveProject(cwd).projectDirectory,
      );
      nextConfig.adapters[adapter.id] = {
        enabled: true,
        installHooks: settings.installHooks,
        suppressNativeMemory: true,
        manageProjectFiles: settings.manageProjectFiles ?? false,
        ...(adapter.id === 'claude' ? { symlinkNativeDir: settings.symlinkNativeDir } : {}),
      };
    }
    const result = await applyBackupPlans(paths, prepared.plans, {
      repair: true,
      commit: () => writeJson(join(paths.home, 'config.json'), nextConfig),
    });
    return {
      dryRun: false,
      adapters: prepared.adapters.map((adapter) => adapter.id),
      impact: result.impact,
      warnings: [...prepared.warnings, ...result.warnings],
    };
  });
}

export async function eject(
  paths: MemuxPaths,
  _cwd: string,
  ids: AdapterId[],
  options: EjectOptions = {},
): Promise<LifecycleResult> {
  validateIds(ids);
  await safeMetadata(paths);
  const perform = async (): Promise<LifecycleResult> => {
    const config = await loadConfig(paths);
    const activeIds = await activeBackupIds(paths);
    const selected =
      options.all || ids.length === 0
        ? [...new Set([...activeIds, ...ADAPTER_IDS.filter((id) => config.adapters[id].enabled)])]
        : [...new Set(ids)];
    const nextConfig = structuredClone(config);
    if (!options.project) {
      for (const id of selected) nextConfig.adapters[id].enabled = false;
    }
    const result = await restoreBackups(paths, selected, {
      dryRun: options.dryRun,
      projectOnly: options.project,
      commit: () => writeJson(join(paths.home, 'config.json'), nextConfig),
    });
    return { dryRun: options.dryRun ?? false, adapters: selected, ...result };
  };
  if (options.dryRun) return perform();
  // 读取配置失败时不创建锁目录，保证未初始化的退出操作没有副作用。
  await loadConfig(paths);
  return withLock(paths.home, perform);
}

export async function adapterHealth(
  paths: MemuxPaths,
  cwd: string,
  options: { fix?: boolean } = {},
): Promise<AdapterHealthResult> {
  await safeMetadata(paths);
  const config = await loadConfig(paths);
  const issues: HealthIssue[] = [];
  const fixed: AdapterId[] = [];
  const impact: LifecycleImpact[] = [];
  const warnings: string[] = [];
  const repairIds: AdapterId[] = [];
  for (const adapter of createAdapters(paths)) {
    if (!config.adapters[adapter.id].enabled) continue;
    const settings = {
      cwd,
      projectRoot: resolveProject(cwd).projectDirectory,
      ...config.adapters[adapter.id],
    };
    const found = await adapter.checkHealth(settings);
    issues.push(...found);
    if (options.fix && found.some((issue) => issue.level === 'error')) repairIds.push(adapter.id);
  }
  if (repairIds.length) {
    const repaired = await takeover(paths, cwd, repairIds);
    impact.push(...repaired.impact);
    warnings.push(...repaired.warnings);
    issues.length = 0;
    for (const adapter of createAdapters(paths)) {
      if (!config.adapters[adapter.id].enabled) continue;
      const remaining = await adapter.checkHealth({
        cwd,
        projectRoot: resolveProject(cwd).projectDirectory,
        ...config.adapters[adapter.id],
      });
      issues.push(...remaining);
      if (repairIds.includes(adapter.id) && !remaining.some((issue) => issue.level === 'error'))
        fixed.push(adapter.id);
    }
  }
  return { issues, fixed, impact, warnings };
}
