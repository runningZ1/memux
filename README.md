# memux

Shared local memory for Claude Code, Codex CLI, Google Antigravity, Pi Agent, and OMP.

memux stores global preferences and project knowledge in Markdown, puts a managed routing protocol at the top of each host's instruction file, and injects memory indexes at session startup. It runs as a command-line process and uses local files. Node.js 20 or newer is required.

## Quick start

```sh
git clone https://github.com/runningZ1/memux.git
cd memux
npm install
npm run build
npm link
memux init
memux takeover --dry-run
memux takeover
memux save --scope project --topic architecture --summary "Configuration uses atomic writes" --content "Write a temporary file in the destination directory, then rename it."
memux context --brief
memux search "atomic writes"
```

Run commands from your project directory, or pass `--cwd /absolute/project/path`. `takeover` detects installed hosts from their configuration directories. Pass host IDs to select specific tools.

```sh
memux takeover claude codex
memux doctor
memux status --json
```

Codex may require you to trust the installed hook through `/hooks` on first use.

## Architecture

```mermaid
flowchart TD
  Hosts[Claude Code · Codex CLI · Antigravity · Pi · OMP]
  Hosts --> Instructions[Managed instruction block]
  Hosts --> Startup[Session hook or TypeScript extension]
  Instructions --> CLI[memux CLI and shared skill]
  Startup --> CLI
  CLI --> Global[Global MEMORY.md and topics]
  CLI --> Project[Project MEMORY.md and topics]
  CLI --> Registry[Project registry]
  CLI --> Backups[Per-host original-file snapshots]
```

`MEMORY.md` holds short index entries linking to `topics/*.md`. Topic files contain YAML frontmatter and Markdown details. Global memory is visible across projects. Project memory is selected by a stable project ID derived from the normalized Git origin remote, or the real project path when an origin is unavailable. Git worktrees sharing an origin use the same project memory.

Session injection reads the indexes. Agents can use `memux search` and topic paths to retrieve details, then use `memux save` to update the shared store. The generated `skills/memux/SKILL.md` documents this workflow.

```text
~/.memux/
├── config.json
├── registry.json
├── global/
│   ├── MEMORY.md
│   └── topics/
├── projects/<slug>-<hash8>/
│   ├── meta.json
│   ├── MEMORY.md
│   └── topics/
├── skills/memux/SKILL.md
└── backups/
    ├── latest.json
    └── <timestamp>-<host>/
        ├── manifest.json
        └── files/
```

## Supported hosts

| Host ID | Managed instruction file | Startup integration | Native memory handling |
| --- | --- | --- | --- |
| `claude` | `~/.claude/CLAUDE.md` | `settings.json` SessionStart hook | Sets `autoMemoryEnabled` to `false` and replaces `CLAUDE_CODE_DISABLE_AUTO_MEMORY=0` with `1`. Reports directory overrides, `autoMemoryDirectory`, and managed policy files. Optional `--symlink` redirects the current project's native memory directory. |
| `codex` | `~/.codex/AGENTS.md` | `hooks.json` SessionStart hook | Scans `memories/` and `memories_v2/` on import. Sets `memories.disable_on_external_context`. Warns on `memories.dual_write` and `AGENTS.override.md`. The hook sets `additionalContextLimit` to `0`. |
| `antigravity` | `~/.gemini/AGENTS.md`, or existing `GEMINI.md` | Antigravity `config/hooks.json` and Gemini CLI `settings.json` SessionStart hooks | Scans `tmp/<project>/memory/` through `projects.json`, plus fallback context files. |
| `pi` | `~/.pi/agent/AGENTS.md` | `extensions/memux.ts` | Reports conflicting memory extensions and `APPEND_SYSTEM.md`. Resolves encoded project directories from session records. |
| `omp` | `~/.omp/agent/AGENTS.md` | `extensions/memux.ts` | Sets `~/.omp/agent/config.yml` `memory.backend` to `off` and `autolearn.enabled` to `false`, preserving YAML comments. Resolves encoded project directories from session records. Reports conflicting extensions and `RULES.md`. |

## Commands

Every command supports `--json`, `--brief`, and `--cwd`. Hook output follows the calling host's protocol.

| Command | Behavior |
| --- | --- |
| `init` | Creates the store, default configuration, indexes, and shared skill. Repeated initialization preserves existing content. |
| `takeover [cli...]` | Backs up and manages selected hosts, or all detected hosts. Supports `--dry-run`, `--no-hooks`, `--symlink`, and `--project`. |
| `eject [cli...]` | Restores selected hosts from their original snapshots. Supports `--all`, `--project`, and `--dry-run`. |
| `import [cli...]` | Imports native memory with content-hash deduplication. Supports `--dry-run`, `--scope global\|project`, and `--redact`. |
| `doctor` | Checks initialization, managed blocks, native-memory settings, hooks, links, index limits, and conflicts. `--fix` repairs supported adapter issues. |
| `status` | Shows the selected project ID, adapter state, and memory counts. |
| `context` | Reads global and project indexes. Supports `--scope global\|project\|all`, `--brief`, `--max-chars`, `--max-tokens`, and `--max-lines`. |
| `search <query>` | Searches Chinese and English memory text with weighted BM25 scoring. Supports `--scope` and `--limit` (default 10). |
| `save` | Appends topic details, merges tags, and updates the index. Requires `--scope`, `--topic`, `--summary`, and exactly one of `--content` or `--stdin`. |
| `hook <event> --cli <id>` | Handles `session-start`. `--host antigravity\|gemini` selects the Antigravity or Gemini CLI output format. Internal errors are reported to stderr and return exit code 0. |
| `open` | Prints the current project's memory directory. Use `--scope global` for global memory or `--editor` to open it with `$EDITOR`. |
| `prune` | Lists stale or duplicate topics for review. Supports `--days` (default 90), `--scope`, and `--dry-run`. |

### Save and retrieve memory

```sh
memux save --scope global --topic preferences --summary "Prefer strict TypeScript" --content "Enable strict checking in every TypeScript package." --tags typescript,preferences
printf '%s\n' 'Use atomic file replacement for configuration changes.' | memux save --scope project --topic architecture --summary "Atomic configuration updates" --stdin --source claude
memux context --scope project --brief --max-chars 4000
memux search "configuration" --scope project --limit 5 --json
memux open --scope project
```

Topic names normalize to kebab-case. Summaries are single-line text with a 200-character limit. Repeated normalized index entries for the same topic are deduplicated. Indexes warn above 150 lines, issue a stronger warning above 200 lines, and warn when the index exceeds the 25000-byte Claude Code load limit.

Context output reserves space for project memory when both indexes exceed the shared budget. Empty indexes produce empty text. The default injection budget is 6000 characters and 200 lines, and both limits can be changed in `config.json`.

### Import native history

```sh
memux import claude --dry-run
memux import claude --scope project
memux import --redact
```

Imports scan native memory on demand, detect sensitive content, and record content hashes to avoid repeated imports. Codex rollout summaries in `memories/` and `memories_v2/` use their recorded working directory to select the project. Other Codex records, including aggregate summaries, extension notes, and journals, require an explicit scope. Use `--dry-run` to review routing before writing. Gemini imports read `projects.json`. Pi and OMP imports read session records when an encoded directory does not decode to an existing path. `--scope project` explicitly selects the current project. Native project memories with unresolved project locations produce warnings and are skipped until a destination is supplied.

### Restore original host files

```sh
memux eject claude
memux eject --all
```

Each host has an isolated snapshot containing original bytes and original file-existence records. Eject restores backed-up files, removes files created by takeover, and restores native-directory redirects. Repeated takeover retains the original snapshot. memux memory remains available under its storage directory.

`memux takeover <host> --project` also places the managed protocol block in the project root instruction file. `memux eject <host> --project` restores only those project files; a plain eject restores every managed file. Project files stay byte-identical after restoration.

Host configuration is parsed before mutation. Invalid host configuration stops takeover. Managed file writes use same-directory temporary files and atomic rename.

## Sensitive content

Save and import check sensitive authentication values, access tokens, private-key headers, and credential-bearing database URLs. Detection blocks writing with exit code 3 by default. Pass `--redact` to replace detected values with typed redaction markers before writing.

## JSON output and exit codes

`--json` emits a single JSON line on stdout. Warnings are included in the envelope, and debugging information uses stderr.

```json
{"ok":true,"command":"search","data":[],"warnings":[]}
```

Errors include an `error` object with `code` and `message`. Doctor includes its diagnostic issues in `data` and returns exit code 4 when any remaining issue has error severity.

| Exit code | Meaning |
| --- | --- |
| `0` | Success, or doctor findings limited to warnings and information |
| `1` | Runtime, configuration, or filesystem error |
| `2` | Invalid arguments or missing required options |
| `3` | Sensitive content blocked |
| `4` | Doctor found at least one error |

Claude and Codex hooks emit `hookSpecificOutput.additionalContext`. Antigravity emits `systemMessage`; the Gemini CLI hook emits `hookSpecificOutput.additionalContext`. Empty or failed hooks emit `{}` with exit code 0. Pi and OMP extensions load context through `before_agent_start` and keep host startup available when context loading fails.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MEMUX_HOME` | `~/.memux` | Storage directory |
| `MEMUX_DEBUG` | `0` | Set to `1` for error details on stderr |
| `MEMUX_NO_COLOR` | `0` | Disable terminal color. `NO_COLOR` is also respected. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude configuration directory |
| `CODEX_HOME` | `~/.codex` | Codex configuration directory |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi agent directory |
| `MEMUX_ANTIGRAVITY_DIR` | `~/.gemini` | Antigravity directory |
| `MEMUX_OMP_DIR` | `~/.omp` | OMP directory |
| `EDITOR` | unset | Editor command used by `open --editor` |

Use absolute directory overrides. Windows native-memory redirects use junctions.

## Development

Project instructions live in `AGENTS.md`.

```sh
npm install
npm run typecheck
npm run lint
npm test
npm run build
npm pack --dry-run
```

Functional tests invoke the public CLI using real files under `.work/`, with isolated home, storage, and host configuration directories.

## License

MIT. See [LICENSE](LICENSE).
