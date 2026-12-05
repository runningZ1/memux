import { describe, expect, it } from 'vitest';
import { protectText, redact, scan } from '../../src/core/redactor.js';

// 下列输入只验证正则的字符集合与长度边界，所有内容均用于纯结构测试。
const structuralCases = [
  ['OPENAI_KEY', `sk-${'a'.repeat(20)}`],
  ['OPENAI_KEY', `sk-proj-${'a'.repeat(20)}`],
  ['ANTHROPIC_KEY', `sk-ant-${'a'.repeat(20)}`],
  ['GITHUB_TOKEN', `ghp_${'a'.repeat(36)}`],
  ['GITHUB_TOKEN', `gho_${'a'.repeat(36)}`],
  ['AWS_ACCESS_KEY', `AKIA${'A'.repeat(16)}`],
  ['GOOGLE_API_KEY', `AIza${'a'.repeat(35)}`],
  ['BEARER_TOKEN', `Bearer ${'a'.repeat(24)}`],
  ['PRIVATE_KEY_BLOCK', ['-----BEGIN ', 'RSA ', 'PRIVATE KEY-----'].join('')],
  ['DB_CONN_URL', ['postgresql', '://', 'x', ':', 'y', '@', 'localhost/database'].join('')],
] as const;

describe('redactor', () => {
  it.each(structuralCases)('detects the structural shape for %s', (type, text) => {
    expect(scan(text)).toEqual([{ type, start: 0, end: text.length }]);
    expect(redact(text)).toBe(`[REDACTED:${type}]`);
    expect(scan(text)).toHaveLength(1);
  });

  it.each([
    'sk-short',
    'sk-ant-short',
    'ghp_short',
    'AKIAEXAMPLE',
    'AIza-short',
    'Bearer short',
    'postgresql://localhost/database',
    'redis://user@localhost',
    'PUBLIC KEY',
    '[REDACTED:OPENAI_KEY]',
    `prefixAKIA${'A'.repeat(16)}`,
    `sk-proj-${'a'.repeat(19)}`,
    `AIza${'a'.repeat(36)}`,
  ])('leaves nonmatching text unchanged', (text) => {
    expect(scan(text)).toEqual([]);
    expect(redact(text)).toBe(text);
  });

  it('blocks without including the sensitive text in the error', () => {
    const text = structuralCases[0][1];
    expect(() => protectText(text, 'block')).toThrow(
      expect.objectContaining({
        code: 'SECRET_DETECTED',
        exitCode: 3,
      }),
    );
    expect(() => protectText(text, 'block')).not.toThrow(text);
    expect(protectText('ordinary text', 'block')).toEqual({ text: 'ordinary text', redacted: false });
  });

  it('replaces entire private-key blocks and overlapping bearer values', () => {
    const block = [
      '-----BEGIN ',
      'PRIVATE KEY-----\n',
      'structure-only\n',
      '-----END ',
      'PRIVATE KEY-----',
    ].join('');
    expect(redact(`before ${block} after`)).toBe('before [REDACTED:PRIVATE_KEY_BLOCK] after');
    expect(redact(`Bearer ${structuralCases[1][1]}`)).toBe('[REDACTED:BEARER_TOKEN]');
    expect(protectText(block, 'redact').redacted).toBe(true);
  });

  it('redacts an incomplete private key through the end of input', () => {
    expect(redact(['-----BEGIN ', 'OPENSSH ', 'PRIVATE KEY-----\nstructure-only'].join(''))).toBe(
      '[REDACTED:PRIVATE_KEY_BLOCK]',
    );
  });

  it('reports stable UTF-16 offsets and handles multiple matches', () => {
    const first = structuralCases[0][1];
    const second = structuralCases[3][1];
    const text = `记忆 😀 ${first}, ${second}`;
    expect(scan(text).map((match) => text.slice(match.start, match.end))).toEqual([first, second]);
    expect(redact(text)).toBe('记忆 😀 [REDACTED:OPENAI_KEY], [REDACTED:GITHUB_TOKEN]');
  });
});
