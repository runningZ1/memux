export const SKILL_MD = `---
name: memux
description: Read shared coding preferences and project decisions at session start, search prior troubleshooting and architecture knowledge, and save durable knowledge learned during a coding task.
---

# memux

## Read memory

Run \`memux context --brief\` at the beginning of a session. The command resolves the current project and includes global preferences and project memory. Use \`--cwd <path>\` when the session directory differs from the shell directory.

When a task depends on earlier decisions, architecture, or troubleshooting, run \`memux search "<keywords>" --json\`. Open the returned file at its reported line to read the relevant details. Search supports English identifiers and Chinese keywords.

## Save memory

Save durable preferences, verified project decisions, and solutions with enough detail to apply them again. Choose \`global\` for cross-project preferences and \`project\` for repository-specific knowledge.

Run \`memux save --scope project --topic architecture --summary "A concise decision" --content "The decision, rationale, and relevant files"\`. Topics use lowercase kebab-case. Use \`--stdin\` for multiline details and \`--tags a,b\` for searchable tags. Use \`--source\` with the current CLI identifier when known.

A successful save appends topic details and updates the index. Sensitive content blocks writing by default. Remove credentials from the content or use \`--redact\` to replace sensitive values before saving. Store references to credential locations when needed.

## Maintain memory

When a save reports index line warnings, review the affected \`MEMORY.md\` and consolidate its summaries while retaining the linked topic details. Run \`memux prune --days 90 --dry-run\` to list stale or duplicate candidates for review.
`;
