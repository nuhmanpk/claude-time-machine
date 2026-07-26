/** Raw records as written by hooks/capture.js into .claude-time-machine/events.jsonl. */
export type RawRecord = PromptRecord | PreRecord | EditRecord | RevertRecord;

export interface RecordBase {
  id: string;
  sessionId: string;
  transcriptPath: string | null;
  timestamp: number;
}

export interface PromptRecord extends RecordBase {
  type: 'prompt';
  prompt: string;
}

export interface PreRecord extends RecordBase {
  type: 'pre';
  tool: string;
  file: string;
  /** Full file contents before the edit, or null if unreadable/too large. */
  preFile: string | null;
}

export interface Hunk {
  /** null for Write-style whole-file replacements (no pre-image in the tool call). */
  oldContent: string | null;
  newContent: string;
}

export interface EditRecord extends RecordBase {
  type: 'edit';
  tool: string;
  file: string;
  hunks: Hunk[];
  /** Full file contents after the edit, or null if unreadable/too large. */
  postFile: string | null;
}

/** Appended by the extension when the user reverts. History stays immutable. */
export interface RevertRecord extends RecordBase {
  type: 'revert';
  file: string;
  /** id of the EditRecord that was undone. */
  targetId: string;
  strategy: 'reverse-hunk' | 'snapshot' | 'manual';
}

/** An edit, correlated with the prompt that triggered it and Claude's reasoning. */
export interface TimelineEvent {
  id: string;
  sessionId: string;
  timestamp: number;
  file: string;
  tool: string;
  prompt: string | null;
  reasoning: string | null;
  hunks: Hunk[];
  preFile: string | null;
  postFile: string | null;
  reverted: boolean;
  transcriptPath: string | null;
}
