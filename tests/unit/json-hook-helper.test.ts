import { describe, expect, it } from 'vitest';
import {
  hasAntigravityHook,
  hasSessionStartHook,
  mergeAntigravityHook,
  mergeSessionStartHook,
  removeAntigravityHook,
  removeMemuxHooks,
} from '../../src/adapters/shared/json-hook-helper.js';

// 直接验证纯配置转换输入，文件边界由适配器测试覆盖。
describe('JSON hook merge boundary', () => {
  it('preserves unrelated handlers and removes only the exact managed command', () => {
    const input = {
      description: 'user',
      hooks: {
        SessionStart: [
          {
            hooks: [
              { type: 'command', command: 'memux hook session-start --cli claude' },
              { type: 'command', command: 'memux hook session-start --cli claude --extra' },
              { type: 'command', command: 'user-hook' },
            ],
          },
        ],
        Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'user-stop' }] }],
      },
    };
    const removed = removeMemuxHooks(input, 'claude');
    expect(JSON.stringify(removed)).toContain('user-hook');
    expect(JSON.stringify(removed)).toContain('--extra');
    expect(JSON.stringify(removed)).toContain('user-stop');
    expect(hasSessionStartHook(removed, 'claude')).toBe(false);
    expect(input.hooks.SessionStart[0]?.hooks).toHaveLength(3);
    const merged = mergeSessionStartHook(input, 'claude');
    expect(mergeSessionStartHook(merged, 'claude')).toEqual(merged);
    expect(hasSessionStartHook(merged, 'claude')).toBe(true);
  });

  it('rejects invalid hook objects and disabled hooks', () => {
    expect(() => mergeSessionStartHook({ hooks: [] }, 'claude')).toThrow();
    expect(() => mergeSessionStartHook({ hooks: { SessionStart: 'bad' } }, 'claude')).toThrow();
    expect(() => mergeSessionStartHook({ disableAllHooks: true }, 'claude')).toThrow();
  });

  it('does not create a hooks object when hooks are not requested', () => {
    expect(mergeSessionStartHook({ unrelated: true }, 'claude', false)).toEqual({ unrelated: true });
  });

  it('writes Antigravity provider-keyed SessionStart handlers', () => {
    const input = {
      orca: { Stop: [{ type: 'command', command: 'user-stop', timeout: 5 }] },
    };
    const merged = mergeAntigravityHook(input, 'antigravity');
    expect(merged).toEqual({
      orca: { Stop: [{ type: 'command', command: 'user-stop', timeout: 5 }] },
      memux: {
        SessionStart: [
          {
            type: 'command',
            command: 'memux hook session-start --cli antigravity',
            timeout: 10,
          },
        ],
      },
    });
    expect(hasAntigravityHook(merged, 'antigravity')).toBe(true);
    expect(mergeAntigravityHook(merged, 'antigravity')).toEqual(merged);
    expect(removeAntigravityHook(merged, 'antigravity')).toEqual(input);
    expect(input).toHaveProperty('orca');
  });
});
