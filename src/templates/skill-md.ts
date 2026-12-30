export const SKILL_MD = `---
name: memux
description: Shared coding memory for coding agent CLIs: read the injected index, search topic files, and save durable facts with the memux command.
---

# memux

The \`## Shared memory\` block in the host instruction file holds the rules. This skill lists the command forms those rules use.

## Read

- \`memux context --brief\` prints the same index the session start hook injects.
- \`memux search "<keywords>" --json\` returns the path and line of matching topic files. Read the file at that line.
- Search accepts English identifiers and Chinese keywords.

## Save

- \`memux save --scope global --topic preferences --summary "summary" --content "details"\` for cross-project preferences.
- \`memux save --scope project --topic decisions --summary "summary" --content "details"\` for repository knowledge.
- Topics use lowercase kebab-case. \`--stdin\` reads multiline details, \`--tags a,b\` adds searchable tags, and \`--source <cli>\` records the calling agent.
- Sensitive content blocks writing by default. Remove the secret or pass \`--redact\` to replace the values.

## Maintain

- A save appends the details to \`topics/<topic>.md\` and adds one index entry to \`MEMORY.md\`.
- When a save reports an index warning, consolidate the summaries in \`MEMORY.md\` and keep the topic details.
- \`memux prune --days 90 --dry-run\` lists stale or duplicate topics for review.
`;
