import { MemuxError } from './output.js';

export const SECRET_PATTERNS = {
  PRIVATE_KEY_BLOCK:
    /-----BEGIN ((?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?)-----[\s\S]*?(?:-----END \1-----|$(?![\s\S]))/g,
  DB_CONN_URL: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:/@\s]+:[^@\s]+@[^\s<>"'`]+/gi,
  BEARER_TOKEN: /\bBearer[ \t]+[A-Za-z0-9._~+/-]{24,}=*(?![A-Za-z0-9._~+/=\-])/gi,
  ANTHROPIC_KEY: /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  OPENAI_KEY: /\bsk-(?!ant-)(?:proj-[A-Za-z0-9_-]{20,}|(?!proj-)[A-Za-z0-9_-]{20,})/g,
  GITHUB_TOKEN: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g,
  AWS_ACCESS_KEY: /\bAKIA[0-9A-Z]{16}\b/g,
  GOOGLE_API_KEY: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g,
} as const;

export type SecretType = keyof typeof SECRET_PATTERNS;
export type RedactionMode = 'block' | 'redact';

export interface SecretMatch {
  type: SecretType;
  start: number;
  end: number;
}

const secretTypes = Object.keys(SECRET_PATTERNS) as SecretType[];

export function scan(text: string): SecretMatch[] {
  const matches = secretTypes.flatMap((type) =>
    Array.from(text.matchAll(SECRET_PATTERNS[type]), (match) => ({
      type,
      start: match.index,
      end: match.index + match[0].length,
    })),
  );
  matches.sort((a, b) => a.start - b.start || b.end - a.end);

  // 合并重叠的命中范围，确保替换后不留下敏感内容的任何部分。
  const merged: SecretMatch[] = [];
  for (const match of matches) {
    const previous = merged.at(-1);
    if (previous && match.start < previous.end) {
      previous.end = Math.max(previous.end, match.end);
    } else {
      merged.push(match);
    }
  }
  return merged;
}

export function redact(text: string, matches: readonly SecretMatch[] = scan(text)): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const { type, start, end } of matches) {
    parts.push(text.slice(cursor, start), `[REDACTED:${type}]`);
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}

export function protectText(text: string, mode: RedactionMode): { text: string; redacted: boolean } {
  const matches = scan(text);
  if (matches.length === 0) return { text, redacted: false };
  if (mode === 'block') {
    const types = [...new Set(matches.map(({ type }) => type))].join(', ');
    throw new MemuxError('SECRET_DETECTED', `Sensitive content detected (${types}). Use --redact.`, 3);
  }
  return { text: redact(text, matches), redacted: true };
}
