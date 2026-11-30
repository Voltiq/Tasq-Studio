/*
 * Turning the flat process list into what the Processes page shows:
 * grouped (Apps, Background processes, Windows processes, each app with its
 * helper processes inside), a full parent–child tree, or a flat list; then
 * filtered by the search box, sorted, and flattened into rows for the
 * virtualized table.
 */

import { D, FLAG_WINDOW, type Proc } from "./types";

export type ViewMode = "grouped" | "tree" | "list";
export type Category = "apps" | "background" | "windows";

/** Totals of a row and everything inside it. */
export interface Agg {
  cpu: number;
  mem: number;
  disk: number;
  net: number;
  gpu: number;
  gpuMem: number;
  count: number;
}

export interface Row {
  key: string;
  kind: "section" | "proc";
  depth: number;
  proc?: Proc;
  /** For a section. */
  category?: Category;
  label?: string;
  /** A section that shows its totals in the number columns (Users page). */
  totals?: boolean;
  agg: Agg;
  hasChildren: boolean;
  expanded: boolean;
  /** Matched the search itself (not just shown as a parent of a match). */
  match: boolean;
}

interface Node {
  proc: Proc;
  children: Node[];
  agg: Agg;
}

const zero = (): Agg => ({ cpu: 0, mem: 0, disk: 0, net: 0, gpu: 0, gpuMem: 0, count: 0 });

function own(p: Proc): Agg {
  const d = p.d;
  return { cpu: d[D.cpu], mem: d[D.mem], disk: d[D.read] + d[D.write], net: d[D.net], gpu: d[D.gpu], gpuMem: d[D.gpuMem], count: 1 };
}

function add(a: Agg, b: Agg) {
  a.cpu += b.cpu;
  a.mem += b.mem;
  a.disk += b.disk;
  a.net += b.net;
  a.gpu = Math.min(100, a.gpu + b.gpu);
  a.gpuMem += b.gpuMem;
  a.count += b.count;
}

/** The parent a process really has: listed, and started before it (else its PID was reused). */
export function parentOf(p: Proc, procs: Map<number, Proc>): Proc | undefined {
  if (p.ppid === p.pid) return undefined;
  const parent = procs.get(p.ppid);
  return parent && parent.started <= p.started ? parent : undefined;
}

const WINDOWS_DIR = /^[a-z]:\\windows\\/i;

export function categoryOf(p: Proc, groupHasWindow: boolean): Category {
  if (groupHasWindow) return "apps";
  // Windows' own processes: in the Windows folder, or with no file at all (System, Registry…).
  if (p.pid === 4 || p.critical || !p.path || WINDOWS_DIR.test(p.path)) return "windows";
  return "background";
}

/** What a process is called in the list: its description, else its file name without ".exe". */
export function displayName(p: Proc): string {
  if (p.description && p.description.length < 60) return p.description;
  return p.name.replace(/\.exe$/i, "");
}

export interface Query {
  text: string;
}

export function matches(p: Proc, q: string): boolean {
  if (!q) return true;
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = `${p.name} ${p.description} ${p.pid} ${p.path} ${p.user} ${p.title} ${p.company}`.toLowerCase();
  return terms.every((t) => (t.startsWith("-") && t.length > 1 ? !hay.includes(t.slice(1)) : hay.includes(t)));
}

export type SortKey = string;
export interface Sort {
  key: SortKey;
  desc: boolean;
}

export type SortValue = (p: Proc, agg: Agg) => number | string;

/**
 * Builds the rows to show. `expanded` holds the keys of open rows; in grouped
 * mode app groups start closed and sections open, in tree mode everything
 * starts open (unless listed in `collapsed`).
 */
export function buildRows(
  procs: Map<number, Proc>,
  mode: ViewMode,
  sort: Sort,
  value: SortValue,
  query: string,
  expanded: Set<string>,
  collapsed: Set<string>,
): Row[] {
  const list = [...procs.values()];
  const searching = query.trim().length > 0;
  const hit = new Set<number>();
  if (searching) for (const p of list) if (matches(p, query)) hit.add(p.pid);

  const cmp = (a: { proc: Proc; agg: Agg }, b: { proc: Proc; agg: Agg }) => {
    const va = value(a.proc, a.agg);
    const vb = value(b.proc, b.agg);
    let r: number;
    if (typeof va === "string" || typeof vb === "string") {
      r = String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: "base" });
    } else r = va - vb;
    if (r === 0) r = a.proc.pid - b.proc.pid;
    return sort.desc ? -r : r;
  };

  if (mode === "list") {
    const rows = list
      .filter((p) => !searching || hit.has(p.pid))
      .map((p) => ({ proc: p, agg: own(p) }))
      .sort(cmp);
    return rows.map(({ proc, agg }) => ({
      key: `p${proc.pid}`,
      kind: "proc" as const,
      depth: 0,
      proc,
      agg,
      hasChildren: false,
      expanded: false,
      match: searching,
    }));
  }

  // Parent → children, with start times checked.
  const nodes = new Map<number, Node>();
  for (const p of list) nodes.set(p.pid, { proc: p, children: [], agg: own(p) });
  const roots: Node[] = [];
  for (const n of nodes.values()) {
    const parent = parentOf(n.proc, procs);
    const pn = parent && nodes.get(parent.pid);
    if (mode === "grouped") {
      // An app group is a process with its descendants that run the same program.
      if (pn && parent && sameProgram(parent, n.proc)) pn.children.push(n);
      else roots.push(n);
    } else if (pn) pn.children.push(n);
    else roots.push(n);
  }
  // Totals from the leaves up.
  const total = (n: Node): Agg => {
    const a = own(n.proc);
    for (const c of n.children) add(a, total(c));
    n.agg = a;
    return a;
  };
  for (const r of roots) total(r);
  if (mode === "grouped") {
    // An open app group lists all its processes at one level, as Task Manager does.
    const flatten = (n: Node): Node[] => n.children.flatMap((c) => [c, ...flatten(c)]);
    for (const r of roots) {
      const all = flatten(r);
      for (const c of all) c.children = [];
      r.children = all;
    }
  }

  // Which nodes stay when searching: matches and their ancestors.
  const keep = new Set<Node>();
  const mark = (n: Node): boolean => {
    let any = hit.has(n.proc.pid);
    for (const c of n.children) if (mark(c)) any = true;
    if (any) keep.add(n);
    return any;
  };
  if (searching) for (const r of roots) mark(r);

  const rows: Row[] = [];
  const walk = (n: Node, depth: number, path: string) => {
    if (searching && !keep.has(n)) return;
    const key = `${path}/${n.proc.pid}`;
    const kids = n.children.filter((c) => !searching || keep.has(c));
    const open =
      kids.length > 0 && (searching || (mode === "tree" ? !collapsed.has(key) : expanded.has(key)));
    const agg = mode === "grouped" || !open ? n.agg : own(n.proc);
    rows.push({
      key,
      kind: "proc",
      depth,
      proc: n.proc,
      agg: mode === "grouped" ? n.agg : agg,
      hasChildren: kids.length > 0,
      expanded: open,
      match: hit.has(n.proc.pid),
    });
    if (open) for (const c of [...kids].sort(cmp)) walk(c, depth + 1, key);
  };

  if (mode === "tree") {
    for (const r of [...roots].sort(cmp)) walk(r, 0, "t");
    return rows;
  }

  // Grouped: three sections.
  const hasWindow = (n: Node): boolean => (n.proc.d[D.flags] & FLAG_WINDOW) !== 0 || n.children.some(hasWindow);
  const sections: Record<Category, Node[]> = { apps: [], background: [], windows: [] };
  for (const r of roots) sections[categoryOf(r.proc, hasWindow(r))].push(r);
  for (const cat of ["apps", "background", "windows"] as Category[]) {
    const members = sections[cat].filter((n) => !searching || keep.has(n));
    if (!members.length) continue;
    const key = `s:${cat}`;
    const agg = zero();
    for (const m of members) add(agg, m.agg);
    const open = searching || !collapsed.has(key);
    rows.push({ key, kind: "section", depth: 0, category: cat, agg, hasChildren: true, expanded: open, match: false });
    if (open) for (const m of [...members].sort(cmp)) walk(m, 0, `g:${cat}`);
  }
  return rows;
}

function sameProgram(a: Proc, b: Proc): boolean {
  if (a.path && b.path) return a.path.toLowerCase() === b.path.toLowerCase();
  return a.name.toLowerCase() === b.name.toLowerCase() && !!a.path === !!b.path && a.pid !== 4;
}

/** Every process in a row's group (itself and, in grouped mode, its same-program descendants). */
export function groupMembers(root: Proc, procs: Map<number, Proc>, mode: ViewMode): Proc[] {
  if (mode !== "grouped") return [root];
  const out: Proc[] = [root];
  const byParent = new Map<number, Proc[]>();
  for (const p of procs.values()) {
    const parent = parentOf(p, procs);
    if (parent) byParent.set(parent.pid, [...(byParent.get(parent.pid) ?? []), p]);
  }
  const walk = (p: Proc) => {
    for (const c of byParent.get(p.pid) ?? []) {
      if (sameProgram(p, c)) {
        out.push(c);
        walk(c);
      }
    }
  };
  walk(root);
  return out;
}

/** Heat for a cell, 0 (none) to 5, on Task Manager's scales. */
export function heat(kind: "cpu" | "mem" | "disk" | "net" | "gpu", v: number, totalMemory: number): number {
  let f: number;
  switch (kind) {
    case "cpu":
    case "gpu":
      f = v / 100;
      break;
    case "mem":
      f = totalMemory ? (v / totalMemory) * 6 : 0;
      break;
    case "disk":
      f = v / (50 * 1024 * 1024);
      break;
    case "net":
      f = v / (10 * 1024 * 1024);
      break;
  }
  if (f <= 0.001) return 0;
  if (f < 0.05) return 1;
  if (f < 0.15) return 2;
  if (f < 0.4) return 3;
  if (f < 0.75) return 4;
  return 5;
}
