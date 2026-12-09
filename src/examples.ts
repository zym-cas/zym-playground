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
    id: "plot3d",
    title: "3D 曲面、极坐标与等高线",
    description: "波动曲面、玫瑰线与鞍面等高线，全部实时调参",
    mode: "math",
    source: `# 3D 曲面：波动曲面，拖动 t 实时变形
plot3d(sin(sqrt(x^2 + y^2) - t), x, -6, 6, y, -6, 6, {t: 0})
# 极坐标：玫瑰线与参考圆
polar([1 + a*cos(3*theta), 1.5], theta, 0, 2*pi, {a: 0.6})
# 等高线：鞍面
contour(x^2 - y^2 + a*x*y, x, -5, 5, y, -5, 5, {a: 0.3})`,
  },
  {
    id: "plot",
    title: "函数图像与交互调参",
    description: "多曲线叠加、自由参数滑块与实时缩放",
    mode: "math",
    source: `# 函数图像：拖动下方滑块，曲线与导数实时联动
plot([a * exp(-b*x) * sin(w*x), a * exp(-b*x)], x, 0, 15, {a: 1, b: 0.25, w: 3})
diff(a * exp(-b*x) * sin(w*x), x)
plot([a * exp(-b*x) * sin(w*x), diff(a * exp(-b*x) * sin(w*x), x)], x, 0, 15, {a: 1, b: 0.25, w: 3})`,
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
expand_parallel((a || b) || c)
del R1, R2
H = 1/(1 + s*(R1*R2/(R1 + R2))*C)
bode(H, s, 10, 1e6, {R1: 1000, R2: 2000, C: 1e-7})`,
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