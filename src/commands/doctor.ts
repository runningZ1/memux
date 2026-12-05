import { adapterHealth } from '../core/lifecycle.js';
import { type CommandResult, MemuxError } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { indexIssues, loadConfig } from '../core/store.js';
import { type CommandOptions, workingDirectory } from './shared.js';

export interface DoctorCommandOptions extends CommandOptions {
  fix?: boolean;
}

export async function doctor(paths: MemuxPaths, options: DoctorCommandOptions): Promise<CommandResult> {
  try {
    await loadConfig(paths);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      data: { issues: [{ code: 'MEMUX_E001', level: 'error', message }], fixed: [] },
      error: new MemuxError('MEMUX_E001', message, 4),
    };
  }
  const health = await adapterHealth(paths, workingDirectory(options), { fix: options.fix });
  const issues = [
    ...health.issues,
    ...(await indexIssues(paths)).map((issue) => ({ ...issue, level: issue.severity })),
  ];
  const failed = issues.some((issue) => issue.level === 'error');
  return {
    data: { ...health, issues },
    text: issues.length
      ? issues.map((issue) => `${issue.level} ${issue.code} ${issue.message}`).join('\n')
      : 'All checks passed.',
    warnings: health.warnings,
    error: failed ? new MemuxError('HEALTH_FAILED', 'memux doctor found errors.', 4) : undefined,
  };
}
