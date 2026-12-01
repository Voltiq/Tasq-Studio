import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Columns3, CircleX, Copy, Download, FileSearch, FileJson, FileSpreadsheet, Cpu, FolderOpen, Gauge, Globe, Info, Leaf, ListTree, Pause, Play, Rows3, Search, SquareTerminal, X, LayoutList } from "lucide-react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import * as api from "../lib/api";
import { COLUMN_BY_ID, type Column } from "../lib/columns";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { buildRows, displayName, groupMembers, parentOf, type Row, type ViewMode } from "../lib/processes";
import type { Prefs } from "../lib/settings";
import { useStore } from "../lib/store";
import { toast } from "../lib/toast";
import { D, FLAG_ECO, FLAG_SUSPENDED, type Proc } from "../lib/types";
import { cx, isEditableTarget } from "../lib/utils";
import { ProcessTable } from "../components/ProcessTable";
import { Button } from "../components/ui/Button";
import type { MenuItem, MenuRequest } from "../components/ui/Menu";
import { EndDialog, type EndRequest } from "../components/EndDialog";
import { RunDialog } from "../components/RunDialog";
import { AffinityDialog } from "../components/AffinityDialog";
import { ColumnsDialog } from "../components/ColumnsDialog";
import { processesCsv, processesJson, saveText, stamp } from "../lib/exporter";
import { copyText, PropertiesPanel } from "../components/PropertiesPanel";
import { FindDialog } from "../components/FindDialog";

export interface ProcessesPageProps {
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
  openMenu: (m: MenuRequest) => void;
  focusSearch: number;
  /** Bumped by Ctrl+N. */
  runRequest: number;
  /** Another page asked to show this process. */
  revealRequest: { pid: number; n: number } | null;
  /** Bumped by Ctrl+E. */
  exportRequest: number;
  /** Bumped by Ctrl+Shift+F. */
  findRequest: number;
}

export function ProcessesPage({ prefs, setPrefs, openMenu, focusSearch, runRequest, revealRequest, exportRequest, findRequest }: ProcessesPageProps) {
  const store = useStore();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [ending, setEnding] = useState<EndRequest | null>(null);
  const [running, setRunning] = useState(false);
  const [finding, setFinding] = useState(false);
  const [props, setProps] = useState<{ pid: number; started: number } | null>(null);
  const [affinity, setAffinity] = useState<Proc | null>(null);
  const [choosing, setChoosing] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableWrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusSearch) {
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  }, [focusSearch]);

  useEffect(() => {
    if (runRequest) setRunning(true);
  }, [runRequest]);

  useEffect(() => {
    if (findRequest) setFinding(true);
  }, [findRequest]);

  const columns = useMemo(() => prefs.columns.map((id) => COLUMN_BY_ID.get(id)).filter(Boolean) as Column[], [prefs.columns]);
  const sortColumn = COLUMN_BY_ID.get(prefs.sort.key) ?? COLUMN_BY_ID.get("cpu")!;

  const rows = useMemo(
    () => buildRows(store.procs, prefs.viewMode, prefs.sort, sortColumn.value, query, expanded, collapsed),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version, prefs.viewMode, prefs.sort, query, expanded, collapsed, sortColumn],
  );

  const totals = useMemo(() => {
    const s = store.system;
    if (!s) return {} as Record<string, string>;
    const m = s.memory;
    const out: Record<string, string> = {
      cpu: f.percent(s.cpu),
      memory: m.total ? f.percent(((m.total - m.available) / m.total) * 100) : "",
    };
    if (s.disks.length) out.disk = f.percent(Math.max(...s.disks.map((d) => d.active)));
    if (store.machine && !store.machine.netPerProcess) out.network = "–";
    else if (s.nets.length && store.machine) {
      const speed = store.machine.nets.reduce((a, n) => a + n.linkSpeed, 0);
      const used = s.nets.reduce((a, n) => a + n.sent + n.received, 0) * 8;
      out.network = speed ? f.percent((used / speed) * 100) : "";
    }
    if (s.gpus.length) out.gpu = f.percent(Math.max(...s.gpus.map((g) => g.usage)));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.version]);

  const row = selected ? rows.find((r) => r.key === selected) ?? null : null;
  const proc = row?.proc ?? null;

  const toggle = useCallback(
    (key: string) => {
      const treeLike = prefs.viewMode === "tree" || key.startsWith("s:");
      const set = treeLike ? setCollapsed : setExpanded;
      set((old) => {
        const next = new Set(old);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [prefs.viewMode],
  );

  const onSort = useCallback(
    (id: string) => {
      const c = COLUMN_BY_ID.get(id);
      if (!c) return;
      if (prefs.sort.key === id) setPrefs({ sort: { key: id, desc: !prefs.sort.desc } });
      else setPrefs({ sort: { key: id, desc: !!c.descFirst } });
    },
    [prefs.sort, setPrefs],
  );

  const onResize = useCallback((id: string, width: number) => setPrefs({ widths: { ...prefs.widths, [id]: width } }), [prefs.widths, setPrefs]);

  /** Asks to end a row: the whole app group in grouped mode, else the one process. */
  const askEnd = useCallback(
    (r: Row, tree: boolean) => {
      const p = r.proc;
      if (!p) return;
      const members = groupMembers(p, store.procs, prefs.viewMode);
      const req: EndRequest = { proc: p, members, tree, count: tree ? 0 : members.length };
      if (tree) {
        api.treeSize(p.pid).then((n) => {
          const r2 = { ...req, count: n };
          if (!prefs.confirmEnd && !p.critical) void endNow(r2);
          else setEnding(r2);
        });
        return;
      }
      if (!prefs.confirmEnd && !p.critical) void endNow(req);
      else setEnding(req);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prefs.viewMode, prefs.confirmEnd],
  );

  async function endNow(req: EndRequest) {
    const name = displayName(req.proc);
    try {
      if (req.tree) {
        const r = await api.endTree(req.proc.pid, req.proc.started);
        if (r.error) toast({ kind: "error", title: t("Couldn't end every process of {0}", name), description: r.error });
        else toast({ kind: "success", title: t("Ended {0}", name), description: t("{0} processes ended", r.ended) });
      } else {
        // Children first, so a parent doesn't restart them.
        const list = [...req.members].reverse();
        let error: string | null = null;
        for (const m of list) {
          try {
            await api.endProcess(m.pid, m.started);
          } catch (e) {
            const text = api.errorText(e);
            if (!text.includes("already ended")) error ??= text;
          }
        }
        if (error) toast({ kind: "error", title: t("Couldn't end {0}", name), description: error });
        else toast({ kind: "success", title: t("Ended {0}", name) });
      }
    } finally {
      setEnding(null);
    }
  }

  async function act(fn: () => Promise<unknown>, p: Proc) {
    try {
      await fn();
    } catch (e) {
      toast({ kind: "error", title: t("Couldn't change {0}", displayName(p)), description: api.errorText(e) });
    }
  }

  const priorityMenu = useCallback(
    (p: Proc, x: number, y: number) => {
      const current = p.d[D.priority];
      const levels: [api.PriorityName, string, number][] = [
        ["realtime", t("Realtime"), 24],
        ["high", t("High"), 13],
        ["aboveNormal", t("Above normal"), 10],
        ["normal", t("Normal"), 8],
        ["belowNormal", t("Below normal"), 6],
        ["idle", t("Low"), 4],
      ];
      openMenu({
        x,
        y,
        items: [
          { type: "heading", label: t("Priority of {0}", displayName(p)) },
          ...levels.map(([name, label, base]) => ({
            label,
            checked: current === base,
            onSelect: () => void act(() => api.setPriority(p.pid, p.started, name), p),
          })),
        ],
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [openMenu],
  );

  const onMenu = useCallback(
    (r: Row, x: number, y: number) => {
      const p = r.proc;
      if (!p) return;
      const flags = p.d[D.flags];
      const suspended = (flags & FLAG_SUSPENDED) !== 0;
      const eco = (flags & FLAG_ECO) !== 0;
      const items: MenuItem[] = [
        { label: t("End task"), icon: CircleX, shortcut: "Del", danger: true, onSelect: () => askEnd(r, false) },
        { label: t("End process tree"), shortcut: "Shift+Del", danger: true, onSelect: () => askEnd(r, true) },
        { type: "separator" },
        {
          label: suspended ? t("Resume") : t("Suspend"),
          icon: suspended ? Play : Pause,
          onSelect: () => void act(() => api.suspendProcess(p.pid, p.started, suspended), p),
        },
        {
          label: t("Efficiency mode"),
          icon: Leaf,
          checked: eco,
          onSelect: () => void act(() => api.setEfficiency(p.pid, p.started, !eco), p),
        },
        { label: t("Set priority…"), icon: Gauge, onSelect: () => window.setTimeout(() => priorityMenu(p, x, y), 0) },
        { label: t("Set affinity…"), icon: Cpu, onSelect: () => setAffinity(p) },
        { type: "separator" },
        { label: t("Open file location"), icon: FolderOpen, disabled: !p.path, onSelect: () => void revealItemInDir(p.path).catch(() => {}) },
        {
          label: t("Copy details"),
          icon: Copy,
          onSelect: () => copyText(`${displayName(p)}\t${p.name}\tPID ${p.pid}\t${p.path}`, t("details")),
        },
        {
          label: t("Search online"),
          icon: Globe,
          onSelect: () => void openUrl(`https://www.bing.com/search?q=${encodeURIComponent(`${p.name} ${p.description}`.trim())}`).catch(() => {}),
        },
        { type: "separator" },
        { label: t("Properties"), icon: Info, shortcut: "Enter", onSelect: () => setProps({ pid: p.pid, started: p.started }) },
      ];
      openMenu({ items, x, y });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [askEnd, openMenu, priorityMenu],
  );

  const onOpenRow = useCallback(
    (r: Row) => {
      if (r.proc) setProps({ pid: r.proc.pid, started: r.proc.started });
      else if (r.hasChildren) toggle(r.key);
    },
    [toggle],
  );

  /** Selects a process, opening whatever group or tree branch hides it. */
  const reveal = useCallback(
    (pid: number) => {
      const target = store.procs.get(pid);
      if (!target) return;
      const chain: Proc[] = [target];
      for (let p = parentOf(target, store.procs); p && chain.length < 64; p = parentOf(p, store.procs)) chain.unshift(p);
      if (prefs.viewMode === "tree") {
        const keys = chain.map((_, i) => "t/" + chain.slice(0, i + 1).map((c) => c.pid).join("/"));
        setCollapsed((old) => new Set([...old].filter((k) => !keys.includes(k))));
        setSelected(keys[keys.length - 1]);
      } else if (prefs.viewMode === "list") {
        setSelected(`p${pid}`);
      } else {
        // The group root: the furthest ancestor running the same program.
        let root = target;
        for (let i = chain.length - 2; i >= 0; i--) {
          if ((chain[i].path || chain[i].name).toLowerCase() === (root.path || root.name).toLowerCase()) root = chain[i];
          else break;
        }
        const rootRow = rows.find((r) => r.proc?.pid === root.pid && r.depth === 0);
        if (!rootRow) return;
        if (root.pid === pid) setSelected(rootRow.key);
        else {
          setExpanded((old) => new Set([...old, rootRow.key]));
          setSelected(`${rootRow.key}/${pid}`);
        }
      }
      setProps({ pid, started: target.started });
    },
    [prefs.viewMode, rows, store.procs],
  );

  useEffect(() => {
    if (revealRequest) reveal(revealRequest.pid);
    // Only when a new request comes in, not when `reveal` changes with the rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealRequest]);

  async function doExport(kind: "csv" | "json") {
    const procs = [...store.procs.values()].sort((a, b) => b.d[D.cpu] - a.d[D.cpu]);
    try {
      const path = await saveText(`${t("Processes")} ${stamp()}.${kind}`, kind === "csv" ? processesCsv(procs, columns) : processesJson(procs), kind);
      if (path) toast({ kind: "success", title: t("Exported {0} processes", procs.length), description: path });
    } catch (e) {
      toast({ kind: "error", title: t("Couldn't export"), description: api.errorText(e) });
    }
  }

  const exportMenu = (anchor: HTMLElement) =>
    openMenu({
      anchor,
      align: "end",
      items: [
        { label: t("CSV for Excel"), icon: FileSpreadsheet, onSelect: () => void doExport("csv") },
        { label: t("JSON"), icon: FileJson, onSelect: () => void doExport("json") },
      ],
    });

  useEffect(() => {
    if (exportRequest) void doExport("csv");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportRequest]);

  const onKey = useCallback(
    (e: React.KeyboardEvent, r: Row | null) => {
      if (e.key === "Delete" && r?.proc) {
        e.preventDefault();
        askEnd(r, e.shiftKey);
      }
    },
    [askEnd],
  );

  // Delete works from anywhere on the page, not just with the table focused.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target) || document.querySelector(".blanket")) return;
      if (e.key === "Delete" && row?.proc && !tableWrap.current?.contains(e.target as Node)) {
        e.preventDefault();
        askEnd(row, e.shiftKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [row, askEnd]);

  const modes: { id: ViewMode; label: string; icon: typeof Rows3 }[] = [
    { id: "grouped", label: t("Grouped"), icon: LayoutList },
    { id: "tree", label: t("Tree"), icon: ListTree },
    { id: "list", label: t("List"), icon: Rows3 },
  ];

  const count = store.procs.size;
  return (
    <div className="page processes-page">
      <div className="page-header">
        <h1 className="page-title">{t("Processes")}</h1>
        <div className={cx("search", query && "has-text")}>
          <Search size={16} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            placeholder={t("Search by name, PID, path or user")}
            aria-label={t("Search processes")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.stopPropagation();
                setQuery("");
              } else if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                tableWrap.current?.querySelector<HTMLElement>(".ptable")?.focus();
                const first = rows.find((r) => r.kind === "proc" && r.match) ?? rows.find((r) => r.kind === "proc");
                if (first) setSelected(first.key);
              }
            }}
          />
          {query && (
            <button type="button" className="search-clear" aria-label={t("Clear search")} onClick={() => setQuery("")}>
              <X size={14} />
            </button>
          )}
          <kbd className="search-kbd" aria-hidden="true">
            Ctrl+F
          </kbd>
        </div>
        <div className="page-actions">
          <div className="segmented" role="radiogroup" aria-label={t("Show processes as")}>
            {modes.map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={prefs.viewMode === m.id}
                className={cx("segment", prefs.viewMode === m.id && "is-selected")}
                onClick={() => setPrefs({ viewMode: m.id })}
              >
                <m.icon size={14} aria-hidden="true" />
                {m.label}
              </button>
            ))}
          </div>
          <Button className="btn-squeeze" iconBefore={Columns3} onClick={() => setChoosing(true)} tooltip={t("Choose the columns to show")}>
            {t("Columns")}
          </Button>
          <Button className="btn-squeeze" iconBefore={Download} onClick={(e) => exportMenu(e.currentTarget)} tooltip={t("Export the process list")} shortcut="Ctrl+E">
            {t("Export")}
          </Button>
          <Button className="btn-squeeze" iconBefore={FileSearch} onClick={() => setFinding(true)} shortcut="Ctrl+Shift+F" tooltip={t("Which app holds a file, folder, key or DLL")}>
            {t("Find in processes")}
          </Button>
          <Button className="btn-squeeze" iconBefore={SquareTerminal} onClick={() => setRunning(true)} shortcut="Ctrl+N" tooltip={t("Start a program, open a folder or document")}>
            {t("Run new task")}
          </Button>
          <Button appearance="danger" iconBefore={CircleX} disabled={!proc} onClick={() => row && askEnd(row, false)} shortcut="Del">
            {t("End task")}
          </Button>
        </div>
      </div>
      <div className={cx("processes-body", props && "has-props")}>
      <div className="panel table-panel" ref={tableWrap}>
        <ProcessTable
          label={t("Processes")}
          rows={rows}
          columns={columns}
          widths={prefs.widths}
          sort={prefs.sort}
          totals={totals}
          totalMemory={store.system?.memory.total ?? 0}
          showHeat={prefs.heat}
          selected={selected}
          onSelect={setSelected}
          onToggle={toggle}
          onSort={onSort}
          onResize={onResize}
          onOpen={onOpenRow}
          onMenu={onMenu}
          onKey={onKey}
        />
        {query && !rows.some((r) => r.kind === "proc") && (
          <div className="table-empty">{t("No process matches “{0}”", query)}</div>
        )}
      </div>
      {props && (
        <PropertiesPanel
          pid={props.pid}
          started={props.started}
          onClose={() => setProps(null)}
          onSelectPid={reveal}
          onEnd={(p) => {
            const r = rows.find((x) => x.proc?.pid === p.pid);
            askEnd(r ?? { key: `p${p.pid}`, kind: "proc", depth: 0, proc: p, agg: { cpu: 0, mem: 0, disk: 0, net: 0, gpu: 0, gpuMem: 0, count: 1 }, hasChildren: false, expanded: false, match: false }, false);
          }}
        />
      )}
      </div>
      <div className="statusbar" aria-live="off">
        <span>{t("{0} processes", f.num(count))}</span>
        {proc && (
          <span className="statusbar-selected">
            {displayName(proc)} · PID {proc.pid} · {f.memory(proc.d[D.mem])}
          </span>
        )}
      </div>
      {ending && <EndDialog request={ending} onConfirm={() => endNow(ending)} onClose={() => setEnding(null)} />}
      {finding && (
        <FindDialog
          onClose={() => setFinding(false)}
          onShow={(pid) => {
            setFinding(false);
            reveal(pid);
          }}
          onEnd={(pid) => {
            const p = store.procs.get(pid);
            setFinding(false);
            if (!p) return;
            const r = rows.find((x) => x.proc?.pid === pid);
            askEnd(r ?? { key: `p${pid}`, kind: "proc", depth: 0, proc: p, agg: { cpu: 0, mem: 0, disk: 0, net: 0, gpu: 0, gpuMem: 0, count: 1 }, hasChildren: false, expanded: false, match: false }, false);
          }}
        />
      )}
      {running && <RunDialog onClose={() => setRunning(false)} elevated={!!store.machine?.elevated} />}
      {affinity && <AffinityDialog proc={affinity} onClose={() => setAffinity(null)} />}
      {choosing && <ColumnsDialog columns={prefs.columns} onSave={(columns) => setPrefs({ columns })} onClose={() => setChoosing(false)} />}
    </div>
  );
}
