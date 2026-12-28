import type { ImportAnalysis } from "../data/importExport";

// Keep exact records for stale-review checks without putting raw campaigns in DOM attributes.
export const reviews = new WeakMap<
  HTMLElement,
  { text: string; review: Omit<ImportAnalysis, "file"> }
>();
