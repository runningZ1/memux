export function renderProtocolBlock(): string {
  return `<!-- MEMUX:START version=2 -->
## Shared memory
memux is the only memory store for this machine. Read it before the first task and write every durable fact to it. Do not write memory to host-native memory, to an MCP memory server, or to project documents such as \`docs/PROJECT_MEMORY.md\`. Move existing facts with \`memux import\` and \`memux save\`.
Memory reaches a session as text that starts with \`# [memux]\`. When the session holds no \`# [memux]\` text, run \`memux context --brief\` before the first task. When it reports no saved memory, answer from the conversation and the repository and state that no memory has been saved.
Retrieve details with \`memux search "query"\` and read the returned files at the reported lines.
Save durable preferences with \`memux save --scope global --topic preferences --summary "summary" --content "details"\`.
Save project decisions with \`memux save --scope project --topic decisions --summary "summary" --content "details"\`.
Keep project memory scoped to the current working directory. Never save credentials or secrets.
Answer with memory facts. Do not describe how the memory systems work or list their rule sets.
Preserve the user's coding rules below.
<!-- MEMUX:END -->`;
}
