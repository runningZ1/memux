import type { MemuxPaths } from '../core/paths.js';
import { PiFamilyBase } from './shared/pi-family-base.js';

export class PiAdapter extends PiFamilyBase {
  readonly id = 'pi';
  readonly displayName = 'Pi Agent';
  protected readonly conflictFile = 'APPEND_SYSTEM.md';
  protected readonly configDir: string;
  protected readonly agentDir: string;

  constructor(paths: MemuxPaths) {
    super();
    this.configDir = paths.pi;
    this.agentDir = paths.pi;
  }
}
