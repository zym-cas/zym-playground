/**
 * Hash-based SPA router for Zym Playground.
 *
 * Keeps `/` (and homepage section anchors) as the Zym landing page while
 * routing `#playground`, `#playground?example=<id>`, `#/playground`, and
 * legacy `#s=...` share links straight into the interactive workbook.
 */

export type AppView = "home" | "playground";

const HOME_SECTION_IDS = new Set([
  "features",
  "benchmarks",
  "simulation",
  "architecture",
  "ecosystem",
  "examples",
]);

function normalizeHashBody(hash: string): string {
  const trimmed = hash.trim();
  return trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
}

/** Resolve which top-level view a URL hash should render. */
export function resolveViewFromHash(hash: string): AppView {
  const body = normalizeHashBody(hash);
  if (body.startsWith("s=")) return "playground";

  const pathPart = body.split("?")[0] ?? "";
  if (pathPart === "playground" || pathPart === "/playground") {
    return "playground";
  }
  return "home";
}

/** Extract `?example=<id>` from `#playground?example=<id>`, or `null`. */
export function extractExampleFromHash(hash: string): string | null {
  const body = normalizeHashBody(hash);
  const queryIndex = body.indexOf("?");
  if (queryIndex < 0) return null;

  const pathPart = body.slice(0, queryIndex);
  if (pathPart !== "playground" && pathPart !== "/playground") return null;

  const params = new URLSearchParams(body.slice(queryIndex + 1));
  const example = params.get("example")?.trim() ?? "";
  return example.length > 0 ? example : null;
}

/** Return the matching homepage section anchor ID if `hash` targets one. */
export function resolveHomeSectionFromHash(hash: string): string | null {
  const body = normalizeHashBody(hash);
  return HOME_SECTION_IDS.has(body) ? body : null;
}

/** Build the hash string for opening the Playground (optionally with an example). */
export function buildPlaygroundHash(exampleId?: string): string {
  if (exampleId !== undefined && exampleId.trim() !== "") {
    return `#playground?example=${encodeURIComponent(exampleId.trim())}`;
  }
  return "#playground";
}
