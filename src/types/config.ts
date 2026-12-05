export const ADAPTER_IDS = ['claude', 'codex', 'antigravity', 'pi', 'omp'] as const;
export type AdapterId = (typeof ADAPTER_IDS)[number];
export type MemoryScope = 'global' | 'project';
export type Scope = MemoryScope | 'all';

export interface AdapterConfig {
  enabled: boolean;
  installHooks: boolean;
  suppressNativeMemory: boolean;
  manageProjectFiles: boolean;
  symlinkNativeDir?: boolean;
}

export interface MemuxConfig {
  version: 2;
  limits: {
    indexSoftLines: number;
    indexHardLines: number;
    hookMaxChars: number;
    hookMaxLines: number;
  };
  adapters: Record<AdapterId, AdapterConfig>;
  redaction: { enabled: boolean; mode: 'block' | 'redact' };
}

export interface RegistryEntry {
  projectId: string;
  slug: string;
  gitRemote?: string;
  paths: string[];
  lastAccessedAt: string;
}

export interface MemuxRegistry {
  version: 1;
  projects: Record<string, RegistryEntry>;
}

export interface ProjectMeta {
  version: 1;
  projectId: string;
  slug: string;
  gitRemote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BackupFileRecord {
  originalPath: string;
  existed: boolean;
  backupRelPath?: string;
  sha256?: string;
  projectRoot?: string;
}

export interface BackupManifest {
  version: 1;
  cli: AdapterId;
  timestamp: string;
  createdFiles: string[];
  files: BackupFileRecord[];
}

export type LatestBackupMap = Partial<Record<AdapterId, string>>;
