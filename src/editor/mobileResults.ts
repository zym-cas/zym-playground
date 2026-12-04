/**
 * Narrow-screen result widgets.
 *
 * Below 768px the sheet stacks: the side-by-side result column is hidden and
 * each result is rendered by a block widget directly under its source block
 * inside the editor. On desktop the widget root is `display: none`, so it has
 * zero height and does not disturb the alignment.
 */

import { RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";

export interface MobileRow {
  readonly key: string;
  /** 1-based line after which the row is rendered. */
  readonly endLine: number;
  readonly kind: "math" | "note" | "error";
  /** KaTeX HTML for math rows. */
  readonly html?: string;
  /** Plain Chinese text for note / error rows. */
  readonly text?: string;
}

export const setMobileRows = StateEffect.define<readonly MobileRow[]>();

class MobileResultWidget extends WidgetType {
  constructor(readonly row: MobileRow) {
    super();
  }

  override eq(other: MobileResultWidget): boolean {
    return (
      other.row.key === this.row.key &&
      other.row.kind === this.row.kind &&
      other.row.html === this.row.html &&
      other.row.text === this.row.text
    );
  }

  override get estimatedHeight(): number {
    return this.row.kind === "math" ? 44 : 24;
  }

  toDOM(): HTMLElement {
    const root = document.createElement("div");
    root.className = "zym-mobile-result";
    if (this.row.kind === "math") {
      const math = document.createElement("div");
      math.className = "zym-mobile-result__math";
      // Trusted: produced by katex.renderToString on engine LaTeX.
      math.innerHTML = this.row.html ?? "";
      root.appendChild(math);
    } else {
      const text = document.createElement("p");
      text.className =
        this.row.kind === "error" ? "zym-mobile-result__error" : "zym-mobile-result__note";
      text.textContent = this.row.text ?? "";
      root.appendChild(text);
    }
    return root;
  }
}

export const mobileResultsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    value = transaction.docChanged ? Decoration.none : value.map(transaction.changes);

    for (const effect of transaction.effects) {
      if (!effect.is(setMobileRows)) continue;
      const builder = new RangeSetBuilder<Decoration>();
      const doc = transaction.state.doc;
      const rows = [...effect.value].sort((left, right) => left.endLine - right.endLine);
      for (const row of rows) {
        const lineNumber = Math.min(Math.max(1, row.endLine), doc.lines);
        const line = doc.line(lineNumber);
        builder.add(
          line.to,
          line.to,
          Decoration.widget({
            widget: new MobileResultWidget(row),
            block: true,
            // Keep the result attached to its block when a newline is inserted
            // at the block end.
            side: -1,
            key: `mobile-row-${row.key}`,
          }),
        );
      }
      value = builder.finish();
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
