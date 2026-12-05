import type { CommandResult } from '../core/output.js';
import type { MemuxPaths } from '../core/paths.js';
import { initStore } from '../core/store.js';

export async function init(paths: MemuxPaths): Promise<CommandResult> {
  const config = await initStore(paths);
  return { data: { home: paths.home, config }, text: `Initialized memux at ${paths.home}` };
}
