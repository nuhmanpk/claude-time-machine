import * as fs from 'fs';
import * as path from 'path';

/**
 * Marker passed as an argument to the hook script so we can find our own entries again
 * regardless of where the extension is installed. An argument (not a shell comment)
 * keeps this working on Windows too; capture.js ignores argv.
 */
const SENTINEL = '--ctm-hook';

interface HookCommand {
  type: 'command';
  command: string;
  timeout?: number;
}
interface HookMatcher {
  matcher?: string;
  hooks: HookCommand[];
}
interface ClaudeSettings {
  hooks?: Record<string, HookMatcher[]>;
  [key: string]: unknown;
}

/** Tools whose calls we snapshot. Keep in sync with EDIT_TOOLS in transcriptReader.ts. */
const EDIT_TOOL_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit';

export function settingsPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, '.claude', 'settings.json');
}

/**
 * Adds the three capture hooks to the project's .claude/settings.json.
 * Idempotent: existing Time Machine entries are replaced, foreign hooks untouched.
 * Returns the path written.
 */
export function installHooks(workspaceRoot: string, captureScript: string): string {
  const file = settingsPath(workspaceRoot);
  const settings = readSettings(file);
  const command = `node "${captureScript}" ${SENTINEL}`;
  const entry = (matcher?: string): HookMatcher => ({
    ...(matcher ? { matcher } : {}),
    hooks: [{ type: 'command', command, timeout: 10 }],
  });

  settings.hooks = stripOurs(settings.hooks);
  push(settings.hooks, 'UserPromptSubmit', entry());
  push(settings.hooks, 'PreToolUse', entry(EDIT_TOOL_MATCHER));
  push(settings.hooks, 'PostToolUse', entry(EDIT_TOOL_MATCHER));

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  return file;
}

/** Removes only the hooks we added. Returns true if anything changed. */
export function uninstallHooks(workspaceRoot: string): boolean {
  const file = settingsPath(workspaceRoot);
  if (!fs.existsSync(file)) return false;
  const settings = readSettings(file);
  const before = JSON.stringify(settings.hooks ?? {});
  settings.hooks = stripOurs(settings.hooks);
  for (const key of Object.keys(settings.hooks)) {
    if (settings.hooks[key].length === 0) delete settings.hooks[key];
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  if (JSON.stringify(settings.hooks ?? {}) === before) return false;
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  return true;
}

export function hooksInstalled(workspaceRoot: string): boolean {
  const settings = readSettings(settingsPath(workspaceRoot));
  return Object.values(settings.hooks ?? {}).some((matchers) =>
    matchers.some((m) => m.hooks?.some((h) => h.command?.includes(SENTINEL)))
  );
}

function readSettings(file: string): ClaudeSettings {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as ClaudeSettings;
  } catch {
    return {};
  }
}

function stripOurs(hooks: ClaudeSettings['hooks']): Record<string, HookMatcher[]> {
  const out: Record<string, HookMatcher[]> = {};
  for (const [event, matchers] of Object.entries(hooks ?? {})) {
    out[event] = (matchers ?? []).filter(
      (m) => !m.hooks?.some((h) => h.command?.includes(SENTINEL))
    );
  }
  return out;
}

function push(hooks: Record<string, HookMatcher[]>, event: string, entry: HookMatcher): void {
  (hooks[event] ??= []).push(entry);
}
