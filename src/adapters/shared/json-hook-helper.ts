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
  handlerExtras: Record<string, unknown> = {},
): Record<string, unknown> {
  if (install && config.disableAllHooks === true) {
    throw new MemuxError('HOOKS_DISABLED', 'Enable host hooks before installing the memux hook.');
  }
  const result = removeMemuxHooks(config, id);
  if (!install) return result;
  const hooks = result.hooks === undefined ? {} : object(result.hooks, 'hooks');
  const current = hooks.SessionStart === undefined ? [] : groups(hooks.SessionStart);
  hooks.SessionStart = [
    ...current,
    { hooks: [{ type: 'command', command: hookCommand(id), ...handlerExtras }] },
  ];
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

// Antigravity 的 hooks.json 以 hook provider 名称为键，事件下直接放 handler 列表。
const ANTIGRAVITY_PROVIDER = 'memux';
export const ANTIGRAVITY_COMMAND = 'memux hook session-start --cli antigravity --host antigravity';
export const GEMINI_COMMAND = 'memux hook session-start --cli antigravity --host gemini';
const LEGACY_ANTIGRAVITY_COMMAND = 'memux hook session-start --cli antigravity';

function antigravityHandlers(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new TypeError('Antigravity hook event must be an array.');
  return value.map((handler) => object(handler, 'Antigravity hook handler'));
}

export function removeAntigravityHook(
  config: Record<string, unknown>,
  id: AdapterId,
): Record<string, unknown> {
  const result = structuredClone(config);
  const provider = result[ANTIGRAVITY_PROVIDER];
  if (provider === undefined) return result;
  const providerConfig = object(provider, 'Antigravity hook provider');
  if (providerConfig.SessionStart === undefined) return result;
  const remaining = antigravityHandlers(providerConfig.SessionStart).filter(
    (handler) =>
      !(
        handler.type === 'command' &&
        (handler.command === ANTIGRAVITY_COMMAND || handler.command === LEGACY_ANTIGRAVITY_COMMAND)
      ),
  );
  const nextProvider: Record<string, unknown> = {};
  for (const [event, handlers] of Object.entries(providerConfig)) {
    if (event !== 'SessionStart') nextProvider[event] = handlers;
  }
  if (remaining.length > 0) nextProvider.SessionStart = remaining;
  if (Object.keys(nextProvider).length === 0) delete result[ANTIGRAVITY_PROVIDER];
  else result[ANTIGRAVITY_PROVIDER] = nextProvider;
  return result;
}

export function mergeAntigravityHook(
  config: Record<string, unknown>,
  id: AdapterId,
  install = true,
): Record<string, unknown> {
  if (install && config.disableAllHooks === true) {
    throw new MemuxError('HOOKS_DISABLED', 'Enable host hooks before installing the memux hook.');
  }
  const result = removeAntigravityHook(config, id);
  if (!install) return result;
  const provider =
    result[ANTIGRAVITY_PROVIDER] === undefined
      ? {}
      : object(result[ANTIGRAVITY_PROVIDER], 'Antigravity hook provider');
  const current = provider.SessionStart === undefined ? [] : antigravityHandlers(provider.SessionStart);
  provider.SessionStart = [...current, { type: 'command', command: ANTIGRAVITY_COMMAND, timeout: 10 }];
  result[ANTIGRAVITY_PROVIDER] = provider;
  return result;
}

export function hasAntigravityHook(config: Record<string, unknown>, id: AdapterId): boolean {
  const provider = config[ANTIGRAVITY_PROVIDER];
  if (config.disableAllHooks === true || provider === undefined) return false;
  const providerConfig = object(provider, 'Antigravity hook provider');
  if (providerConfig.SessionStart === undefined) return false;
  return antigravityHandlers(providerConfig.SessionStart).some(
    (handler) =>
      handler.type === 'command' &&
      (handler.command === ANTIGRAVITY_COMMAND || handler.command === LEGACY_ANTIGRAVITY_COMMAND),
  );
}

// Gemini CLI 的 hooks 位于 settings.json，事件下是 matcher 组，组内再放 handler 列表。
function geminiGroups(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new TypeError('Gemini hook event must be an array.');
  return value.map((group) => {
    const entry = object(group, 'Gemini hook matcher');
    if (!Array.isArray(entry.hooks)) throw new TypeError('Gemini hook matcher must contain a hooks array.');
    for (const handler of entry.hooks) object(handler, 'Gemini hook handler');
    return entry;
  });
}

export function removeGeminiHook(config: Record<string, unknown>): Record<string, unknown> {
  const result = structuredClone(config);
  if (result.hooks === undefined) return result;
  const hooks = object(result.hooks, 'hooks');
  if (hooks.SessionStart === undefined) return result;
  const remaining = geminiGroups(hooks.SessionStart).flatMap((group) => {
    const handlers = group.hooks as Record<string, unknown>[];
    const filtered = handlers.filter(
      (handler) => !(handler.type === 'command' && handler.command === GEMINI_COMMAND),
    );
    return filtered.length === handlers.length
      ? [group]
      : filtered.length
        ? [{ ...group, hooks: filtered }]
        : [];
  });
  const nextHooks = Object.fromEntries(Object.entries(hooks).filter(([event]) => event !== 'SessionStart'));
  if (remaining.length > 0) nextHooks.SessionStart = remaining;
  if (Object.keys(nextHooks).length === 0) {
    return Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'hooks'));
  }
  return { ...result, hooks: nextHooks };
}

export function mergeGeminiHook(config: Record<string, unknown>, install = true): Record<string, unknown> {
  const result = removeGeminiHook(config);
  if (!install) return result;
  const hooks = result.hooks === undefined ? {} : object(result.hooks, 'hooks');
  const current = hooks.SessionStart === undefined ? [] : geminiGroups(hooks.SessionStart);
  hooks.SessionStart = [
    ...current,
    { hooks: [{ name: 'memux', type: 'command', command: GEMINI_COMMAND, timeout: 10000 }] },
  ];
  result.hooks = hooks;
  return result;
}

export function hasGeminiHook(config: Record<string, unknown>): boolean {
  const hooks = config.hooks === undefined ? {} : object(config.hooks, 'hooks');
  const entries = hooks.SessionStart === undefined ? [] : geminiGroups(hooks.SessionStart);
  return entries.some((group) =>
    (group.hooks as Record<string, unknown>[]).some(
      (handler) => handler.type === 'command' && handler.command === GEMINI_COMMAND,
    ),
  );
}
