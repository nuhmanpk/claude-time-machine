import * as vscode from 'vscode';
import * as path from 'path';
import type { EventStore } from '../store/eventStore';
import type { TimelineEvent } from '../store/types';
import { lineDiff } from './lineDiff';

export interface TimelineActions {
  revert(eventId: string): Promise<void>;
  previewAt(eventId: string): Promise<void>;
  openDiff(eventId: string): Promise<void>;
  exitPreview(): Promise<void>;
  enableCapture(): Promise<void>;
  seedMockData(): Promise<void>;
}

/** Shape sent to the webview. Snapshots are stripped — they can be megabytes. */
interface EventView {
  id: string;
  timestamp: number;
  tool: string;
  prompt: string | null;
  reasoning: string | null;
  reverted: boolean;
  diff: { kind: string; text: string }[];
}

export class TimelinePanel implements vscode.WebviewViewProvider {
  public static readonly viewId = 'claudeTimeMachine.timeline';
  private view: vscode.WebviewView | undefined;
  private activeFile: string | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: EventStore,
    private readonly actions: TimelineActions,
    private readonly captureEnabled: () => boolean
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((msg) => this.onMessage(msg));
    this.refresh(vscode.window.activeTextEditor);
  }

  reveal(): void {
    this.view?.show?.(true);
  }

  refresh(editor: vscode.TextEditor | undefined): void {
    if (editor && editor.document.uri.scheme === 'file') {
      this.activeFile = editor.document.uri.fsPath;
    }
    if (!this.view) return;
    const file = this.activeFile;
    const events = file ? this.store.forFile(file) : [];
    this.view.webview.postMessage({
      type: 'state',
      file: file ? path.basename(file) : null,
      captureEnabled: this.captureEnabled(),
      totalEvents: this.store.all.length,
      events: events.map(toView),
    });
  }

  private async onMessage(msg: { type: string; id?: string }): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.refresh(vscode.window.activeTextEditor);
        return;
      case 'revert':
        if (msg.id) await this.actions.revert(msg.id);
        return;
      case 'preview':
        if (msg.id) await this.actions.previewAt(msg.id);
        return;
      case 'diff':
        if (msg.id) await this.actions.openDiff(msg.id);
        return;
      case 'exitPreview':
        await this.actions.exitPreview();
        return;
      case 'enableCapture':
        await this.actions.enableCapture();
        return;
      case 'seed':
        await this.actions.seedMockData();
        return;
    }
  }

  private html(webview: vscode.Webview): string {
    const asset = (name: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', name));
    const nonce = Math.random().toString(36).slice(2);
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${asset('timeline.css')}" />
<title>Claude Time Machine</title>
</head>
<body>
  <header id="head">
    <span id="file">No file open</span>
    <span id="count"></span>
  </header>

  <div id="empty" class="empty hidden">
    <p id="empty-msg"></p>
    <div class="empty-actions">
      <button data-action="enableCapture">Enable Capture</button>
      <button data-action="seed" class="ghost">Seed demo data</button>
    </div>
  </div>

  <section id="track-wrap">
    <div id="track">
      <div id="rail"></div>
      <div id="dots"></div>
      <div id="playhead"></div>
    </div>
    <div id="scrub-hint">Click a dot to inspect · drag the playhead to scrub history</div>
  </section>

  <section id="card" class="hidden"></section>

<script nonce="${nonce}" src="${asset('timeline.js')}"></script>
</body>
</html>`;
  }
}

function toView(event: TimelineEvent): EventView {
  const diff = event.hunks.flatMap((hunk) => lineDiff(hunk.oldContent ?? '', hunk.newContent));
  return {
    id: event.id,
    timestamp: event.timestamp,
    tool: event.tool,
    prompt: event.prompt,
    reasoning: event.reasoning,
    reverted: event.reverted,
    diff: diff.slice(0, 300),
  };
}
