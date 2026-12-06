import type { AdapterId } from './config.js';

export interface AdapterOptions {
  cwd: string;
  installHooks: boolean;
  suppressNativeMemory: boolean;
  manageProjectFiles?: boolean;
  projectRoot?: string;
  symlinkNativeDir?: boolean;
}

export interface AdapterDetection {
  installed: boolean;
  configDir: string;
  entryFile: string;
  nativeMemoryPaths: string[];
}

export type Change =
  | { kind: 'file'; path: string; content: string | Buffer }
  | { kind: 'link'; path: string; target: string }
  | { kind: 'remove'; path: string };

export interface HealthIssue {
  level: 'info' | 'warn' | 'error';
  code: string;
  message: string;
  fixHint?: string;
}

export interface NativeMemoryItem {
  sourceCli: AdapterId;
  scope: 'global' | 'project' | 'unassigned';
  originalPath: string;
  projectHint?: string;
  content: string;
  mtime: Date;
}

export interface CliAdapter {
  readonly id: AdapterId;
  readonly displayName: string;
  detect(): Promise<AdapterDetection>;
  plan(options: AdapterOptions): Promise<Change[]>;
  checkHealth(options: AdapterOptions): Promise<HealthIssue[]>;
  scanNativeMemories(): Promise<NativeMemoryItem[]>;
}
