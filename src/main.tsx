import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// KaTeX 的样式与字体（Vite 会把 woff2 等字体作为资源一起打包）。
import "katex/dist/katex.min.css";
// 明快低饱和的工作台设计变量 + Tailwind v4 主题映射。
import "./styles/tokens.css";
// 三段式工作台布局与结果栏。
import "./styles/sheet.css";
// 介绍主页布局与性能对比样式。
import "./styles/home.css";

import App from "./App";
import { I18nProvider } from "./i18n/I18nProvider";
import { initI18n } from "./i18n";

// 先于首次渲染确定语言：<html lang>、document.title 与引擎 Worker 都读它。
initI18n();

const container = document.getElementById("root");
if (container === null) throw new Error("#root element is missing from index.html");

createRoot(container).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
