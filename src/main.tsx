import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// KaTeX 的样式与字体（Vite 会把 woff2 等字体作为资源一起打包）。
import "katex/dist/katex.min.css";
// 明快低饱和的工作台设计变量 + Tailwind v4 主题映射。
import "./styles/tokens.css";
// 三段式工作台布局与结果栏。
import "./styles/sheet.css";

import App from "./App";

const container = document.getElementById("root");
if (container === null) throw new Error("#root element is missing from index.html");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
