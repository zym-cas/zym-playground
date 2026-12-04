/**
 * Sheet content shipped with the app: the first-run starter document and the
 * four example workbooks offered by the 示例 menu.
 *
 * Kept as plain strings so the Worker and the tests can evaluate exactly what
 * the menu inserts.
 */

import type { ReplMode } from "./lang/ast.ts";

export interface SheetExample {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly mode: ReplMode;
  readonly source: string;
}

/** Shown on first visit (no cached document). */
export const STARTER_SHEET = `# 左边写算式，右边实时出公式；改任意一行，整页联动
r = 3
circle = pi * r^2
diff(x^3 - 3*x + 1, x)
integrate(3*x^2 - 3, x)
sol = solve_system([x + y == 10, x - y == 2], [x, y])
subs(x^2 + y^2, sol[0])`;

export const SHEET_EXAMPLES: readonly SheetExample[] = [
  {
    id: "equations",
    title: "方程组与代换验算",
    description: "列出方程、求解、回代验算",
    mode: "math",
    source: `# 联立方程：先写方程，再求解，最后代入验算
eq1 = x + y == 10
eq2 = x - y == 2
sol = solve_system([eq1, eq2], [x, y])
subs(x^2 + y^2, sol[0])`,
  },
  {
    id: "calculus",
    title: "微积分推导",
    description: "求导、积分、极限与级数",
    mode: "math",
    source: `# 微积分：求导、积分、极限与级数展开
f = x^3 - 3*x + 1
diff(f, x)
integrate(3*x^2 - 3, x)
limit(sin(x)/x, x, 0)
series(cos(x), x, 0, 6)`,
  },
  {
    id: "matrix",
    title: "符号矩阵运算",
    description: "逆矩阵、行列式与特征多项式",
    mode: "math",
    source: `# 符号矩阵：逆矩阵、行列式与特征多项式
A = [[1, x], [0, 1]]
A^-1
det(A)
charpoly(A, lam)`,
  },
  {
    id: "circuit",
    title: "电路并联与阻抗化简",
    description: "R1 || R2、并联折叠与展开",
    mode: "circuit",
    source: `# 电路并联：并联折叠与阻抗展开
R1 = 10
R2 = 20
R1*R2/(R1 + R2)
a || b
expand_parallel((a || b) || c)`,
  },
];

export const EXAMPLE_QUERY_KEY = "zym-sheet";

/** The 12-line acceptance sheet: fractions + 3×3 matrix + Chinese comment. */
export const ACCEPTANCE_SHEET = `# 验收：繁分式、矩阵与中文注释共存的演算本
R1 = 2
R2 = 3
R3 = 6
R1 || R2 || R3
expand_parallel(a || b || c)
A = [[1, x, 0],
     [0, 1, x],
     [x, 0, 1]]
A^-1
det(A)
charpoly(A, lam)`;