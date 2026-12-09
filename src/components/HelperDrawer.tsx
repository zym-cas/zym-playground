/**
 * Right-hand drawer: syntax reference + variables / assumptions.
 *
 * A plain raised panel (no glassmorphism, no gradient), 1px border, 8px radius
 * on floating bits and 6px controls. Course entries insert a snippet at the
 * editor cursor and close the drawer.
 */

import { BookOpenText, ChevronDown, Search, Variable, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { RegistryEntry, VarsSnapshot } from "../types";
import { DRAWER_TABS } from "../types";
import { courseLabel, entryLimitations, entrySummary } from "../i18n/content";
import { useI18n } from "../i18n/I18nProvider";
import type { HelperDrawerProps } from "./props";
import { ASSUMPTION_LABELS, Formula, cx } from "./ui";

/** Each course shows its most popular rows first; the rest expand on demand. */
const SECTION_PREVIEW_LIMIT = 8;

function matchesQuery(entry: RegistryEntry, query: string): boolean {
  if (query === "") return true;
  const haystack = [
    entry.name,
    ...entry.aliases,
    entrySummary(entry),
    ...entry.signatures.map((signature) => signature.display),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

function SignaturePreview({ entry }: { entry: RegistryEntry }) {
  const display = entry.signatures[0]?.display;
  if (!display) return null;
  return (
    <span
      className="max-w-[52%] shrink-0 truncate font-mono text-[11px] leading-none text-muted"
      title={display}
    >
      {display}
    </span>
  );
}

function AvailabilityTag({ label, title }: { label: string; title: string }) {
  return (
    <span
      className="shrink-0 rounded-[4px] border border-line px-1 py-0.5 font-mono text-[10px] leading-none text-muted"
      title={title}
    >
      {label}
    </span>
  );
}

function CourseEntry({
  entry,
  onInsert,
}: {
  entry: RegistryEntry;
  onInsert(entry: RegistryEntry): void;
}) {
  const { t } = useI18n();
  const limitations = entryLimitations(entry);
  const signature = entry.signatures[0]?.display ?? entry.name;

  return (
    <li>
      <button
        type="button"
        onClick={() => onInsert(entry)}
        className="group flex w-full flex-col gap-1 rounded-control px-2.5 py-2 text-left transition-colors duration-150 hover:bg-hover focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent"
        title={
          entry.binding === "missing"
            ? t("drawer.entryMissingTitle")
            : limitations.length > 0
              ? t("drawer.entryInsertLimitedTitle", {
                  signature,
                  limitations: limitations.join("；"),
                })
              : t("drawer.entryInsertTitle", { signature })
        }
      >
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 font-mono text-[13px] font-semibold leading-none text-ink">
            {entry.name}
          </span>
          {entry.binding === "missing" && (
            <AvailabilityTag label={t("drawer.missingTag")} title={t("drawer.missingTagTitle")} />
          )}
          {entry.binding !== "missing" && limitations.length > 0 && (
            <AvailabilityTag label={t("drawer.partialTag")} title={limitations.join("；")} />
          )}
          <span className="flex-1" />
          <SignaturePreview entry={entry} />
        </span>
        <span className="line-clamp-1 text-[12px] leading-relaxed text-muted">
          {entrySummary(entry)}
          {entry.aliases.length > 0 && (
            <span className="text-muted">
              {" · "}
              {t("drawer.alias", { aliases: entry.aliases.join(" / ") })}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function VarsPanel({ vars }: { vars: VarsSnapshot }) {
  const { t } = useI18n();
  const modeLabel = vars.mode === "circuit" ? t("drawer.mode.circuit") : t("drawer.mode.math");

  return (
    <div className="px-4 pb-6">
      <div className="flex items-baseline justify-between border-b border-line pb-2 pt-4">
        <p className="text-[12px] font-medium text-muted">
          {t("drawer.currentVars")}
          <span className="ml-1.5 tabular-nums text-ink">{vars.entries.length}</span>
        </p>
        <span className="font-mono text-[11px] text-muted">{modeLabel}</span>
      </div>

      {vars.entries.length === 0 ? (
        <div className="mt-4 rounded-control border border-line px-4 py-5">
          <p className="text-[13px] font-medium text-ink">{t("drawer.noVarsTitle")}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">
            {t("drawer.noVarsPrefix")}{" "}
            <code className="whitespace-nowrap rounded-[4px] border border-line px-1 py-0.5 font-mono text-[11.5px] text-ink">
              f = x^2 + 1
            </code>
            {t("drawer.noVarsMiddle")}{" "}
            <code className="whitespace-nowrap rounded-[4px] border border-line px-1 py-0.5 font-mono text-[11.5px] text-ink">
              assume x &gt; 0
            </code>{" "}
            {t("drawer.noVarsSuffix")}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-line border-b border-line">
          {vars.entries.map((row) => (
            <li key={row.name} className="py-3">
              <div className="flex min-w-0 items-center gap-2">
                <code className="font-mono text-[13px] font-semibold leading-none text-ink">
                  {row.name}
                </code>
                {!row.bound && (
                  <span className="text-[11px] text-muted">{t("drawer.freeSymbol")}</span>
                )}
              </div>

              {row.bound ? (
                <div className="mt-1.5 overflow-x-auto text-[13px] leading-relaxed text-ink [&_.katex]:text-[0.95em]">
                  <Formula latex={row.latex} />
                </div>
              ) : (
                <p className="mt-1 text-[11.5px] text-muted">{t("drawer.unbound")}</p>
              )}

              {row.assumptions.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {row.assumptions.map((predicate) => (
                    <span
                      key={predicate}
                      className="rounded-[4px] border border-line px-1.5 py-0.5 text-[11px] leading-none text-muted"
                    >
                      {t(`assumption.${predicate}`, undefined, ASSUMPTION_LABELS[predicate] ?? predicate)}
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {vars.historyDepth > 0 && (
        <p className="mt-4 border-l-2 border-line-strong pl-3 text-[12px] leading-relaxed text-muted">
          {t("drawer.historyPrefix")} <code className="font-mono text-ink">_</code>{" "}
          {t("drawer.historyRecent")}
          <code className="font-mono text-ink"> _1</code> …{" "}
          <code className="font-mono text-ink">_{vars.historyDepth}</code>{" "}
          {t("drawer.historyRange")} {t("drawer.historyFootnote")}
        </p>
      )}
    </div>
  );
}

export function HelperDrawer({
  open,
  activeTab,
  onTabChange,
  onClose,
  sections,
  vars,
  onInsertEntry,
  compact = false,
}: HelperDrawerProps) {
  const { t, locale } = useI18n();
  const reduceMotion = useReducedMotion();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const closeRef = useRef<HTMLButtonElement>(null);

  const toggleSection = (id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const timer = window.setTimeout(() => closeRef.current?.focus(), 90);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredSections = useMemo(
    () =>
      sections
        .map((section) => ({
          ...section,
          entries: section.entries.filter((entry) => matchesQuery(entry, normalizedQuery)),
        }))
        .filter((section) => section.entries.length > 0),
    // locale: search covers the localized summary as well.
    [sections, normalizedQuery, locale],
  );

  const panelMotion = {
    initial: reduceMotion ? { opacity: 0 } : { x: "100%" },
    animate: reduceMotion ? { opacity: 1 } : { x: 0 },
    exit: reduceMotion ? { opacity: 0 } : { x: "100%" },
    transition: reduceMotion
      ? { duration: 0 }
      : { type: "spring" as const, stiffness: 420, damping: 42, mass: 0.9 },
  };

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="helper-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.15 }}
            className="fixed inset-0 z-50 bg-ink/10"
            onClick={onClose}
            aria-hidden
          />

          <motion.aside
            key="helper-panel"
            role="dialog"
            aria-modal="true"
            aria-label={t("drawer.aria")}
            {...panelMotion}
            className={cx(
              "fixed inset-y-0 right-0 z-50 flex max-w-full flex-col border-l border-line bg-chrome shadow-float",
              compact ? "w-full" : "w-[min(94vw,430px)]",
            )}
          >
            <div className="flex h-[46px] shrink-0 items-center gap-2.5 border-b border-line px-4">
              <span className="text-muted" aria-hidden>
                {activeTab === "courses" ? (
                  <BookOpenText className="size-4" />
                ) : (
                  <Variable className="size-4" />
                )}
              </span>
              <p className="text-[14px] font-semibold leading-none text-ink">
                {activeTab === "courses" ? t("drawer.title.courses") : t("drawer.title.vars")}
              </p>
              <button
                ref={closeRef}
                type="button"
                onClick={onClose}
                aria-label={t("drawer.close")}
                className="ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted transition-colors duration-150 hover:bg-hover hover:text-ink focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>

            <div className="shrink-0 px-4 pt-3">
              <div className="flex rounded-control bg-hover p-0.5">
                {DRAWER_TABS.map((tab) => {
                  const active = tab.id === activeTab;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onTabChange(tab.id)}
                      className={cx(
                        "flex-1 rounded-[4px] px-3 py-1.5 text-[12.5px] font-medium transition-colors duration-150 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent",
                        active
                          ? "border border-line bg-editor text-ink"
                          : "border border-transparent text-muted hover:text-ink",
                      )}
                    >
                      {t(`drawer.tab.${tab.id}`, undefined, tab.label)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-3 flex-1 overflow-y-auto overscroll-contain">
              {activeTab === "courses" ? (
                <div className="pb-6">
                  <div className="px-4">
                    <label className="relative block">
                      <Search
                        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted"
                        aria-hidden
                      />
                      <input
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("drawer.searchPlaceholder")}
                        aria-label={t("drawer.searchAria")}
                        className="w-full rounded-control border border-line bg-editor py-1.5 pl-8 pr-8 text-[13px] text-ink outline-none transition-colors duration-150 placeholder:text-muted focus:border-accent"
                      />
                      {query !== "" && (
                        <button
                          type="button"
                          onClick={() => setQuery("")}
                          aria-label={t("drawer.clearSearch")}
                          className="absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-hover hover:text-ink"
                        >
                          <X className="size-3" aria-hidden />
                        </button>
                      )}
                    </label>
                  </div>

                  {filteredSections.length === 0 ? (
                    <p className="px-6 pt-8 text-center text-[12.5px] leading-relaxed text-muted">
                      {t("drawer.noMatches")}
                      <br />
                      {t("drawer.noMatchesHint")}
                    </p>
                  ) : (
                    filteredSections.map((section) => {
                      const isExpanded = expanded.has(section.id);
                      const hasOverflow = section.entries.length > SECTION_PREVIEW_LIMIT;
                      const visibleEntries =
                        isExpanded || normalizedQuery !== ""
                          ? section.entries
                          : section.entries.slice(0, SECTION_PREVIEW_LIMIT);
                      return (
                        <section key={section.id} className="mt-4 border-t border-line pt-2">
                          <div className="flex items-baseline gap-2 px-4 pb-1">
                            <h3 className="text-[12px] font-semibold text-muted">
                              {courseLabel(section)}
                            </h3>
                            <span className="ml-auto font-mono text-[11px] tabular-nums text-muted">
                              {section.entries.length}
                            </span>
                          </div>
                          <ul className="px-1.5">
                            {visibleEntries.map((entry) => (
                              <CourseEntry key={entry.name} entry={entry} onInsert={onInsertEntry} />
                            ))}
                          </ul>
                          {hasOverflow && normalizedQuery === "" && (
                            <div className="px-4 pt-1">
                              <button
                                type="button"
                                onClick={() => toggleSection(section.id)}
                                aria-expanded={isExpanded}
                                className="inline-flex items-center gap-1 rounded-[4px] px-1.5 py-1 text-[11.5px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent"
                              >
                                {isExpanded
                                  ? t("drawer.collapse")
                                  : t("drawer.expand", { count: section.entries.length })}
                                <ChevronDown
                                  className={cx(
                                    "size-3 transition-transform duration-200",
                                    isExpanded && "rotate-180",
                                  )}
                                  aria-hidden
                                />
                              </button>
                            </div>
                          )}
                        </section>
                      );
                    })
                  )}
                </div>
              ) : (
                <VarsPanel vars={vars} />
              )}
            </div>

            <p className="shrink-0 border-t border-line px-4 py-2.5 text-[11.5px] text-muted">
              {t("drawer.footer")}
            </p>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

export default HelperDrawer;
