import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { FolderOpen, Trash2 } from "lucide-react";
import { errorText } from "../lib/api";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { UsageEntry, UsageHistory } from "../lib/types";
import { DataTable, type DCol } from "../components/DataTable";
import { Modal } from "../components/Modal";
import { ProcIcon } from "../components/ProcIcon";
import { SearchBox } from "../components/SearchBox";
import { Button } from "../components/ui/Button";
import type { MenuRequest } from "../components/ui/Menu";

/** What each program has used since a date, kept across runs. */
export function HistoryPage({ openMenu, visible }: { openMenu: (m: MenuRequest) => void; visible: boolean }) {
  const [usage, setUsage] = useState<UsageHistory | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState({ key: "cpu", desc: true });
  const [confirm, setConfirm] = useState(false);

  const load = useCallback(() => {
    invoke<UsageHistory>("usage_history")
      .then(setUsage)
      .catch((e) => toast({ kind: "error", title: t("Couldn't read the app history"), description: errorText(e) }));
  }, []);

  useEffect(() => {
    if (!visible) return;
    load();
    const timer = window.setInterval(load, 5000);
    return () => window.clearInterval(timer);
  }, [load, visible]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (usage?.entries ?? []).filter((e) => !q || `${e.name} ${e.path}`.toLowerCase().includes(q));
  }, [usage, query]);

  const columns: DCol<UsageEntry>[] = [
    {
      id: "name",
      label: t("Name"),
      width: 260,
      flex: true,
      value: (e) => e.name.toLowerCase(),
      render: (e) => (
        <>
          <ProcIcon path={e.path} />
          <span className="cell-text" data-tooltip={e.path || e.name}>
            {e.name}
          </span>
        </>
      ),
    },
    { id: "cpu", label: t("CPU time"), tooltip: t("Processor time used, all processors added up"), width: 110, numeric: true, descFirst: true, value: (e) => e.cpuSeconds, render: (e) => f.hms(e.cpuSeconds * 1000) },
    { id: "read", label: t("Disk read"), width: 110, numeric: true, descFirst: true, value: (e) => e.readBytes, render: (e) => f.bytes(e.readBytes) },
    { id: "write", label: t("Disk written"), width: 110, numeric: true, descFirst: true, value: (e) => e.writeBytes, render: (e) => f.bytes(e.writeBytes) },
    { id: "net", label: t("Network"), tooltip: t("Counted only while Tasq Studio runs as administrator"), width: 110, numeric: true, descFirst: true, value: (e) => e.netBytes, render: (e) => f.bytes(e.netBytes) },
    { id: "gpu", label: t("GPU time"), width: 100, numeric: true, descFirst: true, value: (e) => e.gpuSeconds, render: (e) => f.hms(e.gpuSeconds * 1000) },
    { id: "seen", label: t("Last used"), width: 170, numeric: true, descFirst: true, value: (e) => e.lastSeen, render: (e) => f.dateTime(e.lastSeen) },
  ];

  return (
    <div className="page list-page">
      <div className="page-header">
        <h1 className="page-title">{t("App history")}</h1>
        <SearchBox value={query} onChange={setQuery} placeholder={t("Search apps")} />
        <div className="page-actions">
          {usage && <span className="settings-hint">{t("Since {0}", f.dateTime(usage.since))}</span>}
          <Button iconBefore={Trash2} onClick={() => setConfirm(true)} disabled={!usage?.entries.length}>
            {t("Delete usage history")}
          </Button>
        </div>
      </div>
      <div className="panel table-panel">
        <DataTable
          label={t("App history")}
          items={shown}
          columns={columns}
          getKey={(e) => e.key}
          selected={selected}
          onSelect={setSelected}
          sort={sort}
          onSort={setSort}
          onMenu={(e, x, y) =>
            openMenu({ x, y, items: [{ label: t("Open file location"), icon: FolderOpen, disabled: !e.path, onSelect: () => void revealItemInDir(e.path).catch(() => {}) }] })
          }
          empty={usage === null ? t("Loading…") : t("Nothing counted yet. Usage adds up while Tasq Studio runs.")}
        />
      </div>
      <div className="statusbar">
        <span>{t("Counted while Tasq Studio runs, including in the notification area.")}</span>
      </div>
      {confirm && (
        <Modal
          title={t("Delete usage history?")}
          role="alertdialog"
          onClose={() => setConfirm(false)}
          footer={
            <>
              <Button appearance="subtle" onClick={() => setConfirm(false)}>
                {t("Cancel")}
              </Button>
              <Button
                appearance="danger"
                iconBefore={Trash2}
                onClick={async () => {
                  await invoke("reset_usage_history").catch(() => {});
                  setConfirm(false);
                  load();
                }}
              >
                {t("Delete")}
              </Button>
            </>
          }
        >
          <p className="dialog-text">{t("Every app's totals start again from zero, from now.")}</p>
        </Modal>
      )}
    </div>
  );
}
