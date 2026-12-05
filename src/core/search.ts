import type { SearchOptions, SearchResult } from '../types/memory.js';
import { MemuxError } from './output.js';
import type { MemuxPaths } from './paths.js';
import { type MemoryFile, readMemoryFiles } from './store.js';

export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.toLowerCase().matchAll(/[a-z0-9_.-]+|[一-鿿]+/g)) {
    const word = match[0];
    if (/^[一-鿿]/.test(word) && word.length > 1) {
      for (let index = 0; index < word.length - 1; index++) tokens.push(word.slice(index, index + 2));
    } else tokens.push(word);
  }
  return tokens;
}

interface SearchDocument {
  file: MemoryFile;
  title: string;
  body: string;
  line: number;
  frequencies: Map<string, number>;
  length: number;
}

function makeDocument(file: MemoryFile, title: string, body: string, line: number): SearchDocument {
  const frequencies = new Map<string, number>();
  const tags = file.data.tags;
  const fields: [string, number][] = [
    [title, 3],
    [
      [
        file.topic,
        ...(Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : []),
      ].join(' '),
      2,
    ],
    [body, 1],
  ];
  let length = 0;
  for (const [text, weight] of fields) {
    const tokens = tokenize(text);
    length += tokens.length;
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + weight);
  }
  return { file, title, body, line, frequencies, length: Math.max(1, length) };
}

function documentsForFile(file: MemoryFile): SearchDocument[] {
  const lines = file.body.split(/\r?\n/);
  if (file.topic === 'MEMORY') {
    return lines.flatMap((line, index) =>
      /^\s*[-*+]\s+/.test(line)
        ? [makeDocument(file, line.replace(/^\s*[-*+]\s+/, ''), '', file.bodyLine + index)]
        : [],
    );
  }
  const documents: SearchDocument[] = [];
  let title = file.topic;
  let body: string[] = [];
  let line = file.bodyLine;
  let fence: string | undefined;
  for (const [index, text] of lines.entries()) {
    const delimiter = /^\s{0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
    }
    if (!fence && /^##\s+/.test(text)) {
      if (body.join('\n').trim()) documents.push(makeDocument(file, title, body.join('\n'), line));
      title = text.replace(/^##\s+/, '');
      body = [];
      line = file.bodyLine + index;
    } else body.push(text);
  }
  if (body.join('\n').trim() || title !== file.topic)
    documents.push(makeDocument(file, title, body.join('\n'), line));
  return documents;
}

function snippet(document: SearchDocument, terms: readonly string[]): string {
  const text = `${document.title}\n${document.body}`.trim();
  const lower = text.toLowerCase();
  const positions = terms.map((term) => lower.indexOf(term)).filter((position) => position >= 0);
  const center = positions.length ? Math.min(...positions) : 0;
  const start = Math.max(0, center - 120);
  const end = Math.min(text.length, center + 120 + Math.max(...terms.map((term) => term.length), 1));
  const excerpt = text.slice(start, end);
  const pattern = terms
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .sort((a, b) => b.length - a.length)
    .join('|');
  return `${start ? '…' : ''}${excerpt.replace(new RegExp(pattern, 'gi'), (match) => `**${match}**`)}${end < text.length ? '…' : ''}`;
}

export async function searchMemory(
  paths: MemuxPaths,
  cwd: string,
  options: SearchOptions,
): Promise<SearchResult[]> {
  const limit = options.limit ?? 10;
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new MemuxError('INVALID_LIMIT', 'Limit must be a positive integer.', 2);
  const terms = [...new Set(tokenize(options.query))];
  if (terms.length === 0) return [];
  const documents = (await readMemoryFiles(paths, cwd, options.scope)).flatMap(documentsForFile);
  if (documents.length === 0) return [];
  const averageLength = documents.reduce((total, document) => total + document.length, 0) / documents.length;
  const documentFrequencies = new Map(
    terms.map((term) => [term, documents.filter((document) => document.frequencies.has(term)).length]),
  );
  return documents
    .map((document) => {
      let score = 0;
      for (const term of terms) {
        const frequency = document.frequencies.get(term) ?? 0;
        const count = documentFrequencies.get(term) ?? 0;
        const idf = Math.log(1 + (documents.length - count + 0.5) / (count + 0.5));
        score +=
          (idf * frequency * 2.2) / (frequency + 1.2 * (0.25 + (0.75 * document.length) / averageLength));
      }
      return {
        scope: document.file.scope,
        path: document.file.path,
        line: document.line,
        topic: document.file.topic,
        summary: document.title,
        score,
        snippet: snippet(document, terms),
      };
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line)
    .slice(0, limit);
}
