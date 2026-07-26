#!/usr/bin/env node
/**
 * Claude Time Machine — capture hook.
 *
 * Registered three times in Claude Code settings:
 *   UserPromptSubmit                -> records the prompt
 *   PreToolUse  (Edit|Write|MultiEdit) -> snapshots the file before the edit
 *   PostToolUse (Edit|Write|MultiEdit) -> snapshots the file after, plus the hunk
 *
 * Contract notes (verify against your Claude Code version with `claude --version`
 * and the hooks docs — these are internals and do drift):
 *   - Hook payload arrives as a single JSON object on stdin.
 *   - Common fields: session_id, transcript_path, cwd, hook_event_name.
 *   - UserPromptSubmit adds: prompt
 *   - Pre/PostToolUse add: tool_name, tool_input (+ tool_response on Post)
 *
 * This script must never fail loudly: a crashing hook degrades the Claude Code
 * session. Everything is wrapped, and the exit code is always 0.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const MAX_SNAPSHOT_BYTES = 512 * 1024; // don't archive giant files

function projectDir(payload) {
  return process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd();
}

function storeDir(payload) {
  const dir = path.join(projectDir(payload), '.claude-time-machine');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function append(payload, record) {
  const file = path.join(storeDir(payload), 'events.jsonl');
  fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
}

function readSnapshot(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) return null;
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function id(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Absolute path of the file a tool call touched, or null if it isn't a file edit. */
function targetFile(payload) {
  const input = payload.tool_input || {};
  const raw = input.file_path || input.filePath || input.path;
  if (!raw) return null;
  return path.isAbsolute(raw) ? raw : path.resolve(projectDir(payload), raw);
}

/**
 * The changed hunk(s), normalized across tools.
 * Edit      -> { old_string, new_string }
 * MultiEdit -> { edits: [{ old_string, new_string }] }
 * Write     -> { content }  (no pre-image in the tool call itself)
 */
function hunks(payload) {
  const input = payload.tool_input || {};
  if (Array.isArray(input.edits)) {
    return input.edits.map((e) => ({
      oldContent: e.old_string ?? '',
      newContent: e.new_string ?? '',
    }));
  }
  if (typeof input.old_string === 'string') {
    return [{ oldContent: input.old_string, newContent: input.new_string ?? '' }];
  }
  if (typeof input.content === 'string') {
    return [{ oldContent: null, newContent: input.content }];
  }
  return [];
}

function handle(payload) {
  const base = {
    sessionId: payload.session_id || 'unknown',
    transcriptPath: payload.transcript_path || null,
    timestamp: Date.now(),
  };

  switch (payload.hook_event_name) {
    case 'UserPromptSubmit':
      append(payload, {
        ...base,
        id: id('prm'),
        type: 'prompt',
        prompt: payload.prompt || '',
      });
      return;

    case 'PreToolUse': {
      const file = targetFile(payload);
      if (!file) return;
      append(payload, {
        ...base,
        id: id('pre'),
        type: 'pre',
        tool: payload.tool_name,
        file,
        preFile: readSnapshot(file),
      });
      return;
    }

    case 'PostToolUse': {
      const file = targetFile(payload);
      if (!file) return;
      append(payload, {
        ...base,
        id: id('evt'),
        type: 'edit',
        tool: payload.tool_name,
        file,
        hunks: hunks(payload),
        postFile: readSnapshot(file),
      });
      return;
    }
  }
}

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  try {
    handle(JSON.parse(stdin));
  } catch (err) {
    // Last-resort breadcrumb; never surfaces to the Claude Code session.
    try {
      fs.appendFileSync(
        path.join(os.tmpdir(), 'claude-time-machine-hook.log'),
        `${new Date().toISOString()} ${err && err.stack}\n`,
        'utf8'
      );
    } catch {}
  }
  process.exit(0);
});
