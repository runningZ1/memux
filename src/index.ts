export { getPaths, type MemuxPaths } from './core/paths.js';
export { resolveProject, normalizePath, normalizeRemote, type ProjectIdentity } from './core/project-id.js';
export {
  MemuxError,
  emit,
  EXIT_OK,
  EXIT_ERROR,
  EXIT_USAGE,
  EXIT_SECRET_BLOCKED,
  EXIT_HEALTH_FAILED,
} from './core/output.js';
export type { JsonEnvelope, CommandResult } from './core/output.js';
export {
  initStore,
  loadConfig,
  saveMemory,
  readContext,
  memoryStats,
  pruneCandidates,
  indexIssues,
  registerProject,
} from './core/store.js';
export { searchMemory } from './core/search.js';
export { importMemories } from './core/importer.js';
export { takeover, eject, adapterHealth } from './core/lifecycle.js';
export { createAdapters } from './adapters/registry.js';
export { ADAPTER_IDS } from './types/config.js';
export type * from './types/config.js';
export type * from './types/memory.js';
export type * from './types/adapter.js';
export type * from './types/hook.js';
