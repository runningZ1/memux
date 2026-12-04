export interface SessionStartInput {
  cwd?: string;
  workspace_dir?: string;
  project_dir?: string;
}

export type SessionStartOutput =
  | { hookSpecificOutput: { hookEventName: 'SessionStart'; additionalContext: string } }
  | { systemMessage: string }
  | Record<string, never>;
