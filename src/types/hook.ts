export interface SessionStartInput {
  cwd?: string;
  workspace_dir?: string;
  project_dir?: string;
}

export type SessionStartOutput =
  | { hookSpecificOutput: { hookEventName: 'SessionStart'; additionalContext: string } }
  | { inject_steps: { system_message: { system_message: string } }[] }
  | Record<string, never>;
