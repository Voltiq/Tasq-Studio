import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { COLUMN_BY_ID, type Column } from "../lib/columns";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import type { Agg, Row } from "../lib/processes";
import type { Prefs } from "../lib/settings";
import { useStore } from "../lib/store";
import { D, type UserSession } from "../lib/types";
import { ProcessTable } from "../components/ProcessTable";

const COLS = ["name", "status", "cpu", "memory", "disk", "network", "gpu"];

/** One row per signed-in user with what their processes use; open a user to see the processes. */
export function UsersPage({ prefs, onOpenProcess }: { prefs: Prefs; onOpenProcess: (pid: number) => void }) {
  const store = useStore();
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [sort, setSort] = useState({ key: "cpu", desc: true });

  useEffect(() => {
    const load = () =>
      invoke<UserSession[]>("user_sessions")
        .then(setSessions)
        .catch(() => setSessions([]));
    load();
    const timer = window.setInterval(load, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const columns = useMemo(() => COLS.map((id) => COLUMN_BY_ID.get(id)!) as Column[], []);
  const sortCol = COLUMN_BY_ID.get(sort.key) ?? COLUMN_BY_ID.get("cpu")!;

  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const s of sessions) {
      const procs = [...store.procs.values()].filter((p) => p.session === s.id);
      const agg: Agg = { cpu: 0, mem: 0, disk: 0, net: 0, gpu: 0, gpuMem: 0, count: 0 };
      const items = procs.map((p) => {
        const a: Agg = { cpu: p.d[D.cpu], mem: p.d[D.mem], disk: p.d[D.read] + p.d[D.write], net: p.d[D.net], gpu: p.d[D.gpu], gpuMem: p.d[D.gpuMem], count: 1 };
        agg.cpu += a.cpu;
        agg.mem += a.mem;
        agg.disk += a.disk;
        agg.net += a.net;
        agg.gpu = Math.min(100, agg.gpu + a.gpu);
        agg.count++;
        return { p, a };
      });
      const key = `u:${s.id}`;
      const open = !collapsed.has(key);
      const name = s.domain && s.domain !== "." ? `${s.user}` : s.user;
      out.push({
        key,
        kind: "section",
        depth: 0,
        label: s.state === "Active" ? t("{0} ({1} processes)", name, agg.count) : t("{0} ({1} processes, {2})", name, agg.count, t(s.state)),
        agg,
        totals: true,
        hasChildren: items.length > 0,
        expanded: open,
        match: false,
      });
      if (!open) continue;
      items.sort((x, y) => {
        const va = sortCol.value(x.p, x.a);
        const vb = sortCol.value(y.p, y.a);
        const r = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
        return sort.desc ? -r : r;
      });
      for (const { p, a } of items) out.push({ key: `${key}/${p.pid}`, kind: "proc", depth: 0, proc: p, agg: a, hasChildren: false, expanded: false, match: false });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.version, sessions, collapsed, sort]);

  const toggle = useCallback((key: string) => {
    setCollapsed((old) => {
      const n = new Set(old);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }, []);
  const onSort = useCallback((id: string) => setSort((s) => (s.key === id ? { key: id, desc: !s.desc } : { key: id, desc: !!COLUMN_BY_ID.get(id)?.descFirst })), []);
  const noop = useCallback(() => {}, []);
  const onOpen = useCallback((r: Row) => (r.proc ? onOpenProcess(r.proc.pid) : toggle(r.key)), [onOpenProcess, toggle]);

  const sys = store.system;
  const totals: Record<string, string> = sys
    ? { cpu: f.percent(sys.cpu), memory: f.percent(((sys.memory.total - sys.memory.available) / sys.memory.total) * 100) }
    : {};

  return (
    <div className="page list-page">
      <div className="page-header">
        <h1 className="page-title">{t("Users")}</h1>
      </div>
      <div className="panel table-panel">
        <ProcessTable
          label={t("Users")}
          rows={rows}
          columns={columns}
          widths={prefs.widths}
          sort={sort}
          totals={totals}
          totalMemory={sys?.memory.total ?? 0}
          showHeat={prefs.heat}
          selected={selected}
          onSelect={setSelected}
          onToggle={toggle}
          onSort={onSort}
          onResize={noop}
          onOpen={onOpen}
          onMenu={noop}
        />
      </div>
      <div className="statusbar">
        <span>{t("{0} signed in", sessions.length)}</span>
        <span>{t("Double-click a process to see it on the Processes page.")}</span>
      </div>
    </div>
  );
}
