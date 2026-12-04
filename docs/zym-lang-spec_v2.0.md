# ZymLang Language Specification v2.0 (Zym Playground Runtime Spec)

> **定位**：面向 `zym-playground` 的轻量、严谨、强类型分派的交互式符号计算语言规范。  
> **目标**：彻底消除基于正则切分与字符串拼接的脆弱行为，使符号表达式、方程、不等式、矩阵、列表、字典与用户函数均成为运行时一等公民，并与底层 `zym-wasm` 引擎精确解耦。

---

## 0. 架构红线与四段式执行管线

解释器前端与 Worker 运行时必须严格遵循以下 4 阶段单向管线，**严禁在任何阶段使用正则切分语句或通过字符串拼接重新调用 `ctx.parse()` 来实现变量替换与函数求值**：

```text
Source Text
  │
  ▼ [1. Lexer]           词法分析 → Token[]（所有 Token 携带 UTF-16 Span { start, end }）
  ▼ [2. Pratt Parser]    递归下降 + 算符优先解析 → Program / Statement / Expr AST（全节点带 Span）
  ▼ [3. Static Analyzer] 静态检查 → Diagnostic[]（驱动 CodeMirror 实时标红/标黄，不触发求值）
  ▼ [4. Evaluator]       大步语义求值器 + 类型归约层 → ZymValue（仅在叶子与算子边界调用 zym-wasm）
```

### 工程不变量

1. **单一真源**：编辑器高亮、冲突标红、候选框补全、参数签名浮条、运行时类型校验必须全部消费同一份 `BuiltinRegistry` 签名元数据。
2. **输入预览与求值分离**：用户输入时的实时 KaTeX 预览仅运行 `Lexer → Pratt Parser → AST-to-LaTeX`（纯前端同步转换，不触发 Wasm 代数计算与环境修改）。
3. **句柄所有权安全**：存入 `Env`（含用户变量与 `_` / `_n` 历史槽位）的所有 `ZymExpr` / `ZymMatrix` 句柄均为不可变共享值；调用任何可能消耗/释放底层 Wasm 对象的接口前，必须由 `zymAdapter` 保证句柄克隆或非破坏性调用。

---

## 1. 词法规范（Lexical Structure）

### 1.1 Token 集合

| 类别 | 词法规则 / 示例 | 说明 |
| --- | --- | --- |
| `Ident` | `[\p{L}_][\p{L}\p{N}_']*` 或反引号转义 ``[^`\r\n]+`` | 支持 ASCII、下标（`R_1`）、素数撇号（`y'`）及 Unicode（`ω_0`, `α`）；反引号转义恒视为普通符号（如 ``i``, ``e``） |
| `HistRef` | `_` 或 `_[1-9][0-9]*` | 历史结果只读引用（最近一次或第 `n` 条输出） |
| `Number` | `[0-9]+`、`[0-9]+\.[0-9]+`、`[0-9]+(\.[0-9]+)?[eE][+-]?[0-9]+` | **精确字面量**：保留原始十进制文本，求值时精确转为 `Int` 或 `Rational`（如 `0.25 -> 1/4`，`1.5e-3 -> 3/2000`），严禁经 `f64` 中转 |
| `String` | `"([^"\] \| \.)*"`或`'([^'\] \|` | （原文截断） |
| `Op` | `+` `-` `*` `/` `^` `**` | （原文截断） |
| `Punct` | `(` `)` `[` `]` `{` `}` `,` `:` `.` `;` | 分隔符、容器定界符、成员访问与语句分隔 |
| `Comment` | `#[^\r\n]*` | 行注释，Lexer 直接跳过（不进入 Parser） |

### 1.2 四类保留命名空间（静态冲突校验依据）

1. **Keywords（语句关键字）**：`assume`, `unassume`, `del`, `reset`, `clear`, `vars`, `mode`, `help`, `true`, `false`。
2. **Builtin Functions（内置命令与数学函数）**：见第 7 节全表（如 `sin`, `cos`, `diff`, `solve_system`, `Matrix` 等）。
3. **Builtin Constants（内置常量）**：`pi`, `e`, `E`, `i`, `I`, `oo`, `inf`, `infinity`, `neginfinity`, `zoo`, `nan`, `EulerGamma`, `Catalan`, `GoldenRatio`。
   * **模式例外**：在 `mode circuit` 下，小写 `i` 从常量命名空间释放，退化为普通自由符号（电流），`I` 仍保留为虚数单位。
4. **Read-only History（只读历史名）**：`_`, `_1`, `_2`, ...

---

## 2. 语法规范（EBNF 与 Pratt 绑定优先级）

### 2.1 语句级 EBNF

支持单行多语句（`;` 分隔）及自动续行（当 `()`, `[]`, `{}` 括号深度 `> 0` 时，编辑器回车自动换行不提交）：

```ebnf
program       := ( statement ( ";" statement )* ";"? )? EOF ;

statement     := meta_stmt
               | assume_stmt
               | unassume_stmt
               | fn_def_stmt
               | assign_stmt
               | expr ;

meta_stmt     := "reset"
               | "clear"
               | "vars"
               | "del" ident ( "," ident )*
               | "mode" ( "math" | "circuit" )
               | "help" ident? ;

assume_stmt   := "assume" assume_item ( "," assume_item )* ;
assume_item   := ident ( ">" | ">=" | "<" | "<=" | "!=" ) "0"
               | ident ":" ident ( "&" ident )* ;

unassume_stmt := "unassume" ident ( "," ident )* ;

fn_def_stmt   := ident "(" param_list? ")" "=" expr ;
param_list    := ident ( "," ident )* ;

assign_stmt   := ident "=" expr ;
```

> **歧义消除（Lookahead）**：
> * `fn_def_stmt` 仅当 `Ident "(" (Ident ("," Ident)*)? ")" "="` 完整匹配且 `Ident` 不属于保留命名空间时解析为函数定义；否则回溯按 `expr` 解析。
> * `assign_stmt` 仅当顶层以 `Ident "="` 开头（且后接非 `=`）时解析为赋值；在任意子表达式内部遇到单 `=`（如 `solve(x = 2, x)`）直接报语法错 `E105`，明确提示“方程请使用 `==`”。

### 2.2 表达式级 Pratt 绑定优先级表（Binding Power，从低到高）

| 优先级 | 运算符 / 语法 | 结合性 | 左/右绑定力 (lbp, rbp) | 备注 |
| --- | --- | --- | --- | --- |
| 1 | `==` `!=` `<` `<=` `>` `>=` | **非结合** | `(10, 11)` | 不允许链式 `a == b == c`（解析期报 `E106`），返回 `Equation` 或 `Inequality` |
| 2 | `+` `-` | 左结合 | `(20, 21)` | 二元加减 |
| 3 | `\|\|`（仅 `circuit` 模式） | 左结合 | `(25, 26)` | 严格介于 `+` 与 `*` 之间：`R1 + R2 \|\| R3` $\equiv$ `R1 + (R2 \|\| R3)` |
| 4 | `*` `/` 及 **隐式乘法** | 左结合 | `(30, 31)` | 见 2.3 节隐式乘法精确判定表 |
| 5 | 一元 `+x` `-x` | 右结合 | `(prefix, 35)` | **弱于幂运算**：`-x^2` $\equiv$ `-(x^2)`，`-2^3` $\equiv$ `-8` |
| 6 | `^` `**` | **右结合** | `(40, 40)` | `a^b^c` $\equiv$ `a^(b^c)`；右端允许一元前缀 `x^-2` $\equiv$ `x^(-2)` |
| 7 | 后缀调用 `f(...)`、索引 `a[...]`、成员 `a.prop` | 左结合 | `(50, —)` | 支持链式 `sol[0][x]`、`M.T[0, 1]`、`eq.lhs` |
| 8 | 原子 `Number`, `Ident`, `HistRef`, `String`, `(e)`, `[...]`, `{...}` | — | — | 最高优先级 |

### 2.3 隐式乘法确定性判定表

Parser 仅当上一个原子表达式结束 Token 与下一个起始 Token 命中下表时，才插入优先级为 `30` 的隐式 `*` 节点：

| 前驱结束 Token | 后继起始 Token | 是否插入隐式 `*` | 示例与解析结果 |
| --- | --- | --- | --- |
| `Number` | `Ident` / `HistRef` / `(` | **是** | `2x` $\to$ `2 * x`；`2(x+1)` $\to$ `2 * (x+1)`；`2 sin(x)` $\to$ `2 * sin(x)` |
| `)` | `Ident` / `HistRef` / `(` / `Number` | **是** | `(x+1)(x-1)` $\to$ `(x+1) * (x-1)`；`(a+b)x` $\to$ `(a+b) * x` |
| `Ident` / `HistRef` | `(` | **否（恒为调用）** | `f(x)` 解析为 `Call("f", [x])`；若 `f` 非内置/用户函数，静态分析标黄提醒 `W201` |
| `Ident` / `HistRef` | `Ident` / `Number` | **否** | 避免把空格分隔误判或掩盖拼写错误（如 `sin x` 报清晰语法提示 `E107`） |

### 2.4 容器字面量语法

```ebnf
list_lit := "[" ( expr ( "," expr )* ","? )? "]" ;
dict_lit := "{" ( dict_entry ( "," dict_entry )* ","? )? "}" ;
dict_entry := expr ":" expr ;
```

**二维矩阵容自动提升规则**：当 `list_lit` 求值结果满足：

1. 外层列表非空（$m \ge 1$），且每一项均为 `list`；
2. 所有子列表长度相等且非空（$n \ge 1$）；
3. 所有 $m \times n$ 个元素均为 `expr` 或 `symbol`；

则该字面量直接构造为 `Value::Matrix(m × n)`。否则保持为普通 `Value::List`。显式构造请使用 `Matrix(...)`。

---

## 3. 运行时值系统（`ZymValue` — 10 种一等值 + `unit`）

运行时的所有求值结果、环境变量绑定与 `_` / `_n` 历史存储均使用统一的带标签联合类型，**绝不将方程、列表、字典、矩阵压扁回裸 `ZymExpr` 或字符串**：

```ts
export type ZymValue =
  | { kind: "symbol";     name: string; expr: ZymExpr }
  | { kind: "expr";       expr: ZymExpr }                         // 不变量：顶层不含 Relation 节点
  | { kind: "equation";   lhs: ZymExpr; rhs: ZymExpr }            // 一等方程对象 (lhs == rhs)
  | { kind: "inequality"; op: "<" | "<=" | ">" | ">=" | "!="; lhs: ZymExpr; rhs: ZymExpr }
  | { kind: "matrix";     mat: ZymMatrix; rows: number; cols: number }
  | { kind: "list";       items: ZymValue[] }
  | { kind: "dict";       entries: Array<{ key: ZymValue; val: ZymValue }> }
  | { kind: "function";   name?: string; params: string[]; body: AstExpr; closure: EnvSnapshot }
  | { kind: "bool";       value: true | false | null }            // 三值逻辑：True / False / Unknown
  | { kind: "string";     value: string }
  | { kind: "unit";       note?: string };                        // assume / del / reset / mode 等语句结果
```

### 3.1 成员访问（`.prop`）与索引（`[...]`）规范

| 值类型 | 支持的成员访问 | 支持的索引语法 | 说明 |
| --- | --- | --- | --- |
| `equation` / `inequality` | `.lhs` $\to$ `expr`<br>`.rhs` $\to$ `expr` | 无 | 获取方程/不等式左右两端 |
| `matrix` | `.rows` $\to$ `expr(int)`<br>`.cols` $\to$ `expr(int)`<br>`.T` $\to$ `matrix` | `M[r, c]` $\to$ `expr`<br>`M[r]` $\to$ `list<expr>` | 0-based 索引，支持负索引（`-1` 为末行/末列），越界报 `E401` |
| `list` | `.len` $\to$ `expr(int)` | `L[i]` $\to$ `ZymValue` | 0-based，支持负索引，越界报 `E401` |
| `dict` | `.len` $\to$ `expr(int)`<br>`.keys` $\to$ `list`<br>`.values` $\to$ `list` | `D[k]` $\to$ `ZymValue` | 按键符号/值语义相等查找，不存在报 `E402` |

---

## 4. 类型格、形参契约与合法隐式归约（Coercion）

内置函数在 `BuiltinRegistry` 中声明形式化形参类型 `ParamType`，求值器在分发前统一执行 `coerceArg(val, paramType, argSpan)`：

```ts
export type ParamType =
  | "Expr"           // 代数表达式（不含顶层 Relation）
  | "ZeroExpr"       // 隐式等于零的表达式（接受 Expr 与 Equation）
  | "Equation"       // 严格等式
  | "Relation"       // Equation 或 Inequality
  | "BindSymbol"     // 绑定变量位（必须为纯 Symbol）
  | "Matrix"         // 符号矩阵
  | "IntMatrix"      // 精确整数矩阵
  | "Int"            // 精确整数标量
  | "Nat"            // 非负整数（>= 0）
  | "PosInt"         // 正整数（>= 1）
  | "String"         // 字符串字面量
  | "DictExpr"       // 映射 { Expr/Symbol: Expr }
  | "Any"            // 任意非 unit 值
  | { kind: "enum"; values: readonly string[] }
  | { kind: "list"; elem: ParamType; allowSingleton?: boolean }
  | { kind: "union"; options: readonly ParamType[] };
```

### 4.1 全语言唯一的 5 条合法隐式归约规则（禁止隐式规则蔓延）

| 目标 `ParamType` | 接受的实参 `ZymValue` | 精确归约行为 | 典型拒绝示例与诊断信息 |
| --- | --- | --- | --- |
| **`Expr`** | `symbol`, `expr` | `symbol` 取出底层 `expr` | 传入 `equation` $\to$ `E301`: 期望代数表达式，收到等式 `x + y = 10`（如需取左侧请使用 `.lhs`） |
| **`ZeroExpr`** | `symbol`, `expr`, **`equation`** | **`equation(lhs, rhs)` 自动归约为 `lhs - rhs`** | 传入 `inequality` $\to$ `E301`: 此处仅接受等式或代数表达式，不支持不等式 |
| **`BindSymbol`** | **仅 `symbol`** | 验证未绑定非符号值，提取符号句柄 | 若先执行了 `x = 3`，再调用 `diff(x^2, x)` 或 `solve_system(..., [x, y])` $\to$ `E302`: `x` 当前已绑定为 `3`，不能作为绑定变量；请先执行 `del x` |
| **`Matrix`** | `matrix` 或 2D 规则 `list` | 规则二维列表自动构造成 `ZymMatrix` | 行列不齐 $\to$ `E303`: 矩阵各行长度必须一致 |
| **`IntMatrix`** | `matrix`（全元素为精确整数） | 校验所有元素为精确整数并转为 `ZymIntMatrix` | 含符号或分母 $\neq 1$ 的分数 $\to$ `E304`: `hnf`/`snf`/`lll` 仅支持整数矩阵，元素 `(r, c)` 不是整数 |

> **关键设计验证**：
> 执行 `equation1 = x + y == 10`、`equation2 = x - y == 2`、`solve_system([equation1, equation2], [x, y])` 时：
> 1. `equation1` 和 `equation2` 在环境中存为 `Value::Equation`；
> 2. 实参 1 求值为 `List([Equation(x+y, 10), Equation(x-y, 2)])`，匹配形参 `List<ZeroExpr>`；
> 3. 归约层统一将每个 `Equation` 转为 `lhs - rhs`（即 `x + y - 10` 与 `x - y - 2`），送入底层多项式求解器；
> 4. 返回 `Value::List([Value::Dict({ x: 6, y: 4 })])`，可直接继续 `sol = _` 与 `subs(x^2 + y^2, sol[0])`。

---

## 5. 运算符分派矩阵（Operator Dispatch Table）

所有二元与一元运算均由求值器按 `(op, left.kind, right.kind)` 查表分派；未在表中声明的组合一律在运算符 `Span` 处报 `E305` 类型错误：

### 5.1 二元运算符分派表

*(注：表中 `Scalar` 泛指 `symbol | expr`)*

| 运算符 | `(Left, Right)` 合法组合 | 结果类型与精确语义 |
| --- | --- | --- |
| `+`, `-` | `(Scalar, Scalar)` | `expr`: `zym.add(a, b)` / `zym.sub(a, b)` |
| `+`, `-` | `(Matrix, Matrix)` | 校验维度相同（否则 `E403`） $\to$ `matrix` 逐元素加减 |
| `+`, `-` | `(Equation, Equation)` | `equation(lhs1 ± lhs2, rhs1 ± rhs2)` |
| `+`, `-` | `(Equation, Scalar)` / `(Scalar, Equation)` | `equation(lhs ± c, rhs ± c)`（等式两边同加减） |
| `+` | `(List, List)` | `list` 拼接 |
| `*` | `(Scalar, Scalar)` | `expr`: `zym.mul(a, b)` |
| `*` | `(Scalar, Matrix)` / `(Matrix, Scalar)` | `matrix` 标量数乘 |
| `*` | `(Matrix, Matrix)` | 校验 `A.cols == B.rows`（否则 `E403`） $\to$ `matrix` 矩阵乘法 |
| `*` | `(Scalar, Equation)` / `(Equation, Scalar)` | `equation(c * lhs, c * rhs)` |
| `/` | `(Scalar, Scalar)` | 校验分母非结构零（结构 `0` 报 `E404`） $\to$ `expr`: `zym.div(a, b)` |
| `/` | `(Matrix, Scalar)` | `matrix` 逐元素除以标量 |
| `/` | `(Equation, Scalar)` | 校验非零标量 $\to$ `equation(lhs / c, rhs / c)` |
| `^`, `**` | `(Scalar, Scalar)` | `expr`: `zym.pow(a, b)` |
| `^`, `**` | `(Matrix, Int)` | 校验方阵（否则 `E403`）：`k == 0` 单位阵、`k > 0` 矩阵幂、`k == -1` 调 `inv(M)`、`k < -1` 为 `inv(M)^(-k)` |
| `\|\|` *(仅 circuit)* | `(Scalar, Scalar)` | `expr`: `zym.parallel([a, b])`（自动展平嵌套并联） |
| `==` | `(Scalar, Scalar)` | `equation(lhs, rhs)` |
| `!=`, `<`, `<=`, `>`, `>=` | `(Scalar, Scalar)` | `inequality(op, lhs, rhs)` |

### 5.2 一元运算符分派表

| 运算符 | 合法操作数 | 语义 |
| --- | --- | --- |
| `+` | `Scalar`, `Matrix`, `Equation` | 恒等返回 |
| `-` | `Scalar` | `expr`: `zym.neg(a)` |
| `-` | `Matrix` | `matrix`: 逐元素取反 |
| `-` | `Equation` | `equation(-lhs, -rhs)` |

---

## 6. 求值语义与作用域规则

1. **严格及早求值（Call-by-Value）**：除第 2.1 节列出的 5 类语句级特殊形式（`meta_stmt`, `assume_stmt`, `unassume_stmt`, `fn_def_stmt`, `assign_stmt`）外，所有函数调用必须先自左向右求值全部实参，再进入类型校验与分发。
2. **标识符求值规则**：
   * 若命中当前词法作用域或全局 `env`，返回绑定值；
   * 若命中当前模式下的内置常量，返回对应 `Value::Expr` 常量；
   * 若为内置函数或关键字且未处于 `Call` 的被调位置，报 `E202`；
   * 否则构造并返回 `Value::Symbol(name)`（自动免声明符号）。
3. **及早绑定赋值**：`f = x^2 + 1` 求值右侧并绑定结果到 `env["f"]`；后续 `x = 3` 不会反向改变 `f`；`x = x + 1` 合法（先按旧环境求值右侧再覆写绑定）。
4. **用户自定义函数**：
   * `f(x, y) = x^2 + a*y` 捕获定义时的环境变量快照作为闭包（参数 `x`, `y` 遮蔽同名外部变量）。
   * 调用 `f(2, t)` 时，先求值实参，再创建子环境 `{ x: 2, y: Symbol("t") }` 求值函数体。
   * 设最大递归调用深度 `MAX_CALL_DEPTH = 64`，超限报 `E405`。
5. **非初等惰性结果**：若 `integrate` / `limit` / `sum` 无法求得初等闭式解，正常返回底层惰性 `Value::Expr` 并在输出元数据附带 `hint: "未找到初等闭式解，已保留符号形式"`。
6. **只读历史变量**：每条产生非 `unit` 结果的顶层语句执行完毕后，自动将完整 `ZymValue` 绑定至 `_` 及 `_<step>`。

---

## 7. 内置函数与命令类型签名全表（BuiltinRegistry）

> 记号约定：`T?` 表示可选参数（带默认值）；`T...` 表示 1 个及以上变长参数；`A | B` 表示联合类型。

### 7.1 数学函数与显式构造器

| 名称 | 类型签名 | 返回类型 | 说明 |
| --- | --- | --- | --- |
| `sin`, `cos`, `tan`, `cot`, `sec`, `csc` | `(x: Expr)` | `expr` | 三角函数 |
| `asin`/`arcsin`, `atan`/`arctan` | `(x: Expr)` | `expr` | 反三角函数 |
| `sinh`, `cosh`, `tanh` | `(x: Expr)` | `expr` | 双曲函数 |
| `exp`, `log`/`ln`, `sqrt`, `abs` | `(x: Expr)` | `expr` | 指数、自然对数、平方根、绝对值 |
| `parallel` | `(z: Expr, zs: Expr...)` | `expr` | 至少 2 个参数的阻抗并联构造 |
| `RootOf` | `(poly: ZeroExpr, var: BindSymbol, index: Nat)` | `expr` | 高次多项式精确根对象 |
| `Matrix` | `(rows: List<List<Expr>>)` | `matrix` | 显式构造符号矩阵 |
| `Eq` | `(lhs: Expr, rhs: Expr)` | `equation` | 显式构造一等方程对象 |

### 7.2 化简与代数变换

| 名称 | 类型签名 | 返回类型 | 说明 |
| --- | --- | --- | --- |
| `simplify` | `(e: Expr \| Equation \| Matrix)` | 同输入类型 | 综合化简（对 `Equation` 化简两端；对 `Matrix` 逐元素化简） |
| `simplify_fast` | `(e: Expr \| Equation \| Matrix)` | 同输入类型 | 零膨胀快速规范化简 |
| `expand` | `(e: Expr \| Equation \| Matrix)` | 同输入类型 | 展开乘积与幂 |
| `factor` | `(e: Expr \| Equation)` | 同输入类型 | 不可约因式分解 |
| `factor_list` | `(e: Expr)` | `list` | 返回 `[unit, [[factor, mult], ...]]` |
| `cancel`, `cancel_exact` | `(e: Expr \| Equation \| Matrix)` | 同输入类型 | 有理分式约分（带保护 / 无上限） |
| `rat_normal` | `(e: Expr \| Equation \| Matrix)` | 同输入类型 | 幂等有理规范形（展平嵌套商并正号化分母） |
| `together` | `(e: Expr \| Equation)` | 同输入类型 | 通分合并 |
| `apart` | `(e: Expr, x: BindSymbol)` | `expr` | 关于 `x` 的部分分式分解 |
| `collect` | `(e: Expr, x: BindSymbol)` | `expr` | 按 `x` 幂次合并同类项 |
| `trigsimp`, `fu` | `(e: Expr \| Equation)` | 同输入类型 | 三角化简 / Fu 策略三角化简 |
| `powsimp`, `powdenest` | `(e: Expr)` | `expr` | 幂合并 / 嵌套幂化简 |
| `logcombine`, `expand_log` | `(e: Expr)` | `expr` | 对数合并 / 展开 |
| `radsimp`, `sqrtdenest` | `(e: Expr)` | `expr` | 分母有理化 / 嵌套根式化简 |
| `nsimplify` | `(e: Expr)` | `expr` | 识别近似小数为精确有理数/常数 |
| `refine` | `(e: Expr \| Equation)` | 同输入类型 | 结合当前 `assume` 假设做严格化简 |

### 7.3 微积分

| 名称 | 类型签名 | 返回类型 | 说明 |
| --- | --- | --- | --- |
| `diff` | `(e: Expr \| Matrix, x: BindSymbol, n: PosInt? = 1)` | `expr \| matrix` | 符号求导（支持矩阵逐元素求导与高阶） |
| `integrate` | `(e: Expr, x: BindSymbol)` | `expr` | 不定积分 |
| `integrate` | `(e: Expr, x: BindSymbol, lo: Expr, hi: Expr)` | `expr` | 定积分与广义积分 |
| `limit` | `(e: Expr, x: BindSymbol, pt: Expr, dir: Enum<"+-","+","-">? = "+-")` | `expr` | Gruntz 符号极限 |
| `series` | `(e: Expr, x: BindSymbol, x0: Expr? = 0, order: PosInt? = 6)` | `expr` | 含 $O(\cdot)$ 余项的级数展开 |
| `series_terms` | `(e: Expr, x: BindSymbol, x0: Expr? = 0, deg: Nat? = 6)` | `expr` | 展开至 `deg` 次且去掉 $O(\cdot)$ |
| `sum` / `summation` | `(e: Expr, k: BindSymbol, lo: Expr, hi: Expr)` | `expr` | 多项式与 Gosper 符号求和 |

### 7.4 方程求解、多项式与 Gröbner 基

| 名称 | 类型签名 | 返回类型 | 说明 |
| --- | --- | --- | --- |
| `solve` | `(target: ZeroExpr \| Relation, x: BindSymbol)` | `list<expr \| inequality>` | 单变量方程或不等式求解 |
| `solve` | `(eqs: List<ZeroExpr>, vars: List<BindSymbol>)` | `list<dict>` | 自动路由至多元方程组求解（等价于 `solve_system`） |
| `solve_system` | `(eqs: List<ZeroExpr>, vars: List<BindSymbol>)` | `list<dict>` | 多元线性/多项式方程组求解，自动将 `Equation` 归约为 `lhs - rhs` |
| `solve_parametric` | `(eqs: List<ZeroExpr>, vars: List<BindSymbol>)` | `list<dict>` | 含参方程组求解 |
| `roots` | `(poly: ZeroExpr, x: BindSymbol)` | `list<list>` | 返回 `[[root, multiplicity], ...]` |
| `poly_coeffs` | `(poly: ZeroExpr, x: BindSymbol)` | `list<expr>` | 按降幂返回关于 `x` 的符号系数列表 |
| `groebner` | `(polys: List<ZeroExpr>, vars: List<BindSymbol>, order: Enum<"grevlex","lex","grlex">? = "grevlex")` | `list<expr>` | 计算多项式理想的 Gröbner 基 |

### 7.5 线性代数、电路、替换与工具

| 名称 | 类型签名 | 返回类型 | 说明 |
| --- | --- | --- | --- |
| `det`, `inv`, `rref`, `transpose` | `(M: Matrix)` | `expr` / `matrix` | 行列式、逆矩阵、行最简形、转置 |
| `rank` | `(M: Matrix)` | `expr` | 矩阵秩（精确整数） |
| `nullspace` | `(M: Matrix)` | `list<matrix>` | 零空间基向量列表 |
| `charpoly` | `(M: Matrix, lam: BindSymbol)` | `expr` | 特征多项式 |
| `hnf`, `snf`, `lll` | `(M: IntMatrix)` | `matrix` | 整矩阵 Hermite / Smith 标准形与 LLL 规约 |
| `fold_parallel`, `expand_parallel` | `(e: Expr \| Equation)` | 同输入类型 | 电路阻抗并联折叠 / 展开 |
| `subs` | `(target: Expr \| Equation \| Matrix, x: Expr, val: Expr)` | 同输入类型 | 单变量代数代换 |
| `subs` | `(target: Expr \| Equation \| Matrix, map: DictExpr)` | 同输入类型 | 多变量同时代换（直接兼容 `solve_system` 输出的 `sol[0]`） |
| `xreplace` | `(target: Expr \| Equation \| Matrix, map: DictExpr)` | 同输入类型 | DAG 精确结构替换 |
| `N` / `evalf` | `(target: Expr \| Equation \| Matrix \| List \| Dict, dps: PosInt? = 15)` | 同结构数值化 | 高精度数值求值（支持 `RootOf`） |
| `ask` | `(e: Expr, pred: Enum<"real","complex","integer","rational","positive","nonnegative","negative","nonpositive","nonzero","finite","even","odd">)` | `bool` | 三值假设查询（`True` / `False` / `Unknown`） |
| `from_latex` | `(tex: String)` | `expr \| equation` | 解析 LaTeX 字符串 |
| `latex` | `(val: Any)` | `string` | 返回值的标准 LaTeX 文本 |
| `lhs`, `rhs` | `(rel: Relation)` | `expr` | 提取方程/不等式左/右端（与 `.lhs` / `.rhs` 等价） |

---

## 8. 静态检查与分层错误诊断模型（Diagnostic Model）

所有错误与警告必须产出结构化 `Diagnostic`，携带精确源码 `span` 与阶段标识，杜绝模糊的底层黑盒报错：

```ts
export interface Diagnostic {
  phase: "syntax" | "static" | "type" | "domain" | "engine";
  severity: "error" | "warning";
  code: string;
  span: { start: number; end: number };
  message: string;
  hint?: string;
}
```

### 8.1 标准错误码表

| 错误码 | 阶段 | 触发条件 | 规范提示示例 |
| --- | --- | --- | --- |
| `E101`–`E104` | `syntax` | 非法字符、括号不匹配、缺失操作数、多余尾随 Token | `期望右括号 ")"` |
| `E105` | `syntax` | 表达式内部出现单等号 `=` | `方程请使用 "=="，单等号 "=" 仅用于变量赋值` |
| `E106` | `syntax` | 链式比较如 `a == b == c` | `关系运算符不支持链式书写，请拆分为两个方程` |
| `E107` | `syntax` | 标识符后紧跟另一标识符（如 `sin x`） | `函数调用需要括号，是否想写 sin(x)？` |
| `E201` | `static` | 给关键字、内置函数、内置常量或只读历史名 `_` 赋值 | `sin 是内置函数，不能作为变量名赋值` |
| `E202` | `static` | 内置函数或关键字未带括号当普通值使用（如 `sin * x`） | `sin 是函数而非符号，是否想写 sin(x)？` |
| `E203` | `static` | 静态参数个数越界（实参数量不匹配任何重载） | `diff 期望 2–3 个参数，但收到 1 个` |
| `W201` | `static` (黄线) | 未知自由符号后紧跟 `(...)`（如 `x(y + 1)`） | `x 不是已知函数；若表示乘法请写 x * (y + 1)` |
| `E301`–`E305` | `type` | 实参类型不匹配、绑定变量已被赋值、矩阵不规则、非法运算符组合 | `第 1 个参数期望代数表达式，收到等式` / `x 已绑定为 3，不能作为求解变量` |
| `E401`–`E405` | `domain` | 索引越界、键不存在、矩阵维度不匹配、除零、递归超限、矛盾假设 | `矩阵乘法维度不匹配：2×3 与 2×2` |
| `E501`–`E503` | `engine` | 底层 Wasm 领域拒绝（如奇异矩阵、含超越函数的非多项式传入 Gröbner）、超时取消 | 必须定位到具体实参 `span`（如高亮 `sin(x) == 0`），说明具体哪一项不是多项式 |

---

## 9. KaTeX 渲染契约（按 `ZymValue.kind` 分派）

| `ZymValue.kind` | LaTeX 渲染格式 | 示例 |
| --- | --- | --- |
| `symbol` / `expr` | `zym.toLatex(val.expr, mode)` | `3x^{2} - 3`、`R_{1} \parallel R_{2}` |
| `equation` | `${toLatex(lhs)} = ${toLatex(rhs)}` | `x + y = 10` |
| `inequality` | `${toLatex(lhs)} \op ${toLatex(rhs)}`（`<`, `\le`, `>`, `\ge`, `\ne`） | `x^{2} < 4` |
| `matrix` | `\begin{bmatrix} ... \end{bmatrix}` | $\begin{bmatrix} 1 & x \\ 0 & 1 \end{bmatrix}$ |
| `list` | `\left[ item_1,\; item_2,\; \dots \right]` | $\left[ -2,\; 2 \right]$ |
| `dict` | `\left\{ k_1 = v_1,\; k_2 = v_2 \right\}` | $\left\{ x = 6,\; y = 4 \right\}$ |
| `bool` | `\text{True}` / `\text{False}` / `\text{Unknown}` | $\text{True}$ |
| `function` | `f(x, y) \mapsto \text{astToLatex}(body)` | `f(x) \mapsto x^{2} + 1` |
| `string` | 纯文本代码块或 `\text{...}` | `"..."` |
| `unit` | 轻量状态提示条（不占大公式区） | `已添加假设：x > 0` |

---

## 10. 强制验收测试矩阵（Conformance Suite）

实现完成后，以下 14 组端到端用例必须 100% 通过：

| # | 输入序列 | 期望结果 / 行为 |
| --- | --- | --- |
| **T01** | `equation1 = x + y == 10`<br>`equation2 = x - y == 2`<br>`solve_system([equation1, equation2], [x, y])` | 返回 `List([Dict({x: 6, y: 4})])`，渲染为 $\left[\left\{x = 6,\; y = 4\right\}\right]$ |
| **T02** | 接 T01：`sol = _`<br>`subs(x^2 + y^2, sol[0])` | 返回 `52`（验证求解结果与代换链路完全打通） |
| **T03** | `eq1 = x + y == 10`<br>`eq2 = x - y == 2`<br>`eq1 + eq2` | 返回 `Equation(2x, 12)`，渲染为 `2x = 12` |
| **T04** | `eq = x + 1 == 0`<br>`eq.lhs` / `eq.rhs` / `simplify(eq)` | 分别返回 `x + 1`、`0`、`Equation(x + 1, 0)` |
| **T05** | `x = 3`<br>`diff(x^2, x)` | 报 `E302` 并高亮第 2 个参数 `x`：“`x` 当前已绑定为 `3`，不能作为绑定变量” |
| **T06** | `eq = x + y == 10`<br>`diff(eq, x)` | 报 `E301` 并高亮 `eq`：“期望代数表达式，收到等式（如需左侧请用 `.lhs`）” |
| **T07** | `solve(x = 2, x)` | 语法期报 `E105` 并高亮 `=`：“方程请使用 `==`” |
| **T08** | `A = [[1, x], [0, 1]]`<br>`A^-1`<br>`A * _` | 自动识别为 2×2 `Matrix`，`A^-1` 为 `[[1, -x], [0, 1]]`，乘积为单位阵 |
| **T09** | `M = [[2, 4], [0, 6]]`<br>`hnf(M)` 与 `hnf([[1, x], [0, 1]])` | 前者成功转为 `IntMatrix` 求 HNF；后者报 `E304` 指出元素 `(0, 1)` 不是整数 |
| **T10** | `a = 2`<br>`f(t) = t^2 + a`<br>`a = 100`<br>`f(3)` | 词法闭包生效，返回 `11`（而非 `109`） |
| **T11** | `mode circuit`<br>`Z = R1 + R2 \|\| (1/(s*C))`<br>`expand_parallel(Z)` | 遵循（原文截断） |
| **T12** | `0.1 + 0.2` | 精确有理数求值返回 `3/10`（绝不输出 `0.30000000000000004`） |
| **T13** | `assume x > 0`<br>`refine(sqrt(x^2))`<br>`ask(x, "positive")` | 分别返回 `x` 与 `True` |
| **T14** | `sin = 1` / `sin * x` / `x(y + 1)` | 前两条实时红线报错 `E201`/`E202`；第三条黄线提醒 `W201` |
