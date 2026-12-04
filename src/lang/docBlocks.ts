/**
 * Document block splitting for the live side-by-side sheet.
 *
 * A *block* is the smallest unit the sheet can evaluate and align on its own:
 * one statement, optionally spanning several physical lines because of `()`,
 * `[]` or `{}` nesting. Blank lines and `#`-only comment lines become their
 * own blocks so the right-hand column can keep a 1:1 vertical rhythm with the
 * editor without evaluating anything.
 *
 * The scan is purely lexical (the same rules as `lexer.ts`): `#` starts a line
 * comment, quoted strings and backtick identifiers hide brackets, and only
 * source text is looked at. It never re-parses or rewrites the input.
 */

export interface DocBlock {
  /** 1-based first line (inclusive). */
  readonly startLine: number;
  /** 1-based last line (inclusive). */
  readonly endLine: number;
  /** UTF-16 offset of `source[0]` in the document. */
  readonly startOffset: number;
  /** UTF-16 offset just past the block source (trailing newline excluded). */
  readonly endOffset: number;
  /** Exact slice of the document covered by this block. */
  readonly source: string;
  /** True when the block has no code (blank line or comment-only lines). */
  readonly isCommentOrBlank: boolean;
}

interface ScanState {
  /** Bracket nesting depth carried across lines. 0 at a block boundary. */
  depth: number;
  /** True while a quoted string is open (strings may span lines). */
  inString: boolean;
  /** Quote character of the open string. */
  quote: '"' | "'" | null;
}

/**
 * Advances the bracket scan over one physical line.
 *
 * `state` is mutated in place; the returned state is the same object, kept for
 * readability at the call site.
 */
function scanLine(line: string, state: ScanState): ScanState {
  let inBacktick = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;

    if (state.inString) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === state.quote) {
        state.inString = false;
        state.quote = null;
      }
      continue;
    }

    if (inBacktick) {
      if (ch === "`") inBacktick = false;
      continue;
    }

    if (ch === "#") break;
    if (ch === '"' || ch === "'") {
      state.inString = true;
      state.quote = ch;
      continue;
    }
    if (ch === "`") {
      inBacktick = true;
      continue;
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      state.depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      state.depth = Math.max(0, state.depth - 1);
    }
  }
  return state;
}

/** `true` when every non-space character belongs to a `#` comment. */
function isCommentOnly(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed === "" || trimmed.startsWith("#");
}

/**
 * Splits a whole document into ordered, non-overlapping blocks.
 *
 * Every physical line belongs to exactly one block; blocks are contiguous, so
 * `blocks[i].endLine + 1 === blocks[i + 1].startLine`.
 */
export function splitDocument(source: string): DocBlock[] {
  if (source === "") return [];

  const blocks: DocBlock[] = [];
  const state: ScanState = { depth: 0, inString: false, quote: null };

  let lineNumber = 1;
  let lineStart = 0;
  let openStartLine = 0;
  let openStartOffset = 0;
  let open = false;

  const emit = (endLine: number, endOffset: number, commentOrBlank: boolean): void => {
    blocks.push({
      startLine: openStartLine,
      endLine,
      startOffset: openStartOffset,
      endOffset,
      source: source.slice(openStartOffset, endOffset),
      isCommentOrBlank: commentOrBlank,
    });
  };

  while (lineStart <= source.length) {
    const newline = source.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? source.length : newline;
    const line = source.slice(lineStart, lineEnd);

    if (!open) {
      open = true;
      openStartLine = lineNumber;
      openStartOffset = lineStart;
    }

    scanLine(line, state);

    const complete = state.depth === 0 && !state.inString;
    if (complete) {
      emit(lineNumber, lineEnd, isCommentOnly(source.slice(openStartOffset, lineEnd)));
      open = false;
    }

    if (newline === -1) break;
    lineStart = newline + 1;
    lineNumber += 1;
  }

  if (open) {
    // Unterminated bracket / string: keep the remainder as one block so the
    // evaluator can report a precise syntax error instead of dropping it.
    emit(lineNumber, source.length, false);
  }

  return blocks;
}

/** Finds the block containing a 1-based line number (or null). */
export function blockAtLine(blocks: readonly DocBlock[], line: number): DocBlock | null {
  for (const block of blocks) {
    if (line >= block.startLine && line <= block.endLine) return block;
  }
  return null;
}

/** Maps a block-relative diagnostic offset into the whole document. */
export function toDocumentOffset(block: DocBlock, offset: number): number {
  return block.startOffset + offset;
}
