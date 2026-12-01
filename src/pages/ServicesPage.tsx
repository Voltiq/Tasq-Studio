import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Copy, ExternalLink, Globe, ListTree, Play, RotateCw, Square } from "lucide-react";
import { errorText, runTask } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { Service } from "../lib/types";
import { DataTable, type DCol } from "../components/DataTable";
import { copyText } from "../components/PropertiesPanel";
import { SearchBox } from "../components/SearchBox";
import { Segmented } from "../components/SettingsDialog";
import { Button } from "../components/ui/Button";
import type { MenuRequest } from "../components/ui/Menu";

type Filter = "all" | "running" | "stopped";

export const STATUS_LABEL: Record<Service["status"], () => string> = {
  running: () => t("Running"),
  stopped: () => t("Stopped"),
  starting: () => t("Starting"),
  stopping: () => t("Stopping"),
  paused: () => t("Paused"),
  other: () => t("Other"),
};

export const START_LABEL: Record<Service["startType"], () => string> = {
  auto: () => t("Automatic"),
  delayed: () => t("Automatic (delayed)"),
  manual: () => t("Manual"),
  disabled: () => t("Disabled"),
  boot: () => t("Boot"),
  system: () => t("System"),
  other: () => "–",
};

export function ServicesPage({ openMenu, onGoToProcess, visible }: { openMenu: (m: MenuRequest) => void; onGoToProcess: (pid: number) => void; visible: boolean }) {
  const [list, setList] = useState<Service[] | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState({ key: "display", desc: false });
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    invoke<Service[]>("services")
      .then(setList)
      .catch((e) => {
        setList([]);
        toast({ kind: "error", title: t("Couldn't read the services"), description: errorText(e) });
      });
  }, []);

  // Statuses change on their own; refresh every few seconds while the page is in view.
  useEffect(() => {
    if (!visible) return;
    load();
    const timer = window.setInterval(load, 3000);
    return () => window.clearInterval(timer);
  }, [load, visible]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list ?? []).filter(
      (s) =>
        (filter === "all" || (filter === "running" ? s.status === "running" : s.status !== "running")) &&
        (!q || `${s.name} ${s.display} ${s.description} ${s.group} ${s.pid || ""}`.toLowerCase().includes(q)),
    );
  }, [list, query, filter]);
  const svc = list?.find((s) => s.name === selected) ?? null;

  async function act(s: Service, action: "start" | "stop" | "restart") {
    setBusy(s.name);
    try {
      await invoke("service_action", { name: s.name, action });
      const done = { start: t("Started {0}", s.display), stop: t("Stopping {0}", s.display), restart: t("Restarted {0}", s.display) }[action];
      toast({ kind: "success", title: done });
    } catch (e) {
      toast({ kind: "error", title: t("Couldn't change {0}", s.display), description: errorText(e) });
    } finally {
      setBusy(null);
      load();
    }
  }

  const columns: DCol<Service>[] = [
    {
      id: "display",
      label: t("Name"),
      width: 260,
      flex: true,
      value: (s) => s.display.toLowerCase(),
      render: (s) => (
        <span className="cell-text" data-tooltip={s.description || s.display}>
          {s.display}
        </span>
      ),
    },
    { id: "name", label: t("Service name"), width: 170, value: (s) => s.name.toLowerCase(), render: (s) => <span className="cell-text">{s.name}</span> },
    { id: "pid", label: t("PID"), width: 72, numeric: true, value: (s) => s.pid, render: (s) => <span className="cell-text">{s.pid || ""}</span> },
    {
      id: "status",
      label: t("Status"),
      width: 110,
      value: (s) => STATUS_LABEL[s.status](),
      render: (s) => <span key={s.status} className={s.status === "running" ? "lozenge lozenge-success" : "lozenge"}>{STATUS_LABEL[s.status]()}</span>,
    },
    { id: "start", label: t("Start type"), width: 150, value: (s) => START_LABEL[s.startType](), render: (s) => <span className="cell-text">{START_LABEL[s.startType]()}</span> },
    { id: "group", label: t("Group"), width: 140, value: (s) => s.group, render: (s) => <span className="cell-text">{s.group}</span> },
    { id: "account", label: t("Log on as"), width: 170, value: (s) => s.account, render: (s) => <span className="cell-text">{s.account}</span> },
  ];

  const menu = (s: Service, x: number, y: number) =>
    openMenu({
      x,
      y,
      items: [
        { label: t("Start"), icon: Play, disabled: s.status !== "stopped", onSelect: () => void act(s, "start") },
        { label: t("Stop"), icon: Square, disabled: s.status !== "running", danger: true, onSelect: () => void act(s, "stop") },
        { label: t("Restart"), icon: RotateCw, disabled: s.status !== "running", onSelect: () => void act(s, "restart") },
        { type: "separator" },
        { label: t("Go to process"), icon: ListTree, disabled: !s.pid, onSelect: () => onGoToProcess(s.pid) },
        { label: t("Copy name"), icon: Copy, onSelect: () => copyText(s.name, t("name")) },
        { label: t("Search online"), icon: Globe, onSelect: () => void openUrl(`https://www.bing.com/search?q=${encodeURIComponent(`${s.name} service ${s.display}`)}`).catch(() => {}) },
        { label: t("Open Services"), icon: ExternalLink, onSelect: () => void runTask("services.msc", false).catch(() => {}) },
      ],
    });

  const running = (list ?? []).filter((s) => s.status === "running").length;
  return (
    <div className="page list-page">
      <div className="page-header">
        <h1 className="page-title">{t("Services")}</h1>
        <SearchBox value={query} onChange={setQuery} placeholder={t("Search services")} />
        <div className="page-actions">
          <Segmented
            label={t("Show")}
            value={filter}
            options={[
              { value: "all", label: t("All") },
              { value: "running", label: t("Running") },
              { value: "stopped", label: t("Stopped") },
            ]}
            onChange={setFilter}
          />
          <Button iconBefore={Play} disabled={!svc || svc.status !== "stopped"} loading={busy === svc?.name} onClick={() => svc && act(svc, "start")}>
            {t("Start")}
          </Button>
          <Button iconBefore={Square} disabled={!svc || svc.status !== "running"} onClick={() => svc && act(svc, "stop")}>
            {t("Stop")}
          </Button>
          <Button iconBefore={RotateCw} disabled={!svc || svc.status !== "running"} onClick={() => svc && act(svc, "restart")}>
            {t("Restart")}
          </Button>
        </div>
      </div>
      <div className="panel table-panel">
        <DataTable
          label={t("Services")}
          items={shown}
          columns={columns}
          getKey={(s) => s.name}
          selected={selected}
          onSelect={setSelected}
          onMenu={menu}
          onOpen={(s) => s.pid && onGoToProcess(s.pid)}
          sort={sort}
          onSort={setSort}
          dim={(s) => s.status !== "running"}
          empty={list === null ? t("Loading…") : t("No service matches")}
        />
      </div>
      <div className="statusbar">
        <span>{t("{0} services, {1} running", list?.length ?? 0, running)}</span>
        {svc?.description && <span className="statusbar-selected status-ellipsis">{svc.description}</span>}
      </div>
    </div>
  );
}
