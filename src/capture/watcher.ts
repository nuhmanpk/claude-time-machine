import * as vscode from 'vscode';
import { STORE_DIRNAME, EVENTS_FILENAME } from '../store/eventStore';

/**
 * Watches .claude-time-machine/events.jsonl and fires (debounced) when hooks append.
 * Uses VS Code's watcher rather than fs.watch so it works over remotes.
 */
export class EventWatcher implements vscode.Disposable {
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly emitter = new vscode.EventEmitter<void>();
  private timer: NodeJS.Timeout | undefined;

  readonly onDidChange = this.emitter.event;

  constructor(workspace: vscode.WorkspaceFolder) {
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(workspace, `${STORE_DIRNAME}/${EVENTS_FILENAME}`)
    );
    const bump = () => this.schedule();
    this.watcher.onDidCreate(bump);
    this.watcher.onDidChange(bump);
    this.watcher.onDidDelete(bump);
  }

  /** Hooks append several records per turn; coalesce into one refresh. */
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.emitter.fire(), 250);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.watcher.dispose();
    this.emitter.dispose();
  }
}
