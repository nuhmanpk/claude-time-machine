import * as fs from 'fs';
import * as path from 'path';
import type {
  EditRecord,
  PreRecord,
  PromptRecord,
  RawRecord,
  RevertRecord,
  TimelineEvent,
} from './types';

export const STORE_DIRNAME = '.claude-time-machine';
export const EVENTS_FILENAME = 'events.jsonl';

/**
 * Append-only event log, reduced into per-file timelines.
 *
 * Reduction rules:
 *  - The nearest preceding `prompt` record in the same session is the edit's prompt.
 *  - The nearest preceding `pre` record for the same file is the edit's pre-image.
 *  - A `revert` record marks its target edit as reverted (the edit is never removed).
 */
export class EventStore {
  private events: TimelineEvent[] = [];

  constructor(private readonly workspaceRoot: string) {}

  get eventsPath(): string {
    return path.join(this.workspaceRoot, STORE_DIRNAME, EVENTS_FILENAME);
  }

  get all(): readonly TimelineEvent[] {
    return this.events;
  }

  /** Re-reads the whole log. Cheap enough for MVP volumes; swap for tailing if it grows. */
  load(): void {
    this.events = reduce(readRecords(this.eventsPath));
  }

  forFile(absPath: string): TimelineEvent[] {
    const target = path.resolve(absPath);
    return this.events.filter((e) => path.resolve(e.file) === target);
  }

  byId(id: string): TimelineEvent | undefined {
    return this.events.find((e) => e.id === id);
  }

  appendRevert(event: TimelineEvent, strategy: RevertRecord['strategy']): void {
    const record: RevertRecord = {
      id: `rev_${Math.random().toString(36).slice(2, 10)}`,
      sessionId: event.sessionId,
      transcriptPath: event.transcriptPath,
      timestamp: Date.now(),
      type: 'revert',
      file: event.file,
      targetId: event.id,
      strategy,
    };
    fs.mkdirSync(path.dirname(this.eventsPath), { recursive: true });
    fs.appendFileSync(this.eventsPath, JSON.stringify(record) + '\n', 'utf8');
    this.load();
  }

  /** Writes reasoning back into the log so the transcript is parsed once per edit. */
  cacheReasoning(eventId: string, reasoning: string): void {
    const event = this.byId(eventId);
    if (!event) return;
    event.reasoning = reasoning;
    const cachePath = path.join(this.workspaceRoot, STORE_DIRNAME, 'reasoning.json');
    let cache: Record<string, string> = {};
    try {
      cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    } catch {
      /* first write */
    }
    cache[eventId] = reasoning;
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2), 'utf8');
  }

  readReasoningCache(): Record<string, string> {
    try {
      return JSON.parse(
        fs.readFileSync(path.join(this.workspaceRoot, STORE_DIRNAME, 'reasoning.json'), 'utf8')
      );
    } catch {
      return {};
    }
  }
}

function readRecords(file: string): RawRecord[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: RawRecord[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as RawRecord);
    } catch {
      // A partially-flushed final line is normal while a hook is mid-write.
    }
  }
  return out;
}

function reduce(records: RawRecord[]): TimelineEvent[] {
  const lastPromptBySession = new Map<string, PromptRecord>();
  const lastPreByFile = new Map<string, PreRecord>();
  const reverted = new Set<string>();
  const events: TimelineEvent[] = [];

  for (const record of records) {
    switch (record.type) {
      case 'prompt':
        lastPromptBySession.set(record.sessionId, record);
        break;
      case 'pre':
        lastPreByFile.set(path.resolve(record.file), record);
        break;
      case 'revert':
        reverted.add(record.targetId);
        break;
      case 'edit':
        events.push(toTimelineEvent(record, lastPromptBySession, lastPreByFile));
        break;
    }
  }

  for (const event of events) event.reverted = reverted.has(event.id);
  events.sort((a, b) => a.timestamp - b.timestamp);
  return events;
}

function toTimelineEvent(
  record: EditRecord,
  prompts: Map<string, PromptRecord>,
  pres: Map<string, PreRecord>
): TimelineEvent {
  const pre = pres.get(path.resolve(record.file));
  return {
    id: record.id,
    sessionId: record.sessionId,
    timestamp: record.timestamp,
    file: record.file,
    tool: record.tool,
    prompt: prompts.get(record.sessionId)?.prompt ?? null,
    reasoning: null,
    hunks: record.hunks ?? [],
    preFile: pre?.preFile ?? null,
    postFile: record.postFile ?? null,
    reverted: false,
    transcriptPath: record.transcriptPath,
  };
}
