# Zym REPL Syntax v1.0

这套规范定位为 **Zym REPL Syntax v1.0**：核心原则是**表达式层直接复用 `zym-syntax` 的中缀语法与精度语义，前端只实现极薄的“行级语句、容器字面量、命令调度与静态校验层”**，避免维护两套冲突的数学解析器。

---

## 1. 词法规则与四类命名空间（冲突标红依据）

### 1.1 合法标识符与字面量

* **标识符**：支持 ASCII 字母/下划线开头、带下标写法以及 Unicode 数学符号（如 `x`、`R1`、`R_1`、`gm`、`ω_0`、`R_α`），与 `zym-syntax` 词法完全一致。
* **历史结果引用**：`_` 指向最近一次输出；`_1`、`_2`、… 指向对应 `In [n]` 的输出 `Out[n]`（只读，不可赋值）。
* **精确数值字面量**：任意长度整数、小数与科学计数法均默认按**精确整数/有理数**解析（例如 `0.25` $\to$ `1/4`，`1.5e-3` $\to$ `3/2000`），不经有损 `f64` 截断。
* **注释**：`#` 到行尾为注释，执行时忽略。

### 1.2 免声明符号与冲突校验规则

未出现在以下保留词表中的标识符，**自动作为自由符号（Symbol）参与计算**，无需提前声明；编辑器按 4 类命名空间做实时着色与校验：

| 命名空间 | 成员示例 | 编辑器配色 | 冲突 / 校验规则（实时标红或标黄） |
| --- | --- | --- | --- |
| **1. REPL 关键字与 CAS 命令** | `assume`, `del`, `reset`, `mode`, `simplify`, `diff`, `solve` | 蓝色粗体 | **红线报错**：禁止赋值（`diff = 1`）；禁止不带括号当符号用（`diff + x`）。 |
| **2. 内置数学函数** | `sin`, `cos`, `exp`, `log`, `ln`, `sqrt`, `abs`, `parallel`, `RootOf` | 蓝色 | **红线报错**：禁止赋值（`sin = 2`）；禁止裸露参与运算（`sin * x` 提示“是否想写 `sin(x)`”）。 |
| **3. 内置常量** | `pi`, `e`/`E`, `i`/`I`, `oo`/`inf`, `zoo`, `nan`, `EulerGamma`, `Catalan`, `GoldenRatio` | 紫色 | **红线报错**：禁止赋值（`pi = 3`）。其中 `i` 在电路模式下退化为普通符号（电流）。 |
| **4. 用户变量与自由符号** | `f`, `H`, `x`, `R_1`, `M` | 变量青色 / 自由符号默认色 | **黄线提醒**：若符号名后紧跟括号（如 `x(y + 1)`），因 `zym-syntax` 会将其解析为自定义函数调用而非乘法，标黄提示“若是乘法请写 `x * (y + 1)`”。 |

> 若确实需要把与保留字同名的字符当作普通符号使用，沿用 `zym-syntax` 的反引号转义写法（如 ``i``、``e``）。

---

## 2. 行级语句语法（EBNF）

REPL 每次按 `Enter` 读取一条完整语句；若括号 `()` / `[]` / `{}` 尚未闭合，则自动续行，闭合后再执行：

```ebnf
line        := ws? ( statement )? ( "#" any* )? ;

statement   := meta_cmd
             | assume_stmt
             | assign_stmt
             | expr ;

meta_cmd    := "reset" | "clear" | "vars"
             | "del" ident ( "," ident )*
             | "mode" ( "math" | "circuit" )
             | "help" ident? ;

assume_stmt := "assume" assume_item ( "," assume_item )*
             | "unassume" ident ( "," ident )* ;

assume_item := ident ( ">" | ">=" | "<" | "<=" | "!=" ) "0"
             | ident ":" pred ( "&" pred )* ;

assign_stmt := ident "=" expr ;
```

### 语句语义说明

* **赋值 `=` vs 方程 `==`**：单个 `=` 仅用于变量绑定（如 `f = x^2 - 1`）；数学等式统一用 `==`（如 `solve(x^2 == 4, x)`），避免与赋值歧义。
* **假设语句 `assume`**：支持两种直觉写法，直接映射到 `zym-core` 的 12 个假设位标记：
  * 关系简写：`assume x > 0`（`positive`）、`assume x >= 0`（`nonnegative`）、`assume x < 0`（`negative`）、`assume x <= 0`（`nonpositive`）、`assume x != 0`（`nonzero`）。
  * 谓词写法：`assume n: integer & positive, a: real`（完整支持 `real`, `complex`, `integer`, `rational`, `positive`, `nonnegative`, `negative`, `nonpositive`, `nonzero`, `finite`, `even`, `odd`）。
  * 矛盾假设（如同时声明 `positive` 与 `negative`）由底层直接报错拒收。
* **模式切换 `mode`**：
  * `mode math`（默认）：`i` / `I` 为虚数单位，`e` / `E` 为自然常数，`||` 为逻辑或（并联使用 `parallel(a, b)`）。
  * `mode circuit`：对应 `ParseConfig::circuit()`，`||` 启用为电路并联运算符，同时 `i` 释放为普通符号（电流），输出默认也走电路并联格式。

---

## 3. 表达式、容器字面量与运算符优先级

数学表达式优先级与 `zym-syntax` 保持 **100% 一致**，仅在容器字面量上扩展列表、矩阵和替换字典：

### 3.1 运算符优先级表（从低到高）

| 优先级 | 类别 | 运算符 | 结合性 | 关键语义示例 |
| --- | --- | --- | --- | --- |
| 1 | 关系 | `==` `!=` `<` `<=` `>` `>=` | 非结合 | `x^2 < 4` 生成 `Relation` 节点，可直接喂给 `solve` |
| 2 | 加减 | `+` `-` | 左结合 | `a - b - c` $\equiv$ `(a - b) - c` |
| 3 | 并联（仅电路模式） | `\|\|` | 左结合 | 优先级严格介于 `+` 与 `*` 之间：`R1 + R2 \|\| R3` $\equiv$ `R1 + (R2 \|\| R3)` |
| 4 | 乘除与隐式乘法 | `*` `/` 及隐式乘 | 左结合 | 支持 `2x`, `2(x+1)`, `(x+1)(x-1)`, `2 sin(x)`；`f(x)` 恒为函数调用 |
| 5 | 一元正负 | `+x` `-x` | 右结合 | 绑定**弱于幂运算**：`-x^2` $\equiv$ `-(x^2)`，`-2^3` $\equiv$ `-8` |
| 6 | 幂运算 | `^` `**` | 右结合 | `a^b^c` $\equiv$ `a^(b^c)`；`x^-2` $\equiv$ `x^(-2)` |
| 7 | 原子与调用 | 字面量、符号、`(e)`、`fn(...)`、`M[i, j]` | — | `sqrt(x)` 与 `x^(1/2)` 在底层为独立节点，保留原意 |

### 3.2 容器与快捷字面量

* **列表**：`[e1, e2, ...]` — 用于方程组、变量组、多项式列表（如 `groebner([x^2 - y, y^2 - x], [x, y])`）。
* **矩阵**：二维嵌套列表 `[[a, b], [c, d]]` 或 `Matrix([[a, b], [c, d]])` — 当所有元素为整数且传给整矩阵函数（如 `hnf`/`snf`/`lll`）时自动按 `IntMatrix` 处理，否则构建符号矩阵 `SymMatrix`。
* **矩阵索引**：`M[r, c]`（0-based，支持负索引如 `M[-1, 0]`）。
* **替换映射**：`{x: 2, y: a + 1}` — 专用于 `subs(expr, {x: 2, y: a + 1})` 或 `xreplace(expr, ...)`。

---

## 4. 内置函数与命令全表（同时驱动候选框与签名提示）

所有函数**支持任意嵌套组合**（例如 `factor(diff(x^4 - 2*x^2, x))` 或 `simplify(integrate(sin(x)^2, x) + cos(2*x)/4)`），均按自底向上求值。

### 4.1 数学函数与常量（直通 `zym-syntax`）

* **三角与反三角**：`sin(x)`, `cos(x)`, `tan(x)`, `cot(x)`, `sec(x)`, `csc(x)`, `asin(x)` / `arcsin(x)`, `atan(x)` / `arctan(x)`。
* **双曲、指对与根式**：`sinh(x)`, `cosh(x)`, `tanh(x)`, `exp(x)`, `log(x)` / `ln(x)`, `sqrt(x)`, `abs(x)`。
* **结构与特殊构造**：`parallel(z1, z2, ...)`, `RootOf(poly, var, index)`。
* **常量**：`pi`, `e` (`E`), `i` (`I`), `oo` (`inf`, `infinity`), `neginfinity`, `zoo`, `nan`, `EulerGamma`, `Catalan`, `GoldenRatio`。

### 4.2 化简与代数变换

| 命令与签名 | 说明 | 示例 |
| --- | --- | --- |
| `simplify(expr)` | 综合符号化简（含三角/代数策略） | `simplify(sin(x)^2 + cos(x)^2)` |
| `simplify_fast(expr)` | 严格零膨胀单调快化简 | `simplify_fast(x + x + 0)` |
| `expand(expr)` | 多项式/乘积展开 | `expand((x + y)^3)` |
| `factor(expr)` | 不可约因式分解 | `factor(x^4 - 1)` |
| `factor_list(expr)` | 返回 `(单位, [(因子, 重数)])` | `factor_list(2*x^2 - 2)` |
| `cancel(expr)` / `cancel_exact(expr)` | 有理分式约分（带保护 / 无上限） | `cancel((x^2 - 1)/(x - 1))` |
| `rat_normal(expr)` | 幂等有理规范形（展平嵌套分式并正号化分母） | `rat_normal(1/(1 + 1/x))` |
| `together(expr)` / `apart(expr, x)` | 通分 / 部分分式分解 | `apart(1/(x^2 - 1), x)` |
| `collect(expr, x)` | 按变量幂次合并同类项 | `collect(a*x^2 + b*x^2 + x, x)` |
| `trigsimp(expr)` / `fu(expr)` | 三角化简 / Fu 策略三角化简 | `fu(sin(x)*cos(x))` |
| `powsimp(expr)` / `powdenest(expr)` | 幂合并 / 嵌套幂化简 | `powsimp(x^a * x^b)` |
| `logcombine(expr)` / `expand_log(expr)` | 对数合并 / 对数展开 | `logcombine(log(a) + log(b))` |
| `radsimp(expr)` / `sqrtdenest(expr)` | 分母有理化 / 嵌套根式化简 | `sqrtdenest(sqrt(3 + 2*sqrt(2)))` |
| `nsimplify(expr)` | 近似小数识别为精确有理数/常数 | `nsimplify(0.333333333333)` |
| `refine(expr)` | 结合 `assume` 假设做严格条件化简 | `refine(sqrt(x^2))` |

### 4.3 微积分

| 命令与签名 | 说明 | 示例 |
| --- | --- | --- |
| `diff(expr, x, n=1)` | 符号求导（支持高阶） | `diff(sin(x^2), x)`、`diff(exp(2*x), x, 3)` |
| `integrate(expr, x)` | 不定积分（非初等时诚实返回惰性积分） | `integrate(x * exp(x), x)` |
| `integrate(expr, x, lo, hi)` | 定积分与广义积分 | `integrate(1/(1 + x^2), x, 0, oo)` |
| `limit(expr, x, pt, dir="+-")` | Gruntz 极限（`dir` 可选 `"+"`, `"-"`, `"+-"`） | `limit(sin(x)/x, x, 0)`、`limit(1/x, x, 0, "+")` |
| `series(expr, x, x0=0, order=6)` | 泰勒/洛朗级数展开（含 $O(\cdot)$ 余项） | `series(sin(x), x, 0, 8)` |
| `series_terms(expr, x, x0=0, deg=6)` | 展开到指定次数并去掉 $O(\cdot)$ 余项 | `series_terms(exp(x), x, 0, 4)` |
| `sum(expr, k, lo, hi)` / `summation(...)` | 多项式与 Gosper 超几何符号求和 | `sum(1/(k*(k+1)), k, 1, n)` |

### 4.4 方程、多项式与 Gröbner 基

| 命令与签名 | 说明 | 示例 |
| --- | --- | --- |
| `solve(eq_or_expr, x)` | 解方程（支持 `==` 与不等式 `<`/`>`/`<=`/`>=`，5 次以上输出 `RootOf`） | `solve(x^3 - 1, x)`、`solve(x^2 < 4, x)` |
| `solve([eq1, ...], [x, ...])` | 解线性/多项式方程组（或显式调用 `solve_system` / `solve_parametric`） | `solve([x + y == 3, x - y == 1], [x, y])` |
| `roots(poly, x)` | 返回带重数的根列表 | `roots((x - 1)^2 * (x + 2), x)` |
| `poly_coeffs(poly, x)` | 按降幂返回符号系数列表 | `poly_coeffs(a*x^2 + b*x + c, x)` |
| `groebner([p1, ...], [x, ...], order="grevlex")` | 计算 Gröbner 基（`order`: `grevlex`/`lex`/`grlex`） | `groebner([x^2 - y, y^2 - x], [x, y])` |

### 4.5 线性代数、电路与工具

| 分类 | 命令与签名 | 说明 |
| --- | --- | --- |
| **矩阵** | `det(M)`, `inv(M)`, `rref(M)`, `rank(M)`, `transpose(M)`, `nullspace(M)`, `charpoly(M, lam)` | 符号矩阵运算；支持 `M1 * M2`、`M1 + M2`、`M^k` |
| **整矩阵** | `hnf(M)`, `snf(M)`, `lll(M)` | Hermite / Smith 标准形与 LLL 格基规约 |
| **电路** | `fold_parallel(expr)`, `expand_parallel(expr)` | 阻抗并联折叠与展开 |
| **替换/求值** | `subs(expr, x, val)` / `subs(expr, {x: v1, ...})`, `xreplace(expr, {old: new})` | 代数代换与 DAG 精确结构替换 |
| **数值/精度** | `N(expr, dps=15)` / `evalf(expr, dps=15)` | 高精度数值求值（支持 `RootOf` 任意精度求根） |
| **假设查询** | `ask(expr, pred)` | 三值查询，输出 `True` / `False` / `Unknown` |
| **LaTeX 互操作** | `from_latex("...")`, `latex(expr)` | 直接把 LaTeX 串解析为表达式，或输出原生 LaTeX 文本 |

---

## 5. 求值语义与 4 个关键边界约定

1. **变量采用“及早绑定（Eager Binding）”**：执行 `f = x^2 + 1` 后，`f` 保存的是当前表达式值；后续再执行 `x = 3`，**不会**反向改变 `f`，且 `x = x + 1` 合法（先用旧环境求值右侧，再更新绑定）。
2. **绑定变量进入绑定参数位时的保护**：若用户此前执行过 `x = 3`，之后又敲 `diff(x^2, x)` 或 `integrate(sin(x), x)`，对要求“符号变量”的第 2 参数位，REPL 拦截并给出友好提示：`x 当前被赋值为 3，不能作为求导变量；请执行 del x 清除绑定或改用其他符号`。
3. **自动展开但不强行过度化简**：输入纯表达式如 `x + x` 时，只走 `zym-core` 的规范化合并（输出 `2x`）；不自动触发昂贵的 `factor`/`fu`/`expand`，避免用户想看 `(x + 1)^5` 时被擅自展开刷屏。
4. **双输出与惰性回退诚实可见**：当积分、极限或求和不存在初等闭式解时（如 `integrate(exp(-x^2), x)`），按 Zym 的诚实语义直接渲染出对应的惰性 LaTeX 符号（$\int e^{-x^2}\,dx$），并附带一行浅灰提示（如 `无初等闭式解，已保持符号形式`）。

---

要不要下一步直接基于这份规范，帮你写 **前端 REPL 求值调度器 + 函数注册表（同时驱动 CodeMirror 6 候选框和冲突标红）的 TypeScript 代码骨架**？
