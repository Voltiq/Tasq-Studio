/*
 * Preferences kept between runs, under one key. The theme and language have
 * their own keys (theme.ts, i18n.ts) because they're read before anything renders.
 */

import { COLUMN_BY_ID, DEFAULT_COLUMNS } from "./columns";
import { num, type Units } from "./format";
import { t } from "./i18n";
import type { Sort, ViewMode } from "./processes";

export type Page = "processes" | "performance" | "history" | "startup" | "users" | "services";
export const PAGES: Page[] = ["processes", "performance", "history", "startup", "users", "services"];

export interface Prefs {
  accent: string;
  units: Units;
  /** Milliseconds between samples; 0 = paused. */
  interval: number;
  viewMode: ViewMode;
  columns: string[];
  widths: Record<string, number>;
  sort: Sort;
  /** Ask before ending a process. */
  confirmEnd: boolean;
  startPage: Page;
  /** Closing the window keeps Tasq Studio running in the notification area. */
  closeToTray: boolean;
  alwaysOnTop: boolean;
  /** Show one graph per logical processor on the CPU page. */
  perCore: boolean;
  /** Seconds of history the performance graphs show. */
  graphSeconds: number;
  /** Heat shading of busy cells. */
  heat: boolean;
  /** Ask in a dialog when a new version is out (otherwise a quiet notice). */
  updatePrompt: boolean;
}

/** The Graphiq accent choices. */
export const ACCENTS = [
  { name: "Violet", value: "#6457F0" },
  { name: "Blue", value: "#2563EB" },
  { name: "Raspberry", value: "#C2336A" },
  { name: "Teal", value: "#0E7C64" },
];

export const INTERVALS = [500, 1000, 2000, 5000, 0];
export const GRAPH_SECONDS = [60, 300, 3600];

export const DEFAULT_PREFS: Prefs = {
  accent: ACCENTS[0].value,
  units: "binary",
  interval: 1000,
  viewMode: "grouped",
  columns: DEFAULT_COLUMNS,
  widths: {},
  sort: { key: "cpu", desc: true },
  confirmEnd: true,
  startPage: "processes",
  closeToTray: false,
  alwaysOnTop: false,
  perCore: false,
  graphSeconds: 60,
  heat: true,
  updatePrompt: true,
};

const KEY = "tasq-studio.prefs";

export function loadPrefs(): Prefs {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const d = DEFAULT_PREFS;
    const columns: string[] = Array.isArray(s.columns) ? s.columns.filter((c: unknown) => typeof c === "string" && COLUMN_BY_ID.has(c)) : d.columns;
    if (!columns.includes("name")) columns.unshift("name");
    return {
      accent: ACCENTS.some((a) => a.value === s.accent) ? s.accent : d.accent,
      units: s.units === "decimal" ? "decimal" : "binary",
      interval: INTERVALS.includes(s.interval) ? s.interval : d.interval,
      viewMode: ["grouped", "tree", "list"].includes(s.viewMode) ? s.viewMode : d.viewMode,
      columns,
      widths: s.widths && typeof s.widths === "object" ? s.widths : {},
      sort: s.sort && typeof s.sort.key === "string" && COLUMN_BY_ID.has(s.sort.key) ? { key: s.sort.key, desc: !!s.sort.desc } : d.sort,
      confirmEnd: s.confirmEnd !== false,
      startPage: PAGES.includes(s.startPage) ? s.startPage : d.startPage,
      closeToTray: s.closeToTray === true,
      alwaysOnTop: s.alwaysOnTop === true,
      perCore: s.perCore === true,
      graphSeconds: GRAPH_SECONDS.includes(s.graphSeconds) ? s.graphSeconds : d.graphSeconds,
      heat: s.heat !== false,
      updatePrompt: s.updatePrompt !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Not fatal: the settings just won't be remembered.
  }
}

export function applyAccent(accent: string) {
  document.documentElement.style.setProperty("--accent", accent);
}

export function intervalLabel(ms: number) {
  if (ms === 0) return t("Paused");
  return t("{0} s", num(ms / 1000, ms < 1000 ? 1 : 0));
}
