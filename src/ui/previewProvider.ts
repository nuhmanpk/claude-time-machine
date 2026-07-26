import * as vscode from 'vscode';
import * as path from 'path';
import type { EventStore } from '../store/eventStore';

export const PREVIEW_SCHEME = 'claude-time-machine';

/**
 * Serves historical file states as read-only virtual documents.
 * URI shape: claude-time-machine:/<basename>?id=<eventId>&side=pre|post
 * Keeping the basename in the path preserves syntax highlighting.
 */
export class PreviewProvider implements vscode.TextDocumentContentProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly store: EventStore) {}

  provideTextDocumentContent(uri: vscode.Uri): string {
    const params = new URLSearchParams(uri.query);
    const event = this.store.byId(params.get('id') ?? '');
    if (!event) return '// Claude Time Machine: event not found.';
    const side = params.get('side') === 'post' ? 'postFile' : 'preFile';
    return (
      event[side] ??
      `// Claude Time Machine: no ${side === 'preFile' ? 'before' : 'after'} snapshot recorded for this edit.\n` +
        '// (File was larger than the snapshot limit, or capture was enabled mid-session.)'
    );
  }

  refresh(uri: vscode.Uri): void {
    this.emitter.fire(uri);
  }
}

export function previewUri(eventId: string, file: string, side: 'pre' | 'post'): vscode.Uri {
  return vscode.Uri.from({
    scheme: PREVIEW_SCHEME,
    path: `/${path.basename(file)}`,
    query: `id=${encodeURIComponent(eventId)}&side=${side}`,
  });
}
