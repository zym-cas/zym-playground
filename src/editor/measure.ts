/**
 * Forces CodeMirror's layout measurement synchronously.
 *
 * CodeMirror normally measures on the next animation frame. Embedded webviews
 * (and background tabs) can pause animation frames, which leaves wrapped lines
 * and block widgets unmeasured and makes the line-number gutter drift. The
 * private `readMeasured` hook runs the queued measure immediately; when it is
 * unavailable the regular frame pass still wins.
 */
import type { EditorView } from "@codemirror/view";

export function forceCodeMirrorMeasure(view: EditorView): void {
  try {
    view.requestMeasure();
    (view as unknown as { readMeasured?: () => void }).readMeasured?.();
  } catch {
    // Private hook missing or the view is busy; the rAF pass will catch up.
  }
}
