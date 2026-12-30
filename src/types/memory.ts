import type { AdapterId, MemoryScope, Scope } from './config.js';

export type MemorySource = AdapterId | 'manual';

export interface SaveMemoryInput {
  scope: MemoryScope;
  topic: string;
  summary: string;
  content: string;
  tags?: string[];
  source?: MemorySource;
  redact?: boolean;
}

export interface SaveMemoryResult {
  scope: MemoryScope;
  projectId?: string;
  topic: string;
  summary: string;
  topicPath: string;
  indexPath: string;
  indexLines: number;
  redacted: boolean;
  warnings: string[];
}

export interface ContextOptions {
  scope?: Scope;
  brief?: boolean;
  absoluteTopicPaths?: boolean;
  reportState?: boolean;
  maxChars?: number;
  maxTokens?: number;
  maxLines?: number;
}

export interface ContextResult {
  text: string;
  projectId?: string;
  truncated: boolean;
}

export interface SearchOptions {
  query: string;
  scope?: Scope;
  limit?: number;
}

export interface SearchResult {
  scope: MemoryScope;
  path: string;
  line: number;
  topic: string;
  summary: string;
  score: number;
  snippet: string;
}

export interface ScopeStats {
  indexLines: number;
  topics: number;
  entries: number;
}

export interface MemoryStats {
  projectId: string;
  global: ScopeStats;
  project: ScopeStats;
}

export interface PruneOptions {
  days: number;
  scope?: Scope;
}

export interface PruneCandidate {
  scope: MemoryScope;
  path: string;
  topic: string;
  updatedAt: string;
  reason: 'stale' | 'duplicate';
}

export interface IndexIssue {
  code: 'MEMUX_W001';
  severity: 'warn';
  message: string;
  path: string;
}
