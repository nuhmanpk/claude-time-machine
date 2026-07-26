import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { EventWatcher } from './capture/watcher';
import { extractReasoning } from './capture/transcriptReader';
import { hooksInstalled, installHooks, settingsPath, uninstallHooks } from './hooks/install';
import { seedMockData } from './mock/seed';
import { computeRevert } from './revert/reversePatch';
import { EventStore } from './store/eventStore';
import type { TimelineEvent } from './store/types';
import { GutterDecorations } from './ui/gutterDecorations';
import { PREVIEW_SCHEME, PreviewProvider, previewUri } from './ui/previewProvider';
import { TimelinePanel } from './ui/timelinePanel';

export function activate(context: vscode.ExtensionContext): void {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    // Nothing to time-travel through without a workspace; commands stay unregistered.
    return;
  }
  const root = folder.uri.fsPath;
  const store = new EventStore(root);
  const preview = new PreviewProvider(store);
  const gutter = new GutterDecorations(
    store,
    vscode.Uri.joinPath(context.extensionUri, 'media', 'gutter-claude.svg')
  );

  const reload = () => {
    store.load();
    hydrateReasoning(store);
    panel.refresh(vscode.window.activeTextEditor);
    gutter.refresh(vscode.window.activeTextEditor);
  };

  const panel = new TimelinePanel(context.extensionUri, store, {
    revert: (id) => revertEvent(store, id),
    previewAt: (id) => openPreview(store, id),
    openDiff: (id) => openBeforeAfter(store, id),
    exitPreview: closePreviews,
    enableCapture: () => enableCapture(context, root, reload),
    seedMockData: async () => {
      const { demoFile } = seedMockData(root);
      reload();
      const doc = await vscode.workspace.openTextDocument(demoFile);
      await vscode.window.showTextDocument(doc);
      panel.reveal();
    },
  }, () => hooksInstalled(root));

  const watcher = new EventWatcher(folder);

  context.subscriptions.push(
    watcher,
    gutter,
    watcher.onDidChange(reload),
    vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, preview),
    vscode.window.registerWebviewViewProvider(TimelinePanel.viewId, panel, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      panel.refresh(editor);
      gutter.refresh(editor);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === vscode.window.activeTextEditor?.document) {
        gutter.refresh(vscode.window.activeTextEditor);
      }
    }),
    vscode.commands.registerCommand('claudeTimeMachine.showTimeline', async () => {
      await vscode.commands.executeCommand('claudeTimeMachine.timeline.focus');
      panel.reveal();
    }),
    vscode.commands.registerCommand('claudeTimeMachine.enableCapture', () =>
      enableCapture(context, root, reload)
    ),
    vscode.commands.registerCommand('claudeTimeMachine.disableCapture', async () => {
      const changed = uninstallHooks(root);
      reload();
      vscode.window.showInformationMessage(
        changed ? 'Time Machine capture hooks removed.' : 'No Time Machine hooks were installed.'
      );
    }),
    vscode.commands.registerCommand('claudeTimeMachine.seedMockData', async () => {
      const { demoFile } = seedMockData(root);
      reload();
      const doc = await vscode.workspace.openTextDocument(demoFile);
      await vscode.window.showTextDocument(doc);
    }),
    vscode.commands.registerCommand('claudeTimeMachine.exitPreview', closePreviews),
    vscode.commands.registerCommand('claudeTimeMachine.revertEvent', (id: string) =>
      revertEvent(store, id)
    )
  );

  reload();
}

export function deactivate(): void {
  /* nothing to flush — the log is append-only on disk */
}

/** Fills in reasoning from cache, parsing the transcript only for uncached edits. */
function hydrateReasoning(store: EventStore): void {
  const cache = store.readReasoningCache();
  const maxChars = vscode.workspace
    .getConfiguration('claudeTimeMachine')
    .get<number>('reasoningMaxChars', 1200);

  for (const event of store.all) {
    if (cache[event.id]) {
      event.reasoning = cache[event.id];
      continue;
    }
    const reasoning = extractReasoning(event, maxChars);
    if (reasoning) store.cacheReasoning(event.id, reasoning);
  }
}

async function enableCapture(
  context: vscode.ExtensionContext,
  root: string,
  reload: () => void
): Promise<void> {
  const script = path.join(context.extensionPath, 'hooks', 'capture.js');
  const target = settingsPath(root);
  const choice = await vscode.window.showWarningMessage(
    'Install Claude Time Machine capture hooks?',
    {
      modal: true,
      detail:
        `This edits ${target}, adding UserPromptSubmit, PreToolUse and PostToolUse hooks that run:\n\n` +
        `  node "${script}"\n\n` +
        'The hook records your prompts and every Claude edit (including full file snapshots) ' +
        'into .claude-time-machine/ inside this workspace. Nothing leaves your machine. ' +
        'Existing hooks in that file are preserved. Restart any running Claude Code session ' +
        'afterwards so it picks up the new settings.',
    },
    'Install hooks'
  );
  if (choice !== 'Install hooks') return;

  try {
    const written = installHooks(root, script);
    ensureGitignore(root);
    reload();
    const open = await vscode.window.showInformationMessage(
      'Capture enabled. Restart Claude Code, then ask it to edit a file.',
      'Open settings.json'
    );
    if (open) {
      const doc = await vscode.workspace.openTextDocument(written);
      await vscode.window.showTextDocument(doc);
    }
  } catch (err) {
    vscode.window.showErrorMessage(`Could not write hooks: ${(err as Error).message}`);
  }
}

/** Snapshots are bulky and personal; keep them out of commits unless the user opts in. */
function ensureGitignore(root: string): void {
  const file = path.join(root, '.claude-time-machine', '.gitignore');
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '# Local Claude edit history — not meant for commits.\n*\n', 'utf8');
}

async function openPreview(store: EventStore, id: string): Promise<void> {
  const event = store.byId(id);
  if (!event) return;
  const doc = await vscode.workspace.openTextDocument(previewUri(event.id, event.file, 'post'));
  await vscode.window.showTextDocument(doc, {
    preview: true,
    viewColumn: vscode.ViewColumn.Beside,
  });
}

async function openBeforeAfter(store: EventStore, id: string): Promise<void> {
  const event = store.byId(id);
  if (!event) return;
  await vscode.commands.executeCommand(
    'vscode.diff',
    previewUri(event.id, event.file, 'pre'),
    previewUri(event.id, event.file, 'post'),
    `${path.basename(event.file)} — before ↔ after (${new Date(event.timestamp).toLocaleTimeString()})`,
    { preview: true }
  );
}

async function closePreviews(): Promise<void> {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input as { uri?: vscode.Uri; original?: vscode.Uri };
      const uri = input?.uri ?? input?.original;
      if (uri?.scheme === PREVIEW_SCHEME) await vscode.window.tabGroups.close(tab);
    }
  }
}

async function revertEvent(store: EventStore, id: string): Promise<void> {
  const event = store.byId(id);
  if (!event) return;

  let doc: vscode.TextDocument;
  try {
    doc = await vscode.workspace.openTextDocument(event.file);
  } catch {
    vscode.window.showErrorMessage(`Cannot open ${event.file} — was it deleted?`);
    return;
  }

  const outcome = computeRevert(event, doc.getText());
  if (outcome.kind === 'conflict') {
    await showConflict(event, outcome.reason);
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    `Revert this Claude edit in ${path.basename(event.file)}?`,
    {
      modal: true,
      detail:
        outcome.strategy === 'reverse-hunk'
          ? 'The edited lines will be restored to what they were before this edit. Other changes to the file are left alone.'
          : 'The whole file will be restored to its state before this edit. The file has not changed since, so nothing else is lost.',
    },
    'Revert edit'
  );
  if (confirm !== 'Revert edit') return;

  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), outcome.text);
  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    vscode.window.showErrorMessage('VS Code refused the edit; the file may be read-only.');
    return;
  }
  await doc.save();
  store.appendRevert(event, outcome.strategy);
  vscode.window.showInformationMessage(
    `Reverted one Claude edit (${outcome.strategy}). Undo with the editor’s normal undo.`
  );
}

/** Never fail silently: show the drifted file against the recorded pre-image. */
async function showConflict(event: TimelineEvent, reason: string): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    `Cannot revert cleanly: ${reason}`,
    'Show diff to resolve by hand'
  );
  if (!choice) return;
  if (event.preFile === null) {
    vscode.window.showErrorMessage('No before-snapshot was recorded for this edit.');
    return;
  }
  await vscode.commands.executeCommand(
    'vscode.diff',
    vscode.Uri.file(event.file),
    previewUri(event.id, event.file, 'pre'),
    `${path.basename(event.file)} — current ↔ before this edit`,
    { preview: true }
  );
}
