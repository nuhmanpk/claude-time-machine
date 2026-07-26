import * as vscode from 'vscode';
import type { EventStore } from '../store/eventStore';
import type { TimelineEvent } from '../store/types';

/**
 * Ambient layer: a gutter icon on every line Claude currently owns, with the prompt
 * and a one-line reasoning summary on hover.
 *
 * Line attribution is a text search for the hunk's `newContent` in the live document —
 * if the code has since been rewritten the marker correctly disappears.
 */
export class GutterDecorations implements vscode.Disposable {
  private readonly decoration: vscode.TextEditorDecorationType;

  constructor(
    private readonly store: EventStore,
    iconPath: vscode.Uri
  ) {
    this.decoration = vscode.window.createTextEditorDecorationType({
      gutterIconPath: iconPath,
      gutterIconSize: '60%',
      overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.infoForeground'),
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });
  }

  refresh(editor: vscode.TextEditor | undefined): void {
    if (!editor) return;
    if (!vscode.workspace.getConfiguration('claudeTimeMachine').get<boolean>('showGutterMarkers', true)) {
      editor.setDecorations(this.decoration, []);
      return;
    }
    const text = editor.document.getText();
    const options: vscode.DecorationOptions[] = [];

    for (const event of this.store.forFile(editor.document.uri.fsPath)) {
      if (event.reverted) continue;
      for (const hunk of event.hunks) {
        if (!hunk.newContent) continue;
        const offset = text.indexOf(hunk.newContent);
        if (offset === -1) continue;
        const start = editor.document.positionAt(offset);
        const end = editor.document.positionAt(offset + hunk.newContent.length);
        options.push({
          range: new vscode.Range(start.line, 0, end.line, 0),
          hoverMessage: hover(event),
        });
      }
    }
    editor.setDecorations(this.decoration, options);
  }

  dispose(): void {
    this.decoration.dispose();
  }
}

function hover(event: TimelineEvent): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.isTrusted = true;
  md.appendMarkdown(`**Claude edited this** · ${new Date(event.timestamp).toLocaleString()}\n\n`);
  if (event.prompt) md.appendMarkdown(`_Prompt:_ ${inline(event.prompt, 160)}\n\n`);
  md.appendMarkdown(`_Why:_ ${event.reasoning ? inline(event.reasoning, 220) : '_no reasoning captured_'}\n\n`);
  md.appendMarkdown(
    `[Open in Time Machine](command:claudeTimeMachine.showTimeline) · ` +
      `[Revert this edit](command:claudeTimeMachine.revertEvent?${encodeURIComponent(JSON.stringify([event.id]))})`
  );
  return md;
}

function inline(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : flat.slice(0, max) + '…';
}
