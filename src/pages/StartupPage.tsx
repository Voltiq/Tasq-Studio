import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { CircleCheck, CircleSlash, Copy, FolderOpen, Globe, RefreshCw, ShieldCheck } from "lucide-react";
import { errorText } from "../lib/api";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { StartupItem } from "../lib/types";
import { DataTable, type DCol } from "../components/DataTable";
import { ProcIcon } from "../components/ProcIcon";
import { copyText } from "../components/PropertiesPanel";
import { SearchBox } from "../components/SearchBox";
import { Button } from "../components/ui/Button";
import type { MenuRequest } from "../components/ui/Menu";

export function StartupPage({ openMenu }: { openMenu: (m: MenuRequest) => void }) {
  const [items, setItems] = useState<StartupItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState({ key: "name", desc: false });

  const load = useCallback(() => {
    invoke<StartupItem[]>("startup_items")
      .then(setItems)
      .catch((e) => {
        setItems([]);
        toast({ kind: "error", title: t("Couldn't read the startup apps"), description: errorText(e) });
      });
  }, []);
  useEffect(load, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((i) => !q || `${i.name} ${i.publisher} ${i.command} ${i.location}`.toLowerCase().includes(q));
  }, [items, query]);
  const item = items?.find((i) => i.id === selected) ?? null;

  async function toggle(i: StartupItem) {
    try {
      await invoke("set_startup_enabled", { id: i.id, enabled: !i.enabled });
      toast({
        kind: "success",
        title: i.enabled ? t("{0} won't start with Windows", i.name) : t("{0} will start with Windows", i.name),
        description: t("From your next sign-in."),
      });
      load();
    } catch (e) {
      toast({ kind: "error", title: t("Couldn't change {0}", i.name), description: errorText(e) });
    }
  }

  const columns: DCol<StartupItem>[] = [
    {
      id: "name",
      label: t("Name"),
      width: 240,
      flex: true,
      value: (i) => i.name.toLowerCase(),
      render: (i) => (
        <>
          <ProcIcon path={i.path} />
          <span className="cell-text name-text" data-tooltip={i.name} data-tooltip-overflow="">
            {i.name}
          </span>
        </>
      ),
    },
    { id: "publisher", label: t("Publisher"), width: 180, value: (i) => i.publisher, render: (i) => <span className="cell-text">{i.publisher || "–"}</span> },
    {
      id: "status",
      label: t("Status"),
      width: 110,
      value: (i) => (i.enabled ? 0 : 1),
      render: (i) =>
        i.enabled ? (
          <span className="lozenge lozenge-success">{t("Enabled")}</span>
        ) : (
          <span className="lozenge" data-tooltip={i.disabledAt ? t("Disabled {0}", f.dateTime(i.disabledAt)) : undefined}>
            {t("Disabled")}
          </span>
        ),
    },
    { id: "location", label: t("Started from"), width: 190, value: (i) => t(i.location), render: (i) => <span className="cell-text">{t(i.location)}</span> },
    {
      id: "command",
      label: t("Command"),
      width: 320,
      value: (i) => i.command,
      render: (i) => (
        <span className="cell-text mono-small" data-tooltip={i.command} data-tooltip-overflow="">
          {i.command}
        </span>
      ),
    },
  ];

  const menu = (i: StartupItem, x: number, y: number) =>
    openMenu({
      x,
      y,
      items: [
        { label: i.enabled ? t("Disable") : t("Enable"), icon: i.enabled ? CircleSlash : CircleCheck, disabled: !i.canChange, onSelect: () => void toggle(i) },
        { type: "separator" },
        { label: t("Open file location"), icon: FolderOpen, disabled: !i.path, onSelect: () => void revealItemInDir(i.path).catch(() => {}) },
        { label: t("Copy command"), icon: Copy, onSelect: () => copyText(i.command, t("command")) },
        { label: t("Search online"), icon: Globe, onSelect: () => void openUrl(`https://www.bing.com/search?q=${encodeURIComponent(i.name)}`).catch(() => {}) },
      ],
    });

  const enabledCount = (items ?? []).filter((i) => i.enabled).length;
  return (
    <div className="page list-page">
      <div className="page-header">
        <h1 className="page-title">{t("Startup apps")}</h1>
        <SearchBox value={query} onChange={setQuery} placeholder={t("Search startup apps")} />
        <div className="page-actions">
          <Button iconBefore={RefreshCw} onClick={load}>
            {t("Refresh")}
          </Button>
          <Button
            appearance={item?.enabled ? "default" : "primary"}
            iconBefore={item?.enabled ? CircleSlash : CircleCheck}
            disabled={!item || !item.canChange}
            tooltip={item && !item.canChange ? t("Changing apps that start for every user needs administrator rights") : undefined}
            onClick={() => item && toggle(item)}
          >
            {item?.enabled === false ? t("Enable") : t("Disable")}
          </Button>
        </div>
      </div>
      <div className="panel table-panel">
        <DataTable
          label={t("Startup apps")}
          items={shown}
          columns={columns}
          getKey={(i) => i.id}
          selected={selected}
          onSelect={setSelected}
          onMenu={menu}
          onOpen={(i) => i.canChange && toggle(i)}
          sort={sort}
          onSort={setSort}
          dim={(i) => !i.enabled}
          empty={items === null ? t("Loading…") : query ? t("Nothing matches “{0}”", query) : t("No apps start with Windows.")}
        />
      </div>
      <div className="statusbar">
        <span>{t("{0} of {1} enabled", enabledCount, items?.length ?? 0)}</span>
        {item && !item.canChange && (
          <span className="statusbar-selected">
            <ShieldCheck size={12} aria-hidden="true" /> {t("Changing apps that start for every user needs administrator rights")}
          </span>
        )}
      </div>
    </div>
  );
}
