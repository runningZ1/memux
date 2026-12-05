import { join } from 'node:path';
import { Document } from 'yaml';
import { readText, readYaml } from '../core/config-file.js';
import type { MemuxPaths } from '../core/paths.js';
import type { AdapterOptions, Change, HealthIssue } from '../types/adapter.js';
import { assertOwnedPath, issue, object, planFile } from './shared/files.js';
import { PiFamilyBase } from './shared/pi-family-base.js';

export class OmpAdapter extends PiFamilyBase {
  readonly id = 'omp';
  readonly displayName = 'Oh My Pi';
  protected readonly conflictFile = 'RULES.md';
  protected readonly configDir: string;
  protected readonly agentDir: string;

  constructor(paths: MemuxPaths) {
    super();
    this.configDir = paths.omp;
    this.agentDir = join(paths.omp, 'agent');
  }

  async plan(options: AdapterOptions): Promise<Change[]> {
    const path = join(this.agentDir, 'config.yml');
    await assertOwnedPath(path, this.configDir);
    const document = (await readYaml(path)) ?? new Document({});
    if (document.contents !== null) object(document.toJS(), path);
    const changes = await super.plan(options);
    let dirty = false;
    if (options.suppressNativeMemory) {
      if (document.getIn(['memory', 'backend']) !== 'off') {
        const value = document.get('memory');
        if (value !== undefined) object(document.toJS().memory, 'OMP memory');
        document.setIn(['memory', 'backend'], 'off');
        dirty = true;
      }
      if (document.getIn(['autolearn', 'enabled']) === true) {
        const value = document.get('autolearn');
        if (value !== undefined) object(document.toJS().autolearn, 'OMP autolearn');
        document.setIn(['autolearn', 'enabled'], false);
        dirty = true;
      }
    }
    if (dirty) {
      const original = (await readText(path)) ?? '';
      changes.push(
        ...(await planFile(
          path,
          document.toString().replace(/\r?\n/g, original.includes('\r\n') ? '\r\n' : '\n'),
          this.configDir,
        )),
      );
    }
    return changes;
  }

  async checkHealth(options: AdapterOptions): Promise<HealthIssue[]> {
    const issues = await super.checkHealth(options);
    const document = await readYaml(join(this.agentDir, 'config.yml'));
    if (options.suppressNativeMemory && document?.getIn(['memory', 'backend']) !== 'off') {
      issues.push(issue('MEMUX_E004', 'OMP memory.backend must be off.'));
    }
    if (options.suppressNativeMemory && document?.getIn(['autolearn', 'enabled']) === true) {
      issues.push(issue('MEMUX_E004', 'OMP autolearn.enabled must be false.'));
    }
    if (document?.get('enableExtensions') === false && options.installHooks) {
      issues.push(
        issue('MEMUX_E005', 'OMP extension discovery is disabled.', 'Enable extension discovery in OMP.'),
      );
    }
    return issues;
  }
}
