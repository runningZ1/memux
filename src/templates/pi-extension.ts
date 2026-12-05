export const EXTENSION_START = '// MEMUX:MANAGED:START version=1';
export const EXTENSION_END = '// MEMUX:MANAGED:END';

export function renderPiExtension(id: 'pi' | 'omp' = 'pi'): string {
  const promptType = id === 'omp' ? 'string[]' : 'string';
  const merge =
    id === 'omp'
      ? 'if (event.systemPrompt[0] === memory) return;\n      return { systemPrompt: [memory, ...event.systemPrompt] };'
      : "if (event.systemPrompt.startsWith(memory + '\\n\\n')) return;\n      return { systemPrompt: memory + '\\n\\n' + event.systemPrompt };";
  return `${EXTENSION_START}
import { execSync } from 'node:child_process';

interface StartEvent { systemPrompt: ${promptType} }
interface ExtensionContext { cwd: string }
interface ExtensionAPI {
  on(event: 'before_agent_start', handler: (event: StartEvent, ctx: ExtensionContext) => Promise<{ systemPrompt: ${promptType} } | undefined>): void;
}

export default function memuxExtension(pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event, ctx) => {
    try {
      // 固定命令通过宿主 shell 解析，兼容 Windows 的 npm 命令入口。
      const memory = execSync('memux context --brief', {
        cwd: ctx.cwd, encoding: 'utf8', timeout: 3000,
        maxBuffer: 65536, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (!memory) return;
      ${merge}
    } catch (error) {
      // Hook 边界允许失败放行，同时保留诊断信息。
      console.error('[memux] context injection failed:', error);
    }
  });
}
${EXTENSION_END}
`;
}

export function isManagedExtension(text: string): boolean {
  return text.startsWith(`${EXTENSION_START}\n`) && text.trimEnd().endsWith(EXTENSION_END);
}
