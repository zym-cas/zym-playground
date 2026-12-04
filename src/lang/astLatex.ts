/**
 * Pure, synchronous AST → LaTeX conversion.
 *
 * This drives the input preview and never touches Wasm, the Worker or the
 * session environment. It is deliberately precedence-aware so the preview
 * matches the parsed tree (`-x^2` renders as `-x^{2}`, not `(-x)^{2}`).
 */

import type {
  Expr,
  Program,
  Statement,
  BinaryExpr,
  RelationExpr,
  UnaryExpr,
} from "./ast.ts";

const GREEK: Readonly<Record<string, string>> = {
  alpha: "\\alpha",
  beta: "\\beta",
  gamma: "\\gamma",
  delta: "\\delta",
  epsilon: "\\epsilon",
  zeta: "\\zeta",
  eta: "\\eta",
  theta: "\\theta",
  iota: "\\iota",
  kappa: "\\kappa",
  lambda: "\\lambda",
  mu: "\\mu",
  nu: "\\nu",
  xi: "\\xi",
  omicron: "\\omicron",
  pi: "\\pi",
  rho: "\\rho",
  sigma: "\\sigma",
  tau: "\\tau",
  upsilon: "\\upsilon",
  phi: "\\phi",
  chi: "\\chi",
  psi: "\\psi",
  omega: "\\omega",
  Γ: "\\Gamma",
  Δ: "\\Delta",
  Θ: "\\Theta",
  Λ: "\\Lambda",
  Ξ: "\\Xi",
  Π: "\\Pi",
  Σ: "\\Sigma",
  Υ: "\\Upsilon",
  Φ: "\\Phi",
  Ψ: "\\Psi",
  Ω: "\\Omega",
  α: "\\alpha",
  β: "\\beta",
  γ: "\\gamma",
  δ: "\\delta",
  ε: "\\epsilon",
  ζ: "\\zeta",
  η: "\\eta",
  θ: "\\theta",
  ι: "\\iota",
  κ: "\\kappa",
  λ: "\\lambda",
  μ: "\\mu",
  ν: "\\nu",
  ξ: "\\xi",
  π: "\\pi",
  ρ: "\\rho",
  σ: "\\sigma",
  τ: "\\tau",
  υ: "\\upsilon",
  φ: "\\phi",
  χ: "\\chi",
  ψ: "\\psi",
  ω: "\\omega",
};

const FUNCTION_LATEX: Readonly<Record<string, string>> = {
  sin: "\\sin",
  cos: "\\cos",
  tan: "\\tan",
  cot: "\\cot",
  sec: "\\sec",
  csc: "\\csc",
  asin: "\\arcsin",
  arcsin: "\\arcsin",
  atan: "\\arctan",
  arctan: "\\arctan",
  sinh: "\\sinh",
  cosh: "\\cosh",
  tanh: "\\tanh",
  exp: "\\exp",
  log: "\\log",
  ln: "\\ln",
  sqrt: "\\sqrt",
  abs: "\\left|",
  det: "\\det",
  max: "\\max",
  min: "\\min",
};

/** Renders a single identifier as LaTeX (subscripts, primes, Greek). */
export function identLatex(name: string): string {
  let body = name;
  const underscore = body.indexOf("_");
  let subscript: string | null = null;
  if (underscore > 0) {
    subscript = body.slice(underscore + 1);
    body = body.slice(0, underscore);
  }

  let rendered: string;
  if (GREEK[body] !== undefined) rendered = GREEK[body]!;
  else if (/^[A-Za-z]+$/.test(body)) rendered = body;
  else rendered = `\\mathrm{${escapeText(body)}}`;

  if (subscript !== null && subscript !== "") {
    rendered += `_{${escapeText(subscript)}}`;
  }
  return rendered;
}

function escapeText(text: string): string {
  return text.replace(/[{}\\%$&#^_~]/g, (character) => `\\${character}`);
}

function escapeLatexText(text: string): string {
  return text.replace(/[\\{}%$&#^_~]/g, (character) => `\\${character}`);
}

function numberLatex(raw: string): string {
  const match = /^([0-9]+(?:\.[0-9]+)?)[eE]([+-]?[0-9]+)$/.exec(raw);
  if (match !== null) {
    const mantissa = match[1]!;
    const exponent = String(Number(match[2]));
    return `${mantissa}\\times 10^{${exponent}}`;
  }
  return raw;
}

/** Precedence values for parenthesisation. */
function precedence(expr: Expr): number {
  switch (expr.kind) {
    case "relation":
      return 1;
    case "binary":
      if (expr.operator === "+" || expr.operator === "-") return 2;
      if (expr.operator === "||") return 3;
      if (expr.operator === "*" || expr.operator === "/") return 4;
      return 5;
    case "unary":
      return 4;
    default:
      return 6;
  }
}

function needsParens(child: Expr, parent: number): boolean {
  return precedence(child) < parent;
}

function wrap(expr: Expr, parent: number): string {
  const latex = exprLatex(expr);
  return needsParens(expr, parent) ? `\\left(${latex}\\right)` : latex;
}

function binaryLatex(expr: BinaryExpr): string {
  const op = expr.operator;
  const prec = precedence(expr);

  if (op === "/") {
    return `\\frac{${exprLatex(expr.left)}}{${exprLatex(expr.right)}}`;
  }
  if (op === "^" || op === "**") {
    return `{${wrap(expr.left, prec)}}^{${exprLatex(expr.right)}}`;
  }
  if (op === "||") {
    return `${wrap(expr.left, prec)}\\parallel ${wrap(expr.right, prec)}`;
  }
  if (op === "*") {
    return `${wrap(expr.left, prec)}\\cdot ${wrap(expr.right, prec)}`;
  }
  // + / -
  return `${wrap(expr.left, prec)} ${op} ${wrap(expr.right, prec)}`;
}

function unaryLatex(expr: UnaryExpr): string {
  if (expr.operator === "+") return `+${wrap(expr.operand, precedence(expr))}`;
  return `-${wrap(expr.operand, precedence(expr))}`;
}

function relationLatex(expr: RelationExpr): string {
  const op =
    expr.operator === "=="
      ? "="
      : expr.operator === "!="
        ? "\\ne"
        : expr.operator === "<="
          ? "\\le"
          : expr.operator === ">="
            ? "\\ge"
            : expr.operator;
  return `${wrap(expr.left, 1)} ${op} ${wrap(expr.right, 1)}`;
}

/** Expression → LaTeX. */
export function exprLatex(expr: Expr): string {
  switch (expr.kind) {
    case "number":
      return numberLatex(expr.raw);
    case "ident":
      return identLatex(expr.name);
    case "hist":
      return expr.target === "last" ? "\\text{Out}" : `\\text{Out}_{${expr.target}}`;
    case "string":
      return `\\text{“${escapeLatexText(expr.value)}”}`;
    case "group":
      return `\\left(${exprLatex(expr.expression)}\\right)`;
    case "unary":
      return unaryLatex(expr);
    case "binary":
      return binaryLatex(expr);
    case "relation":
      return relationLatex(expr);
    case "call": {
      const known = FUNCTION_LATEX[expr.callee.name];
      const args = expr.args.map((arg) => exprLatex(arg)).join(",\\;");
      if (expr.callee.name === "sqrt" && expr.args.length === 1) {
        return `\\sqrt{${exprLatex(expr.args[0]!)}}`;
      }
      if (expr.callee.name === "abs" && expr.args.length === 1) {
        return `\\left|${exprLatex(expr.args[0]!)}\\right|`;
      }
      if (known !== undefined && expr.args.length === 1) {
        return `${known}\\left(${args}\\right)`;
      }
      return `\\operatorname{${escapeText(expr.callee.name)}}\\left(${args}\\right)`;
    }
    case "member": {
      const prop = expr.property;
      if (prop === "T") return `{${wrap(expr.object, 6)}}^{T}`;
      return `${wrap(expr.object, 6)}_{\\mathrm{${escapeText(prop)}}}`;
    }
    case "index":
      return `${wrap(expr.object, 6)}_{${expr.indices.map((item) => exprLatex(item)).join(",\\;")}}`;
    case "list": {
      if (expr.items.length === 0) return "\\left[\\right]";
      return `\\left[${expr.items.map((item) => exprLatex(item)).join(",\\;")}\\right]`;
    }
    case "dict": {
      const entries = expr.entries
        .map((entry) => `${exprLatex(entry.key)} = ${exprLatex(entry.value)}`)
        .join(",\\;");
      return `\\left\\{${entries}\\right\\}`;
    }
  }
}

/** Statement → LaTeX (the input line, not the evaluated value). */
export function statementLatex(statement: Statement): string {
  switch (statement.kind) {
    case "expr":
      return exprLatex(statement.expr);
    case "assign":
      return `${identLatex(statement.name.name)} = ${exprLatex(statement.value)}`;
    case "fn_def": {
      const params = statement.params.map((param) => identLatex(param.name)).join(", ");
      return `${identLatex(statement.name.name)}\\left(${params}\\right) \\mapsto ${exprLatex(statement.body)}`;
    }
    case "meta":
      return `\\text{${statement.command}}`;
    case "del":
      return `\\text{del}\\;${statement.names.map((name) => identLatex(name.name)).join(", ")}`;
    case "mode":
      return `\\text{mode ${statement.mode}}`;
    case "help":
      return `\\text{help${statement.topic === null ? "" : ` ${statement.topic}`}}`;
    case "assume":
      return `\\text{assume}\\;${statement.items
        .map((item) =>
          item.kind === "relation"
            ? `${identLatex(item.symbol.name)} ${item.relation} 0`
            : `${identLatex(item.symbol.name)}: ${item.predicates.map((predicate) => predicate.name).join(" \\& ")}`,
        )
        .join(",\\;")}`;
    case "unassume":
      return `\\text{unassume}\\;${statement.names.map((name) => identLatex(name.name)).join(", ")}`;
  }
}

/** Whole program → LaTeX (semicolon-separated statements). */
export function programLatex(program: Program): string {
  return program.statements.map((statement) => statementLatex(statement)).join(";\\quad ");
}

/** Uniform entry point used by the preview and by tests. */
export function astToLatex(node: Program | Statement | Expr): string {
  if ("statements" in node) return programLatex(node);
  if ("kind" in node && (node.kind === "expr" || node.kind === "assign" || node.kind === "fn_def" || node.kind === "meta" || node.kind === "del" || node.kind === "mode" || node.kind === "help" || node.kind === "assume" || node.kind === "unassume")) {
    return statementLatex(node);
  }
  return exprLatex(node as Expr);
}
