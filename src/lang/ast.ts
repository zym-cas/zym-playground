/**
 * Span-carrying AST for ZymLang v2.0.
 *
 * The parser produces only these nodes; the evaluator never re-parses text and
 * never rewrites strings. Operator precedence decisions are already baked into
 * `BinaryExpr` / `UnaryExpr` shapes here.
 */

import type { Span } from "./span.ts";

export type ReplMode = "math" | "circuit";

export type RelationOperator = "==" | "!=" | "<" | "<=" | ">" | ">=";
export type BinaryOperator = "+" | "-" | "*" | "/" | "^" | "**" | "||";
export type UnaryOperator = "+" | "-";

export interface NumberLiteral {
  readonly kind: "number";
  /** Exact source text; never converted through f64. */
  readonly raw: string;
  readonly span: Span;
}

export interface Ident {
  readonly kind: "ident";
  readonly name: string;
  /** Backtick-escaped identifiers are always plain symbols. */
  readonly escaped: boolean;
  readonly span: Span;
}

export interface HistRef {
  readonly kind: "hist";
  /** `_` is `"last"`, `_n` is `n`. */
  readonly target: "last" | number;
  readonly raw: string;
  readonly span: Span;
}

export interface StringLiteral {
  readonly kind: "string";
  readonly value: string;
  readonly raw: string;
  readonly span: Span;
}

export interface UnaryExpr {
  readonly kind: "unary";
  readonly operator: UnaryOperator;
  readonly operand: Expr;
  readonly span: Span;
}

export interface BinaryExpr {
  readonly kind: "binary";
  readonly operator: BinaryOperator;
  readonly left: Expr;
  readonly right: Expr;
  /** True when the `*` node came from juxtaposition (`2x`, `2(x+1)`). */
  readonly implicit: boolean;
  readonly span: Span;
}

export interface RelationExpr {
  readonly kind: "relation";
  readonly operator: RelationOperator;
  readonly left: Expr;
  readonly right: Expr;
  readonly span: Span;
}

export interface CallExpr {
  readonly kind: "call";
  readonly callee: Ident;
  readonly args: readonly Expr[];
  /** Span of the opening `(`; used by the signature bar. */
  readonly openParenSpan: Span;
  /** One span per argument, in source order. */
  readonly argSpans: readonly Span[];
  readonly span: Span;
}

export interface MemberExpr {
  readonly kind: "member";
  readonly object: Expr;
  readonly property: string;
  readonly propertySpan: Span;
  readonly span: Span;
}

export interface IndexExpr {
  readonly kind: "index";
  readonly object: Expr;
  readonly indices: readonly Expr[];
  readonly indexSpans: readonly Span[];
  readonly span: Span;
}

export interface ListExpr {
  readonly kind: "list";
  readonly items: readonly Expr[];
  readonly itemSpans: readonly Span[];
  readonly span: Span;
}

export interface DictEntry {
  readonly key: Expr;
  readonly value: Expr;
  readonly span: Span;
}

export interface DictExpr {
  readonly kind: "dict";
  readonly entries: readonly DictEntry[];
  readonly span: Span;
}

export interface GroupExpr {
  readonly kind: "group";
  readonly expression: Expr;
  readonly span: Span;
}

export type Expr =
  | NumberLiteral
  | Ident
  | HistRef
  | StringLiteral
  | UnaryExpr
  | BinaryExpr
  | RelationExpr
  | CallExpr
  | MemberExpr
  | IndexExpr
  | ListExpr
  | DictExpr
  | GroupExpr;

// ─────────────────────────────────────────────────────────────────────────────
// Statements
// ─────────────────────────────────────────────────────────────────────────────

export interface ExprStatement {
  readonly kind: "expr";
  readonly expr: Expr;
  readonly span: Span;
}

export interface AssignStatement {
  readonly kind: "assign";
  readonly name: Ident;
  readonly value: Expr;
  readonly span: Span;
}

export interface FnDefStatement {
  readonly kind: "fn_def";
  readonly name: Ident;
  readonly params: readonly Ident[];
  readonly body: Expr;
  readonly span: Span;
}

export type MetaCommand = "reset" | "clear" | "vars";

export interface MetaStatement {
  readonly kind: "meta";
  readonly command: MetaCommand;
  readonly span: Span;
}

export interface DelStatement {
  readonly kind: "del";
  readonly names: readonly Ident[];
  readonly span: Span;
}

export interface ModeStatement {
  readonly kind: "mode";
  readonly mode: ReplMode;
  readonly span: Span;
}

export interface HelpStatement {
  readonly kind: "help";
  readonly topic: string | null;
  readonly span: Span;
}

export type AssumeRelation = ">" | ">=" | "<" | "<=" | "!=";

export interface AssumeRelationItem {
  readonly kind: "relation";
  readonly symbol: Ident;
  readonly relation: AssumeRelation;
  readonly span: Span;
}

export interface AssumePredicateItem {
  readonly kind: "predicate";
  readonly symbol: Ident;
  readonly predicates: readonly Ident[];
  readonly span: Span;
}

export type AssumeItem = AssumeRelationItem | AssumePredicateItem;

export interface AssumeStatement {
  readonly kind: "assume";
  readonly items: readonly AssumeItem[];
  readonly span: Span;
}

export interface UnassumeStatement {
  readonly kind: "unassume";
  readonly names: readonly Ident[];
  readonly span: Span;
}

export type Statement =
  | ExprStatement
  | AssignStatement
  | FnDefStatement
  | MetaStatement
  | DelStatement
  | ModeStatement
  | HelpStatement
  | AssumeStatement
  | UnassumeStatement;

export interface Program {
  readonly statements: readonly Statement[];
  readonly span: Span;
}

/** The last statement determines which history card the input line shows. */
export function lastStatement(program: Program): Statement | null {
  return program.statements.length === 0
    ? null
    : (program.statements[program.statements.length - 1] ?? null);
}
