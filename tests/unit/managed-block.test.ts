import { describe, expect, it } from 'vitest';
import { injectTop, removeBlock } from '../../src/core/managed-block.js';
import { renderProtocolBlock } from '../../src/templates/protocol-block.js';

const PROTOCOL_BLOCK = renderProtocolBlock();

describe('managed protocol blocks', () => {
  it('injects into empty input and stays byte-identical on repeated injection', () => {
    const initial = injectTop('', PROTOCOL_BLOCK);
    expect(initial).toBe(`${PROTOCOL_BLOCK}\n`);
    expect(injectTop(injectTop(initial, PROTOCOL_BLOCK), PROTOCOL_BLOCK)).toBe(initial);
  });

  it('moves duplicate blocks to the top while preserving user indentation', () => {
    const user = '    Indented user rule\n';
    const input = `\n${user}${PROTOCOL_BLOCK}\n\n${PROTOCOL_BLOCK}\n`;
    const result = injectTop(input, PROTOCOL_BLOCK);
    expect(result).toBe(`${PROTOCOL_BLOCK}\n\n${user}`);
    expect(removeBlock(result)).toBe(user);
  });

  it('preserves CRLF and trailing user whitespace', () => {
    const result = injectTop('\r\n  User rule  \r\n', PROTOCOL_BLOCK);
    expect(result.replaceAll('\r\n', '')).not.toContain('\n');
    expect(removeBlock(result)).toBe('  User rule  \r\n');
  });

  it('fails on incomplete markers without deleting user content', () => {
    expect(() => injectTop('<!-- MEMUX:START version=1 -->\nUser rule', PROTOCOL_BLOCK)).toThrow();
  });

  it('names memux as the only memory store and keys startup on the injected marker', () => {
    expect(PROTOCOL_BLOCK).toContain('memux is the only memory store');
    expect(PROTOCOL_BLOCK).toContain('starts with `# [memux]`');
    expect(PROTOCOL_BLOCK).toContain('run `memux context --brief` before the first task');
    expect(PROTOCOL_BLOCK).not.toContain('unless the session hook already supplied it');
  });
});
