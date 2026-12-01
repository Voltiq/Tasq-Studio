import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { CircleCheck, CircleSlash, Copy, FolderOpen, Globe, Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { errorText } from "../lib/api";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { StartupCandidate, StartupItem } from "../lib/types";
import { tx } from "../lib/tx";
import { AddStartupDialog } from "../components/AddStartupDialog";
import { Modal } from "../components/Modal";
import { DataTable, type DCol } from "../components/DataTable";
import { ProcIcon } from "../components/ProcIcon";
import { copyText } from "../components/PropertiesPanel";
import { SearchBox } from "../components/SearchBox";
import { Button } from "../components/ui/Button";
import type { MenuRequest } from "../components/ui/Menu";

export function StartupPage({ openMenu, elevated }: { openMenu: (m: MenuRequest) => void; elevated: boolean }) {
  const [items, setItems] = useState<StartupItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState({ key: "name", desc: false });
  /** The Add dialog, maybe with a program already chosen (dropped on the page). */
  const [adding, setAdding] = useState<{ initial: StartupCandidate | null } | null>(null);
  const [removing, setRemoving] = useState<StartupItem | null>(null);
  const [dropping, setDropping] = useState(false);
  const dialogOpen = useRef(false);
  dialogOpen.current = !!adding || !!removing;

  const load = useCallback(() => {
    invoke<StartupItem[]>("startup_items")
      .then(setItems)
      .catch((e) => {
        setItems([]);
        toast({ kind: "error", title: t("Couldn't read the startup apps"), description: errorText(e) });
      });
  }, []);
  useEffect(load, [load]);

  // Drop a program or shortcut anywhere on the page to add it.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    try {
      getCurrentWebview()
        .onDragDropEvent((e) => {
          if (dialogOpen.current) return;
          const p = e.payload;
          if (p.type === "enter") setDropping(p.paths.length > 0);
          else if (p.type === "leave") setDropping(false);
          else if (p.type === "drop") {
            setDropping(false);
            if (!p.paths.length) return;
            invoke<StartupCandidate>("startup_program", { path: p.paths[0] })
              .then((c) => setAdding({ initial: c }))
              .catch((err) => toast({ kind: "error", title: t("Couldn't add that"), description: errorText(err) }));
          }
        })
        .then((un) => (gone ? un() : (stop = un)))
        .catch(() => {});
    } catch {
      // Not inside Tauri (the browser preview).
    }
    return () => {
      gone = true;
      stop?.();
    };
  }, []);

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
          <span key="on" className="lozenge lozenge-success">{t("Enabled")}</span>
        ) : (
          <span key="off" className="lozenge" data-tooltip={i.disabledAt ? t("Disabled {0}", f.dateTime(i.disabledAt)) : undefined}>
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

  async function remove(i: StartupItem) {
    try {
      await invoke("remove_startup", { id: i.id });
      toast({ kind: "success", title: t("{0} removed from startup", i.name), description: t("It stays installed; it just won't start when you sign in.") });
      setSelected(null);
      load();
    } catch (e) {
      toast({ kind: "error", title: t("Couldn't change {0}", i.name), description: errorText(e) });
    }
    setRemoving(null);
  }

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
        { type: "separator" },
        { label: t("Remove from startup…"), icon: Trash2, disabled: !i.canChange, onSelect: () => setRemoving(i) },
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
            iconBefore={item?.enabled ? CircleSlash : CircleCheck}
            disabled={!item || !item.canChange}
            tooltip={item && !item.canChange ? t("Changing apps that start for every user needs administrator rights") : undefined}
            onClick={() => item && toggle(item)}
          >
            {item?.enabled === false ? t("Enable") : t("Disable")}
          </Button>
          <Button appearance="primary" iconBefore={Plus} tooltip={t("Choose an app, or drop a program or shortcut on this page")} onClick={() => setAdding({ initial: null })}>
            {t("Add app")}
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
          empty={
            items === null ? (
              t("Loading…")
            ) : query ? (
              t("Nothing matches “{0}”", query)
            ) : (
              <div className="table-empty-add">
                <span>{t("No apps start with Windows.")}</span>
                <Button appearance="primary" iconBefore={Plus} onClick={() => setAdding({ initial: null })}>
                  {t("Add app")}
                </Button>
              </div>
            )
          }
        />
      </div>
      {dropping && (
        <div className="drop-zone" aria-hidden="true">
          <Plus size={28} />
          {t("Drop to add it to startup")}
          <span>{t("A program (.exe) or a shortcut to one")}</span>
        </div>
      )}
      {adding && (
        <AddStartupDialog
          existing={items ?? []}
          elevated={elevated}
          initial={adding.initial}
          onClose={() => setAdding(null)}
          onAdded={(id, name) => {
            setAdding(null);
            setQuery("");
            setSelected(id);
            toast({ kind: "success", title: t("{0} will start with Windows", name), description: t("From your next sign-in.") });
            load();
          }}
        />
      )}
      {removing && (
        <Modal
          title={t("Remove {0} from startup?", removing.name)}
          role="alertdialog"
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button appearance="subtle" onClick={() => setRemoving(null)}>
                {t("Cancel")}
              </Button>
              <Button appearance="danger" iconBefore={Trash2} onClick={() => void remove(removing)}>
                {t("Remove")}
              </Button>
            </>
          }
        >
          <p className="dialog-text">
            {tx("{0} stays installed; it just won't start when you sign in. You can add it again any time.", <b>{removing.name}</b>)}{" "}
            {removing.location.startsWith("Startup folder") ? t("Its shortcut goes to the Recycle Bin.") : t("To keep the entry but stop it starting, disable it instead.")}
          </p>
          <p className="path-text dialog-path">{removing.command}</p>
        </Modal>
      )}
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
