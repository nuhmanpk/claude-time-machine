import * as fs from 'fs';
import * as path from 'path';
import type { TimelineEvent } from '../store/types';

/**
 * Pulls Claude's reasoning for an edit out of the session transcript.
 *
 * MVP definition of "reasoning": the last assistant *text* block that precedes the
 * tool_use call which performed the edit. That's the natural-language plan Claude
 * wrote before touching the file. If there's no usable text, fall back to the
 * assistant's thinking block, then to null (the UI then shows prompt only).
 *
 * Transcript format (Claude Code internals — verify per version):
 *   ~/.claude/projects/<slugified-cwd>/<session-id>.jsonl
 *   one JSON object per line, shaped roughly:
 *   { type: "assistant", message: { role, content: [ {type:"text"|"thinking"|"tool_use", ...} ] } }
 */

interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface TranscriptLine {
  type?: string;
  message?: { role?: string; content?: ContentBlock[] | string };
  timestamp?: string;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export function extractReasoning(event: TimelineEvent, maxChars: number): string | null {
  const transcript = resolveTranscript(event);
  if (!transcript) return null;

  const lines = readLines(transcript);
  const editIndex = findEditIndex(lines, event);
  const searchFrom = editIndex >= 0 ? editIndex : lines.length - 1;

  // The tool_use may share a message with the text that explains it; check that
  // message first, then walk backwards through earlier assistant turns.
  for (let i = searchFrom; i >= 0 && i > searchFrom - 30; i--) {
    const blocks = contentBlocks(lines[i]);
    if (!blocks || lines[i].message?.role !== 'assistant') continue;
    const text = firstNonEmpty(blocks, 'text');
    if (text) return truncate(text, maxChars);
  }
  for (let i = searchFrom; i >= 0 && i > searchFrom - 30; i--) {
    const blocks = contentBlocks(lines[i]);
    if (!blocks || lines[i].message?.role !== 'assistant') continue;
    const thinking = firstNonEmpty(blocks, 'thinking');
    if (thinking) return truncate(thinking, maxChars);
  }
  return null;
}

/** Falls back to the conventional transcript path if the hook didn't record one. */
function resolveTranscript(event: TimelineEvent): string | null {
  if (event.transcriptPath && fs.existsSync(event.transcriptPath)) return event.transcriptPath;
  const guess = path.join(
    process.env.HOME || '',
    '.claude',
    'projects',
    slugifyCwd(path.dirname(event.file)),
    `${event.sessionId}.jsonl`
  );
  return fs.existsSync(guess) ? guess : null;
}

/** Claude Code names project dirs by replacing path separators and dots with dashes. */
function slugifyCwd(cwd: string): string {
  return cwd.replace(/[/.]/g, '-');
}

function readLines(file: string): TranscriptLine[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: TranscriptLine[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* skip malformed line */
    }
  }
  return out;
}

/** Locates the tool_use that produced this edit, matching on file path then hunk text. */
function findEditIndex(lines: TranscriptLine[], event: TimelineEvent): number {
  const targetFile = path.resolve(event.file);
  const needle = event.hunks[0]?.newContent ?? null;
  let fallback = -1;

  for (let i = lines.length - 1; i >= 0; i--) {
    const blocks = contentBlocks(lines[i]);
    if (!blocks) continue;
    for (const block of blocks) {
      if (block.type !== 'tool_use' || !block.name || !EDIT_TOOLS.has(block.name)) continue;
      const input = block.input || {};
      const filePath = (input.file_path || input.filePath || input.path) as string | undefined;
      if (!filePath || path.resolve(filePath) !== targetFile) continue;
      if (needle === null) return i;
      if (JSON.stringify(input).includes(needle.slice(0, 200))) return i;
      if (fallback < 0) fallback = i; // same file, different hunk — better than nothing
    }
  }
  return fallback;
}

function contentBlocks(line: TranscriptLine | undefined): ContentBlock[] | null {
  const content = line?.message?.content;
  return Array.isArray(content) ? content : null;
}

function firstNonEmpty(blocks: ContentBlock[], kind: 'text' | 'thinking'): string | null {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.type !== kind) continue;
    const value = (kind === 'text' ? block.text : block.thinking)?.trim();
    // "Done." and friends are not reasoning; make the UI fall back to prompt-only.
    if (value && value.length > 24) return value;
  }
  return null;
}

function truncate(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(0, maxChars).trimEnd() + '…';
}
