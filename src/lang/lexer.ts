/**
 * ZymLang v2.0 lexer.
 *
 * Token spans are UTF-16 offsets. Number tokens keep their exact source text:
 * `0.1` is never turned into a binary float here (or anywhere downstream).
 */

import type { Span } from "./span.ts";
import { diagnostic, type Diagnostic } from "./span.ts";
import { t } from "../i18n";

export type TokenKind = "ident" | "hist" | "number" | "string" | "op" | "punct" | "eof";

export interface Token {
  readonly kind: TokenKind;
  /** Raw source text (`""` for EOF). */
  readonly text: string;
  readonly span: Span;
  /** Identifier with backticks removed. */
  readonly name?: string;
  /** Backtick-escaped identifier. */
  readonly escaped?: boolean;
  /** History reference payload: `"last"` or a positive step number. */
  readonly history?: "last" | number;
  /** Decoded string literal. */
  readonly stringValue?: string;
}

export interface LexResult {
  readonly tokens: readonly Token[];
  readonly diagnostics: readonly Diagnostic[];
}

const IDENT_RE = /^[\p{L}_][\p{L}\p{N}_']*/u;
const DIGITS_RE = /^[0-9]+/;
const EXP_RE = /^[eE][+-]?[0-9]+/;

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

function isSpace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/u.test(ch);
}

/** Lexes a complete source string (comments are skipped, EOF always appended). */
export function lex(source: string): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  let i = 0;

  const push = (token: Token): void => {
    tokens.push(token);
  };

  while (i < source.length) {
    const start = i;
    const ch = source[i]!;

    // Whitespace and comments
    if (isSpace(ch)) {
      i += 1;
      continue;
    }
    if (ch === "#") {
      while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i += 1;
      continue;
    }

    // String literals (single or double quoted; escapes keep the next char)
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let value = "";
      let closed = false;
      while (i < source.length) {
        const current = source[i]!;
        if (current === "\\" && i + 1 < source.length) {
          const next = source[i + 1]!;
          if (next === "\\" || next === '"' || next === "'") {
            value += next;
          } else if (next === "n") {
            value += "\n";
          } else if (next === "t") {
            value += "\t";
          } else {
            // Preserve unknown escapes so LaTeX commands (`\frac`) survive.
            value += `\\${next}`;
          }
          i += 2;
          continue;
        }
        if (current === quote) {
          i += 1;
          closed = true;
          break;
        }
        value += current;
        i += 1;
      }
      if (!closed) {
        diagnostics.push(
          diagnostic(
            "syntax",
            "E102",
            { start, end: i },
            t("lexer.unterminatedString"),
            t("lexer.unterminatedStringHint"),
          ),
        );
      }
      push({
        kind: "string",
        text: source.slice(start, i),
        span: { start, end: i },
        stringValue: value,
      });
      continue;
    }

    // Backtick-escaped identifier
    if (ch === "`") {
      i += 1;
      const nameStart = i;
      while (i < source.length && source[i] !== "`" && source[i] !== "\n" && source[i] !== "\r") {
        i += 1;
      }
      if (i >= source.length || source[i] !== "`") {
        diagnostics.push(
          diagnostic(
            "syntax",
            "E102",
            { start, end: i },
            t("lexer.unterminatedEscape"),
            t("lexer.unterminatedEscapeHint"),
          ),
        );
      }
      const name = source.slice(nameStart, i);
      if (i < source.length && source[i] === "`") i += 1;
      push({
        kind: "ident",
        text: source.slice(start, i),
        span: { start, end: i },
        name,
        escaped: true,
      });
      continue;
    }

    // History reference: `_` or `_[1-9][0-9]*`
    if (ch === "_") {
      const next = source[i + 1];
      if (isDigit(next)) {
        if (next !== "0") {
          i += 1;
          while (isDigit(source[i])) i += 1;
          push({
            kind: "hist",
            text: source.slice(start, i),
            span: { start, end: i },
            history: Number(source.slice(start + 1, i)),
          });
          continue;
        }
        // `_0` is an ordinary identifier per the grammar.
        const match = IDENT_RE.exec(source.slice(i))!;
        i += match[0].length;
        push({
          kind: "ident",
          text: source.slice(start, i),
          span: { start, end: i },
          name: match[0],
          escaped: false,
        });
        continue;
      }
      if (next !== undefined && /[\p{L}_']/u.test(next)) {
        const match = IDENT_RE.exec(source.slice(i))!;
        i += match[0].length;
        push({
          kind: "ident",
          text: source.slice(start, i),
          span: { start, end: i },
          name: match[0],
          escaped: false,
        });
        continue;
      }
      i += 1;
      push({
        kind: "hist",
        text: "_",
        span: { start, end: i },
        history: "last",
      });
      continue;
    }

    // Numbers: [0-9]+ (\.[0-9]+)? ([eE][+-]?[0-9]+)?
    if (isDigit(ch)) {
      const intMatch = DIGITS_RE.exec(source.slice(i))!;
      i += intMatch[0].length;
      if (source[i] === "." && isDigit(source[i + 1])) {
        i += 1;
        const frac = DIGITS_RE.exec(source.slice(i))!;
        i += frac[0].length;
      }
      if (source[i] === "e" || source[i] === "E") {
        const exp = EXP_RE.exec(source.slice(i));
        if (exp !== null) i += exp[0].length;
      }
      push({
        kind: "number",
        text: source.slice(start, i),
        span: { start, end: i },
      });
      continue;
    }

    // Identifiers (ASCII, Unicode letters, subscripts, primes)
    const identMatch = IDENT_RE.exec(source.slice(i));
    if (identMatch !== null) {
      i += identMatch[0].length;
      push({
        kind: "ident",
        text: source.slice(start, i),
        span: { start, end: i },
        name: identMatch[0],
        escaped: false,
      });
      continue;
    }

    // Multi-character operators before single-character ones.
    const two = source.slice(i, i + 2);
    if (two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "||" || two === "**") {
      i += 2;
      push({ kind: "op", text: two, span: { start, end: i } });
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^" || ch === "=" || ch === "<" || ch === ">" || ch === "&") {
      i += 1;
      push({ kind: "op", text: ch, span: { start, end: i } });
      continue;
    }

    // Punctuation
    if ("()[]{},:;.".includes(ch)) {
      i += 1;
      push({ kind: "punct", text: ch, span: { start, end: i } });
      continue;
    }

    // Illegal character: report once, skip it, keep lexing.
    i += 1;
    diagnostics.push(
      diagnostic(
        "syntax",
        "E101",
        { start, end: i },
        t("lexer.unexpectedChar", { char: ch }),
        t("lexer.unexpectedCharHint"),
      ),
    );
  }

  tokens.push({ kind: "eof", text: "", span: { start: source.length, end: source.length } });
  return { tokens, diagnostics };
}
