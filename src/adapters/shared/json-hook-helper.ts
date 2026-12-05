import { MemuxError } from '../../core/output.js';
import type { AdapterId } from '../../types/config.js';
import { object } from './files.js';

export function hookCommand(id: AdapterId): string {
  return `memux hook session-start --cli ${id}`;
}

function groups(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new TypeError('Hook event must be an array.');
  return value.map((group) => {
    const entry = object(group, 'hook matcher');
    if (!Array.isArray(entry.hooks)) throw new TypeError('Hook matcher must contain a hooks array.');
    for (const handler of entry.hooks) object(handler, 'hook handler');
    return entry;
  });
}

export function removeMemuxHooks(config: Record<string, unknown>, id: AdapterId): Record<string, unknown> {
  const result = structuredClone(config);
  if (result.hooks === undefined) return result;
  const hooks = object(result.hooks, 'hooks');
  for (const [event, value] of Object.entries(hooks)) {
    const remaining = groups(value).flatMap((group) => {
      const handlers = group.hooks as Record<string, unknown>[];
      const filtered = handlers.filter(
        (handler) => !(handler.type === 'command' && handler.command === hookCommand(id)),
      );
      return filtered.length === handlers.length
        ? [group]
        : filtered.length
          ? [{ ...group, hooks: filtered }]
          : [];
    });
    if (remaining.length === 0 && (value as unknown[]).length > 0) delete hooks[event];
    else hooks[event] = remaining;
  }
  return result;
}

export function mergeSessionStartHook(
  config: Record<string, unknown>,
  id: AdapterId,
  install = true,
): Record<string, unknown> {
  if (install && config.disableAllHooks === true) {
    throw new MemuxError('HOOKS_DISABLED', 'Enable host hooks before installing the memux hook.');
  }
  const result = removeMemuxHooks(config, id);
  if (!install) return result;
  const hooks = result.hooks === undefined ? {} : object(result.hooks, 'hooks');
  const current = hooks.SessionStart === undefined ? [] : groups(hooks.SessionStart);
  hooks.SessionStart = [...current, { hooks: [{ type: 'command', command: hookCommand(id) }] }];
  result.hooks = hooks;
  return result;
}

export function hasSessionStartHook(config: Record<string, unknown>, id: AdapterId): boolean {
  const hooks = config.hooks === undefined ? {} : object(config.hooks, 'hooks');
  const entries = hooks.SessionStart === undefined ? [] : groups(hooks.SessionStart);
  return (
    config.disableAllHooks !== true &&
    entries.some(
      (group) =>
        (group.matcher === undefined || group.matcher === '' || group.matcher === '*') &&
        (group.hooks as Record<string, unknown>[]).some(
          (handler) =>
            handler.type === 'command' && handler.command === hookCommand(id) && handler.async !== true,
        ),
    )
  );
}
