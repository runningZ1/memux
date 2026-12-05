import { MemuxError } from './output.js';

export const BLOCK_START = '<!-- MEMUX:START';
export const BLOCK_END = '<!-- MEMUX:END -->';
const BLOCK = /<!-- MEMUX:START(?:\s+version=\d+)? -->[\s\S]*?<!-- MEMUX:END -->(?:\r?\n)*/g;

export function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function strip(text: string): string {
  const rest = text.replace(BLOCK, '');
  if (rest.includes(BLOCK_START) || rest.includes(BLOCK_END)) {
    throw new MemuxError('INVALID_MANAGED_BLOCK', 'Incomplete or unsupported MEMUX block markers.');
  }
  return rest;
}

export function removeBlock(text: string): string {
  return strip(text).replace(/^(?:[\t ]*\r?\n)+/, '');
}

export function injectTop(text: string, block: string): string {
  const eol = detectEol(text);
  const rest = removeBlock(text);
  const normalized = block.trim().replace(/\r?\n/g, eol);
  if (!normalized.startsWith(BLOCK_START) || !normalized.endsWith(BLOCK_END)) {
    throw new MemuxError('INVALID_MANAGED_BLOCK', 'Protocol template requires MEMUX boundary markers.');
  }
  return rest ? `${normalized}${eol}${eol}${rest}` : `${normalized}${eol}`;
}

export function hasManagedBlock(text: string): boolean {
  return [...text.matchAll(BLOCK)].length > 0;
}

export function isManagedBlockAtTop(text: string): boolean {
  return text.startsWith(BLOCK_START) && [...text.matchAll(BLOCK)].length === 1;
}
