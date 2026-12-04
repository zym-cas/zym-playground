/**
 * Vertical alignment between the editor column and the result column.
 *
 * The sheet is one scroll container. Each result block is positioned at the top
 * of its first source line; when a result is taller than its source block the
 * block's last line receives extra `padding-bottom`, so every following row
 * keeps the same baseline on both sides.
 *
 * Line padding (instead of a block widget) keeps exactly one `.cm-line` per
 * logical line, which the gutter, wrapping and insertions all rely on.
 *
 * The padding is stored as line numbers, not as mapped decorations: when a
 * newline is inserted exactly at the padded line's start, the padding must
 * travel with the source line, not stay on the new empty line above it.
 */

import { RangeSetBuilder, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

export interface SheetSpacer {
  /** 1-based line the padding is attached to. */
  readonly endLine: number;
  /** Extra height in CSS pixels. */
  readonly height: number;
  /** Stable identity (the block's start line). */
  readonly key: string;
}

export const setSheetSpacers = StateEffect.define<readonly SheetSpacer[]>();

interface PadState {
  readonly specs: readonly SheetSpacer[];
  readonly decorations: DecorationSet;
}

function buildDecorations(specs: readonly SheetSpacer[], doc: {
  lines: number;
  line(n: number): { from: number };
}): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const sorted = [...specs].sort((left, right) => left.endLine - right.endLine);
  for (const pad of sorted) {
    if (pad.height <= 0) continue;
    const lineNumber = Math.min(Math.max(1, pad.endLine), doc.lines);
    const line = doc.line(lineNumber);
    builder.add(
      line.from,
      line.from,
      Decoration.line({ attributes: { style: `padding-bottom: ${pad.height}px` } }),
    );
  }
  return builder.finish();
}

/**
 * Maps every pad's line through a document change.
 *
 * `mapPos(line.from, 1)` keeps the pad on the *content* line: an insertion at
 * the line start moves the line (and the pad) down instead of leaving the pad
 * on the newly inserted blank line.
 */
function mapSpecs(
  specs: readonly SheetSpacer[],
  transaction: Transaction,
): SheetSpacer[] {
  const oldDoc = transaction.startState.doc;
  const newDoc = transaction.state.doc;
  return specs.map((pad) => {
    const line = oldDoc.line(Math.min(Math.max(1, pad.endLine), oldDoc.lines));
    const mapped = transaction.changes.mapPos(line.from, 1);
    const newLine = newDoc.lineAt(mapped).number;
    return { ...pad, endLine: newLine };
  });
}

/**
 * Marks every real document line with the `zym-doc-line` class. CodeMirror
 * renders block widgets (the mobile results) with additional empty
 * `.cm-line` elements; this marker lets the mobile gutter measure only the
 * true source lines.
 */
function buildDocLineDecorations(doc: {
  lines: number;
  line(n: number): { from: number };
}): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (let number = 1; number <= doc.lines; number += 1) {
    const line = doc.line(number);
    builder.add(line.from, line.from, Decoration.line({ class: "zym-doc-line" }));
  }
  return builder.finish();
}

export const docLineClassField = StateField.define<DecorationSet>({
  create: (state) => buildDocLineDecorations(state.doc),
  update(value, transaction) {
    if (!transaction.docChanged) return value.map(transaction.changes);
    return buildDocLineDecorations(transaction.state.doc);
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const sheetSpacerField = StateField.define<PadState>({
  create: () => ({ specs: [], decorations: Decoration.none }),
  update(value, transaction) {
    let specs = value.specs;
    let changed = false;

    if (transaction.docChanged && specs.length > 0) {
      specs = mapSpecs(specs, transaction);
      changed = true;
    }

    for (const effect of transaction.effects) {
      if (!effect.is(setSheetSpacers)) continue;
      specs = effect.value;
      changed = true;
    }

    if (!changed) return value;
    return { specs, decorations: buildDecorations(specs, transaction.state.doc) };
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => state.field(field).decorations),
});
