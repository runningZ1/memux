import { open, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathExists } from '../../core/config-file.js';

// 会话记录首行的 cwd 字段保存真实工作目录，用于还原含连字符的项目编码目录。
export async function sessionProject(
  sessionsDirectory: string,
  encoded: string,
): Promise<string | undefined> {
  if (!(await pathExists(sessionsDirectory))) return undefined;
  const entries = await readdir(sessionsDirectory, { withFileTypes: true });
  const match = entries.find(
    (entry) => entry.isDirectory() && entry.name.toLowerCase() === encoded.toLowerCase(),
  );
  if (!match) return undefined;
  const directory = join(sessionsDirectory, match.name);
  const names = (await readdir(directory)).filter((name) => name.endsWith('.jsonl')).sort();
  for (const name of names) {
    const handle = await open(join(directory, name), 'r');
    try {
      const buffer = Buffer.alloc(131072);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      const end = text.indexOf('\n');
      const line = end === -1 ? text : text.slice(0, end);
      if (!line) continue;
      const entry = JSON.parse(line) as { type?: unknown; cwd?: unknown };
      if (entry.type === 'session' && typeof entry.cwd === 'string' && isAbsolute(entry.cwd)) {
        return entry.cwd;
      }
    } finally {
      await handle.close();
    }
  }
  return undefined;
}
