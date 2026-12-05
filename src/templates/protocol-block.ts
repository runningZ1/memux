export const PROTOCOL_BLOCK = `<!-- MEMUX:START version=1 -->
## Shared memory
Use memux for persistent memory across coding agents.
At session start run \`memux context --brief\` unless the session hook already supplied it.
Retrieve details with \`memux search "query"\` and read the returned files.
Save durable preferences with \`memux save --scope global --topic preferences --summary "summary" --content "details"\`.
Save project decisions with \`memux save --scope project --topic decisions --summary "summary" --content "details"\`.
Keep project memory scoped to the current working directory. Never save credentials or secrets.
Preserve the user's coding rules below. Route new persistent memories through memux.
<!-- MEMUX:END -->`;

export function renderProtocolBlock(): string {
  return PROTOCOL_BLOCK;
}
