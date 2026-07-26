import type { Hunk, TimelineEvent } from '../store/types';

export type RevertOutcome =
  | { kind: 'clean'; text: string; strategy: 'reverse-hunk' | 'snapshot' }
  | { kind: 'conflict'; reason: string; proposed: string | null };

/**
 * Surgically undoes one edit inside a file that may have changed since.
 *
 * Order of attempts:
 *  1. reverse-hunk — replace each `newContent` with its `oldContent`. Requires exactly
 *     one occurrence of each, otherwise we'd guess at which copy the user meant.
 *  2. snapshot — whole-file replacement with the pre-image, allowed only when the file
 *     still matches the post-image exactly (i.e. this edit is the newest change).
 *  3. conflict — hand back the best-effort text for a side-by-side diff instead of
 *     silently mangling the file.
 */
export function computeRevert(event: TimelineEvent, current: string): RevertOutcome {
  const hunkResult = applyReverseHunks(event.hunks, current);
  if (hunkResult.ok) return { kind: 'clean', text: hunkResult.text, strategy: 'reverse-hunk' };

  if (event.preFile !== null && event.postFile !== null && normalize(current) === normalize(event.postFile)) {
    return { kind: 'clean', text: event.preFile, strategy: 'snapshot' };
  }

  return { kind: 'conflict', reason: hunkResult.reason, proposed: event.preFile };
}

type HunkResult = { ok: true; text: string } | { ok: false; reason: string };

function applyReverseHunks(hunks: Hunk[], current: string): HunkResult {
  if (hunks.length === 0) return { ok: false, reason: 'No hunks recorded for this edit.' };

  let text = current;
  // Reverse order: later hunks in a MultiEdit were applied on top of earlier ones.
  for (const hunk of [...hunks].reverse()) {
    if (hunk.oldContent === null) {
      return { ok: false, reason: 'Whole-file write has no in-hunk pre-image.' };
    }
    if (hunk.newContent === '') {
      return { ok: false, reason: 'Empty replacement text cannot be located.' };
    }
    const occurrences = countOccurrences(text, hunk.newContent);
    if (occurrences === 0) {
      return { ok: false, reason: 'The edited text is no longer present — the code has drifted.' };
    }
    if (occurrences > 1) {
      return { ok: false, reason: `The edited text appears ${occurrences} times; ambiguous.` };
    }
    text = text.replace(hunk.newContent, () => hunk.oldContent as string);
  }
  return { ok: true, text };
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** CRLF/trailing-newline noise shouldn't defeat the snapshot fast path. */
function normalize(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\s+$/, '');
}
