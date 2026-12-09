/**
 * Recursive-descent statement parser + Pratt expression parser for v2.0.
 *
 * Binding powers are exactly the table in §2.2:
 *   relations (10,11) non-assoc < +/- (20,21) < circuit || (25,26)
 *   < * / implicit mul (30,31) < prefix +/- (35) < ^ (40,40, right)
 *   < postfix call/index/member (50)
 */

import type {
  AssumeItem,
  AssumeRelationItem,
  AssumeStatement,
  AssignStatement,
  BinaryExpr,
  BinaryOperator,
  CallExpr,
  DictEntry,
  DictExpr,
  Expr,
  ExprStatement,
  FnDefStatement,
  GroupExpr,
  HelpStatement,
  HistRef,
  Ident,
  IndexExpr,
  ListExpr,
  MemberExpr,
  MetaStatement,
  ModeStatement,
  NumberLiteral,
  Program,
  RelationExpr,
  RelationOperator,
  Statement,
  StringLiteral,
  UnaryExpr,
  UnassumeStatement,
  DelStatement,
} from "./ast.ts";
import type { ReplMode } from "./ast.ts";
import { t } from "../i18n";
import { isReservedName } from "./registry.ts";
import { diagnostic, type Diagnostic, type Span } from "./span.ts";
import { lex, type Token } from "./lexer.ts";

/** Parse output: a best-effort program plus every diagnostic. */
export interface ParseResult {
  readonly program: Program;
  readonly diagnostics: readonly Diagnostic[];
}

interface OperatorInfo {
  readonly operator: BinaryOperator | RelationOperator;
  readonly lbp: number;
  readonly rbp: number;
  readonly relation: boolean;
  readonly implicit?: boolean;
}

function isRelationOp(text: string): text is RelationOperator {
  return text === "==" || text === "!=" || text === "<" || text === "<=" || text === ">" || text === ">=";
}

class Parser {
  private readonly tokens: readonly Token[];
  private readonly mode: ReplMode;
  private readonly diagnostics: Diagnostic[];
  private pos = 0;

  constructor(tokens: readonly Token[], mode: ReplMode, diagnostics: Diagnostic[]) {
    this.tokens = tokens;
    this.mode = mode;
    this.diagnostics = diagnostics;
  }

  private peek(offset = 0): Token {
    const index = Math.min(this.pos + offset, this.tokens.length - 1);
    return this.tokens[index]!;
  }

  private next(): Token {
    const token = this.peek();
    if (token.kind !== "eof") this.pos += 1;
    return token;
  }

  private at(text: string): boolean {
    return this.peek().text === text;
  }

  private atEof(): boolean {
    return this.peek().kind === "eof";
  }

  private expect(text: string, message: string, hint?: string): Token {
    if (!this.at(text)) {
      const token = this.peek();
      this.diagnostics.push(
        diagnostic(
          "syntax",
          "E104",
          token.span,
          message,
          hint ?? t("parser.expectedToken", { token: text }),
        ),
      );
      throw new DiagnosticStop();
    }
    return this.next();
  }

  private error(code: string, span: Span, message: string, hint?: string): never {
    this.diagnostics.push(diagnostic("syntax", code, span, message, hint));
    throw new DiagnosticStop();
  }

  private recoverStatement(): void {
    let depth = 0;
    while (!this.atEof()) {
      const token = this.peek();
      if (token.text === "(" || token.text === "[" || token.text === "{") depth += 1;
      else if (token.text === ")" || token.text === "]" || token.text === "}") depth = Math.max(0, depth - 1);
      else if (token.text === ";" && depth === 0) return;
      this.pos += 1;
    }
  }

  parseProgram(): Program {
    const statements: Statement[] = [];
    const start = this.peek().span.start;

    while (!this.atEof()) {
      while (this.at(";")) this.next();
      if (this.atEof()) break;

      const statementStart = this.pos;
      try {
        const statement = this.parseStatement();
        statements.push(statement);
        if (!this.at(";") && !this.atEof()) {
          const token = this.peek();
          this.diagnostics.push(
            diagnostic(
              "syntax",
              "E104",
              token.span,
              t("parser.extraToken", { token: token.text }),
              t("parser.extraTokenHint"),
            ),
          );
          this.recoverStatement();
        }
      } catch (error) {
        if (!(error instanceof DiagnosticStop)) {
          // Defensive: never let a parser bug crash the UI.
          if (error instanceof Error) {
            const token = this.tokens[Math.min(statementStart, this.tokens.length - 1)]!;
            this.diagnostics.push(
              diagnostic("syntax", "E104", token.span, t("parser.statementUnparsable"), error.message),
            );
          }
        }
        this.pos = statementStart;
        this.recoverStatement();
      }

      if (this.at(";")) this.next();
    }

    return {
      statements,
      span: { start, end: this.peek().span.end },
    };
  }

  private parseStatement(): Statement {
    const token = this.peek();

    if (token.kind === "ident" && token.name !== undefined && !token.escaped) {
      switch (token.name) {
        case "reset":
        case "clear":
        case "vars": {
          this.next();
          return {
            kind: "meta",
            command: token.name,
            span: token.span,
          } satisfies MetaStatement;
        }
        case "del":
          return this.parseDel();
        case "mode":
          return this.parseMode();
        case "help":
          return this.parseHelp();
        case "assume":
          return this.parseAssume();
        case "unassume":
          return this.parseUnassume();
        default:
          break;
      }
    }

    // Function definition lookahead: Ident "(" params? ")" "=" expr
    if (token.kind === "ident" && token.name !== undefined) {
      if (
        (token.escaped === true || !isReservedName(token.name, this.mode)) &&
        this.peek(1).text === "("
      ) {
        const saved = this.pos;
        const definition = this.tryParseFnDef();
        if (definition !== null) return definition;
        this.pos = saved;
      }
    }

    // Read-only history slots are not identifiers, but `_ = 1` should reach
    // the analyzer as E201 rather than dying as a generic E105.
    if (token.kind === "hist" && this.peek(1).text === "=") {
      const name: Ident = {
        kind: "ident",
        name: token.text,
        escaped: false,
        span: token.span,
      };
      this.next();
      this.next(); // '='
      const value = this.parseExpr(0);
      return {
        kind: "assign",
        name,
        value,
        span: { start: token.span.start, end: value.span.end },
      } satisfies AssignStatement;
    }

    // Assignment: Ident "=" expr (a single '='; "==" is a relation).
    if (token.kind === "ident" && token.name !== undefined && this.peek(1).text === "=") {
      const name: Ident = {
        kind: "ident",
        name: token.name,
        escaped: token.escaped === true,
        span: token.span,
      };
      this.next();
      this.next(); // '='
      const value = this.parseExpr(0);
      return {
        kind: "assign",
        name,
        value,
        span: { start: token.span.start, end: value.span.end },
      } satisfies AssignStatement;
    }

    const expr = this.parseExpr(0);
    return { kind: "expr", expr, span: expr.span } satisfies ExprStatement;
  }

  private tryParseFnDef(): FnDefStatement | null {
    const nameToken = this.next();
    const name: Ident = {
      kind: "ident",
      name: nameToken.name!,
      escaped: nameToken.escaped === true,
      span: nameToken.span,
    };
    if (!this.at("(")) return null;
    this.next();

    const params: Ident[] = [];
    if (!this.at(")")) {
      while (true) {
        const param = this.peek();
        if (param.kind !== "ident" || param.name === undefined) return null;
        this.next();
        params.push({
          kind: "ident",
          name: param.name,
          escaped: param.escaped === true,
          span: param.span,
        });
        if (this.at(",")) {
          this.next();
          continue;
        }
        break;
      }
    }
    if (!this.at(")")) return null;
    this.next();
    if (!this.at("=")) return null;
    this.next();
    const body = this.parseExpr(0);
    return {
      kind: "fn_def",
      name,
      params,
      body,
      span: { start: nameToken.span.start, end: body.span.end },
    };
  }

  private parseDel(): DelStatement {
    const start = this.next();
    const names: Ident[] = [];
    while (true) {
      const token = this.peek();
      if (token.kind !== "ident" || token.name === undefined) {
        this.error("E104", token.span, t("parser.delNeedsName"), t("parser.delNeedsNameHint"));
      }
      this.next();
      names.push({
        kind: "ident",
        name: token.name,
        escaped: token.escaped === true,
        span: token.span,
      });
      if (!this.at(",")) break;
      this.next();
    }
    const end = names[names.length - 1]!.span.end;
    return { kind: "del", names, span: { start: start.span.start, end } };
  }

  private parseMode(): ModeStatement {
    const start = this.next();
    const token = this.peek();
    if (token.kind !== "ident" || (token.name !== "math" && token.name !== "circuit")) {
      this.error(
        "E104",
        token.span,
        t("parser.modeNeedsTarget"),
        t("parser.modeNeedsTargetHint"),
      );
    }
    this.next();
    return {
      kind: "mode",
      mode: token.name as ReplMode,
      span: { start: start.span.start, end: token.span.end },
    };
  }

  private parseHelp(): HelpStatement {
    const start = this.next();
    const token = this.peek();
    if (token.kind === "ident" && token.name !== undefined) {
      this.next();
      return {
        kind: "help",
        topic: token.name,
        span: { start: start.span.start, end: token.span.end },
      };
    }
    return { kind: "help", topic: null, span: start.span };
  }

  private parseAssume(): AssumeStatement {
    const start = this.next();
    const items: AssumeItem[] = [];
    while (true) {
      const token = this.peek();
      if (token.kind !== "ident" || token.name === undefined) {
        this.error("E104", token.span, t("parser.assumeNeedsSymbol"), t("parser.assumeNeedsSymbolHint"));
      }
      this.next();
      const symbol: Ident = {
        kind: "ident",
        name: token.name,
        escaped: token.escaped === true,
        span: token.span,
      };

      if (this.at(":")) {
        this.next();
        const predicates: Ident[] = [];
        while (true) {
          const predicate = this.peek();
          if (predicate.kind !== "ident" || predicate.name === undefined) {
            this.error("E104", predicate.span, t("parser.assumeNeedsPredicate"), t("parser.assumeNeedsPredicateHint"));
          }
          this.next();
          predicates.push({
            kind: "ident",
            name: predicate.name,
            escaped: false,
            span: predicate.span,
          });
          if (!this.at("&")) break;
          this.next();
        }
        items.push({
          kind: "predicate",
          symbol,
          predicates,
          span: { start: token.span.start, end: predicates[predicates.length - 1]!.span.end },
        });
      } else {
        const op = this.peek();
        if (!isRelationOp(op.text) || op.text === "==") {
          this.error(
            "E104",
            op.span,
            t("parser.assumeNeedsRelation"),
            t("parser.assumeNeedsRelationHint"),
          );
        }
        this.next();
        const zero = this.peek();
        if (zero.kind !== "number" || zero.text !== "0") {
          this.error("E104", zero.span, t("parser.assumeNeedsZero"), t("parser.assumeNeedsZeroHint"));
        }
        this.next();
        items.push({
          kind: "relation",
          symbol,
          relation: op.text as AssumeRelationItem["relation"],
          span: { start: token.span.start, end: zero.span.end },
        });
      }

      if (!this.at(",")) break;
      this.next();
    }
    return {
      kind: "assume",
      items,
      span: { start: start.span.start, end: items[items.length - 1]!.span.end },
    };
  }

  private parseUnassume(): UnassumeStatement {
    const start = this.next();
    const names: Ident[] = [];
    while (true) {
      const token = this.peek();
      if (token.kind !== "ident" || token.name === undefined) {
        this.error("E104", token.span, t("parser.unassumeNeedsSymbol"), t("parser.unassumeNeedsSymbolHint"));
      }
      this.next();
      names.push({
        kind: "ident",
        name: token.name,
        escaped: token.escaped === true,
        span: token.span,
      });
      if (!this.at(",")) break;
      this.next();
    }
    return {
      kind: "unassume",
      names,
      span: { start: start.span.start, end: names[names.length - 1]!.span.end },
    };
  }

  // ── Expressions ───────────────────────────────────────────────────────────

  parseExpr(minBp: number): Expr {
    let left = this.parseUnary();

    while (true) {
      const token = this.peek();

      if (token.text === "=") {
        this.error(
          "E105",
          token.span,
          t("parser.eqNeedsDoubleEquals"),
          t("parser.eqNeedsDoubleEqualsHint"),
        );
      }

      // E107: identifier followed by another identifier (`sin x`).
      if (
        (left.kind === "ident" || left.kind === "hist") &&
        (token.kind === "ident" || token.kind === "number" || token.kind === "hist")
      ) {
        const hint =
          left.kind === "ident" && token.kind === "ident"
            ? t("parser.missingCallParens", { name: left.name, token: token.text })
            : t("parser.missingOperatorHint");
        this.error(
          "E107",
          token.span,
          t("parser.unexpectedAdjacent", {
            left: left.kind === "ident" ? left.name : left.raw,
            token: token.text,
          }),
          hint,
        );
      }

      const info = this.operatorInfo(left);
      if (info === null || info.lbp < minBp) break;

      if (info.relation && left.kind === "relation") {
        this.error(
          "E106",
          token.span,
          t("parser.relationChain"),
          t("parser.relationChainHint"),
        );
      }

      if (!info.implicit) this.next();
      const right = this.parseExpr(info.rbp);
      const span: Span = { start: left.span.start, end: right.span.end };

      if (info.relation) {
        left = {
          kind: "relation",
          operator: info.operator as RelationOperator,
          left,
          right,
          span,
        } satisfies RelationExpr;
        // Non-associative: catch a second relation at the same level.
        if (isRelationOp(this.peek().text)) {
          this.error(
            "E106",
            this.peek().span,
            t("parser.relationChain"),
            t("parser.relationChainHint"),
          );
        }
      } else {
        left = {
          kind: "binary",
          operator: info.operator as BinaryOperator,
          left,
          right,
          implicit: info.implicit === true,
          span,
        } satisfies BinaryExpr;
      }
    }

    return left;
  }

  /**
   * Finds the next binary operator. Implicit multiplication is synthesised
   * without consuming a token, per §2.3.
   */
  private operatorInfo(left: Expr): OperatorInfo | null {
    const token = this.peek();
    const text = token.text;

    if (isRelationOp(text)) {
      return { operator: text, lbp: 10, rbp: 11, relation: true };
    }
    if (text === "+" || text === "-") {
      return { operator: text, lbp: 20, rbp: 21, relation: false };
    }
    if (text === "||") {
      if (this.mode !== "circuit") {
        this.error(
          "E101",
          token.span,
          t("parser.parallelInMath"),
          t("parser.parallelInMathHint"),
        );
      }
      return { operator: "||", lbp: 25, rbp: 26, relation: false };
    }
    if (text === "*" || text === "/") {
      return { operator: text, lbp: 30, rbp: 31, relation: false };
    }
    if (text === "^" || text === "**") {
      return { operator: text, lbp: 40, rbp: 40, relation: false };
    }

    if (this.canStartImplicit(left)) {
      return { operator: "*", lbp: 30, rbp: 31, relation: false, implicit: true };
    }
    return null;
  }

  private canStartImplicit(left: Expr): boolean {
    const token = this.peek();
    if (token.kind === "eof") return false;

    const leftIsNumber = left.kind === "number";
    // The table is defined on the previous token: both a grouped expression
    // and a call end with ')', so `(a+b)x` and `f(x)y` are multiplications.
    const leftIsParen = left.kind === "group" || left.kind === "call";
    const nextIsAtomStart =
      token.kind === "ident" ||
      token.kind === "hist" ||
      token.kind === "number" ||
      token.text === "(";

    if (leftIsNumber) {
      return (
        token.kind === "ident" ||
        token.kind === "hist" ||
        token.text === "("
      );
    }
    if (leftIsParen) {
      return nextIsAtomStart;
    }
    return false;
  }

  private parseUnary(): Expr {
    const token = this.peek();
    if (token.text === "+" || token.text === "-") {
      this.next();
      const operand = this.parseExpr(35);
      return {
        kind: "unary",
        operator: token.text,
        operand,
        span: { start: token.span.start, end: operand.span.end },
      } satisfies UnaryExpr;
    }
    return this.parsePostfix(this.parseAtom());
  }

  private parsePostfix(initial: Expr): Expr {
    let expr = initial;
    while (true) {
      const token = this.peek();
      if (token.text === "(") {
        if (expr.kind !== "ident") break;
        expr = this.parseCall(expr);
        continue;
      }
      if (token.text === "[") {
        expr = this.parseIndex(expr);
        continue;
      }
      if (token.text === ".") {
        expr = this.parseMember(expr);
        continue;
      }
      break;
    }
    return expr;
  }

  private parseCall(callee: Ident): CallExpr {
    const open = this.next(); // '('
    const args: Expr[] = [];
    const argSpans: Span[] = [];
    if (!this.at(")")) {
      while (true) {
        const arg = this.parseExpr(0);
        args.push(arg);
        argSpans.push(arg.span);
        if (this.at(",")) {
          this.next();
          if (this.at(")")) break;
          continue;
        }
        break;
      }
    }
    const close = this.expect(
      ")",
      t("parser.callMissingParen"),
      t("parser.callMissingParenHint", { name: callee.name }),
    );
    return {
      kind: "call",
      callee,
      args,
      openParenSpan: open.span,
      argSpans,
      span: { start: callee.span.start, end: close.span.end },
    };
  }

  private parseIndex(object: Expr): IndexExpr {
    this.next(); // '['
    const indices: Expr[] = [];
    const indexSpans: Span[] = [];
    if (this.at("]")) {
      const close = this.next();
      this.diagnostics.push(
        diagnostic(
          "syntax",
          "E103",
          close.span,
          t("parser.emptyIndex"),
          t("parser.emptyIndexHint"),
        ),
      );
      return {
        kind: "index",
        object,
        indices,
        indexSpans,
        span: { start: object.span.start, end: close.span.end },
      };
    }
    while (true) {
      const index = this.parseExpr(0);
      indices.push(index);
      indexSpans.push(index.span);
      if (this.at(",")) {
        this.next();
        if (this.at("]")) break;
        continue;
      }
      break;
    }
    const close = this.expect("]", t("parser.indexMissingBracket"), t("parser.indexMissingBracketHint"));
    return {
      kind: "index",
      object,
      indices,
      indexSpans,
      span: { start: object.span.start, end: close.span.end },
    };
  }

  private parseMember(object: Expr): MemberExpr {
    this.next(); // '.'
    const property = this.peek();
    if (property.kind !== "ident" || property.name === undefined) {
      this.error("E104", property.span, t("parser.memberNeedsName"), t("parser.memberNeedsNameHint"));
    }
    this.next();
    return {
      kind: "member",
      object,
      property: property.name,
      propertySpan: property.span,
      span: { start: object.span.start, end: property.span.end },
    };
  }

  private parseAtom(): Expr {
    const token = this.peek();

    if (token.kind === "number") {
      this.next();
      return { kind: "number", raw: token.text, span: token.span } satisfies NumberLiteral;
    }
    if (token.kind === "string") {
      this.next();
      return {
        kind: "string",
        value: token.stringValue ?? "",
        raw: token.text,
        span: token.span,
      } satisfies StringLiteral;
    }
    if (token.kind === "hist") {
      this.next();
      return {
        kind: "hist",
        target: token.history ?? "last",
        raw: token.text,
        span: token.span,
      } satisfies HistRef;
    }
    if (token.kind === "ident" && token.name !== undefined) {
      this.next();
      return {
        kind: "ident",
        name: token.name,
        escaped: token.escaped === true,
        span: token.span,
      } satisfies Ident;
    }
    if (token.text === "(") {
      const open = this.next();
      const expression = this.parseExpr(0);
      const close = this.expect(
        ")",
        t("parser.missingRightParen"),
        t("parser.missingRightParenHint"),
      );
      return {
        kind: "group",
        expression,
        span: { start: open.span.start, end: close.span.end },
      } satisfies GroupExpr;
    }
    if (token.text === "[") {
      return this.parseList();
    }
    if (token.text === "{") {
      return this.parseDict();
    }

    if (token.kind === "eof") {
      this.error("E103", token.span, t("parser.missingOperand"), t("parser.missingOperandHint"));
    }
    this.error(
      "E103",
      token.span,
      t("parser.expectedExpression", { token: token.text }),
      t("parser.expectedExpressionHint"),
    );
  }

  private parseList(): ListExpr {
    const open = this.next();
    const items: Expr[] = [];
    const itemSpans: Span[] = [];
    if (!this.at("]")) {
      while (true) {
        const item = this.parseExpr(0);
        items.push(item);
        itemSpans.push(item.span);
        if (this.at(",")) {
          this.next();
          if (this.at("]")) break;
          continue;
        }
        break;
      }
    }
    const close = this.expect("]", t("parser.listMissingBracket"), t("parser.listMissingBracketHint"));
    return {
      kind: "list",
      items,
      itemSpans,
      span: { start: open.span.start, end: close.span.end },
    };
  }

  private parseDict(): DictExpr {
    const open = this.next();
    const entries: DictEntry[] = [];
    if (!this.at("}")) {
      while (true) {
        const key = this.parseExpr(0);
        this.expect(":", t("parser.dictMissingColon"), t("parser.dictMissingColonHint"));
        const value = this.parseExpr(0);
        entries.push({
          key,
          value,
          span: { start: key.span.start, end: value.span.end },
        });
        if (this.at(",")) {
          this.next();
          if (this.at("}")) break;
          continue;
        }
        break;
      }
    }
    const close = this.expect("}", t("parser.dictMissingBrace"), t("parser.dictMissingBraceHint"));
    return {
      kind: "dict",
      entries,
      span: { start: open.span.start, end: close.span.end },
    };
  }
}

/** Internal control-flow marker; never escapes parseProgram. */
class DiagnosticStop extends Error {}

/** Parses a complete program in one mode. */
export function parse(source: string, mode: ReplMode = "math"): ParseResult {
  const { tokens, diagnostics } = lex(source);
  const parser = new Parser(tokens, mode, [...diagnostics]);
  const program = parser.parseProgram();
  return { program, diagnostics: diagnosticsFrom(parser) };
}

// The parser owns a mutable diagnostic array; expose it without widening the
// public Parser class.
function diagnosticsFrom(parser: Parser): Diagnostic[] {
  return (parser as unknown as { diagnostics: Diagnostic[] }).diagnostics;
}

/** Convenience: parse a single expression (used by tests / preview helpers). */
export function parseExpression(source: string, mode: ReplMode = "math"): {
  expr: Expr | null;
  diagnostics: readonly Diagnostic[];
} {
  const result = parse(source, mode);
  const first = result.program.statements[0];
  if (first === undefined) return { expr: null, diagnostics: result.diagnostics };
  if (first.kind === "expr") return { expr: first.expr, diagnostics: result.diagnostics };
  return { expr: null, diagnostics: result.diagnostics };
}
