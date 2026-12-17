/**
 * Root application router & theme coordinator.
 *
 * `/` (and homepage section hashes) renders the Zym introduction & benchmark
 * homepage without booting CodeMirror or the zym-wasm Web Worker.
 * `#playground` (with optional `?example=<id>`) and `#s=...` share links
 * lazy-load PlaygroundView.
 */

import { Suspense, lazy, useCallback, useEffect, useState } from "react";

import HomePage from "./components/home/HomePage";
import { useI18n } from "./i18n/I18nProvider";
import {
  type AppView,
  buildPlaygroundHash,
  extractExampleFromHash,
  resolveHomeSectionFromHash,
  resolveViewFromHash,
} from "./utils/router";

const PlaygroundView = lazy(() => import("./components/PlaygroundView"));

type Theme = "light" | "dark";
const THEME_KEY = "zym-theme";

function readTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Private mode: fall through to light default.
  }
  return "light";
}

function PlaygroundFallback() {
  return (
    <div
      style={{
        height: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--bg-editor)",
        color: "var(--ink-muted)",
        fontFamily: "var(--font-ui)",
        fontSize: 13.5,
      }}
    >
      正在载入 Zym 演算本…
    </div>
  );
}

export function App() {
  const { t } = useI18n();
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [view, setView] = useState<AppView>(() =>
    typeof window === "undefined" ? "home" : resolveViewFromHash(window.location.hash),
  );
  const [pendingExampleId, setPendingExampleId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : extractExampleFromHash(window.location.hash),
  );
  const [homeSection, setHomeSection] = useState<string | null>(() =>
    typeof window === "undefined" ? null : resolveHomeSectionFromHash(window.location.hash),
  );

  // ── Theme synchronization (shared by Home & Playground) ──────────────────
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Memory only.
    }
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor !== null) {
      themeColor.setAttribute("content", theme === "dark" ? "#171C24" : "#FFFFFF");
    }
  }, [theme]);

  // ── Title synchronization per view ───────────────────────────────────────
  useEffect(() => {
    document.title = view === "home" ? t("home.metaTitle") : t("meta.title");
  }, [view, t]);

  // ── Hash / Popstate router ───────────────────────────────────────────────
  useEffect(() => {
    const syncFromLocation = () => {
      const hash = window.location.hash;
      const nextView = resolveViewFromHash(hash);
      setView(nextView);
      if (nextView === "playground") {
        const nextExample = extractExampleFromHash(hash);
        if (nextExample !== null) setPendingExampleId(nextExample);
      } else {
        setHomeSection(resolveHomeSectionFromHash(hash));
      }
    };

    window.addEventListener("hashchange", syncFromLocation);
    window.addEventListener("popstate", syncFromLocation);
    return () => {
      window.removeEventListener("hashchange", syncFromLocation);
      window.removeEventListener("popstate", syncFromLocation);
    };
  }, []);

  const handleOpenPlayground = useCallback((exampleId?: string) => {
    const nextHash = buildPlaygroundHash(exampleId);
    if (exampleId) {
      setPendingExampleId(exampleId);
    }
    setView("playground");
    if (window.location.hash !== nextHash) {
      window.history.pushState(null, "", `${window.location.pathname}${window.location.search}${nextHash}`);
    }
  }, []);

  const handleGoHome = useCallback(() => {
    setHomeSection(null);
    setView("home");
    if (window.location.hash !== "") {
      window.history.pushState(null, "", `${window.location.pathname}${window.location.search}`);
    }
  }, []);

  const handleConsumeExample = useCallback(() => {
    setPendingExampleId(null);
  }, []);

  if (view === "home") {
    return (
      <HomePage
        theme={theme}
        onThemeChange={setTheme}
        onOpenPlayground={handleOpenPlayground}
        initialSection={homeSection}
      />
    );
  }

  return (
    <Suspense fallback={<PlaygroundFallback />}>
      <PlaygroundView
        theme={theme}
        onThemeChange={setTheme}
        onGoHome={handleGoHome}
        initialExampleId={pendingExampleId}
        onConsumeInitialExample={handleConsumeExample}
      />
    </Suspense>
  );
}

export default App;
