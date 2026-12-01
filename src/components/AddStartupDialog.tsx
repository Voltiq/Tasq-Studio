import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, FolderOpen, Plus, Search, ShieldCheck } from "lucide-react";
import { errorText } from "../lib/api";
import { t } from "../lib/i18n";
import type { StartupCandidate, StartupItem } from "../lib/types";
import { cx } from "../lib/utils";
import { Modal } from "./Modal";
import { ProcIcon } from "./ProcIcon";
import { Button } from "./ui/Button";

const key = (path: string) => path.toLowerCase();

/**
 * Add a startup app in two steps: pick a program (installed apps from the
 * Start menu, or any file), then check its name, options and who it starts for.
 */
export function AddStartupDialog({
  existing,
  elevated,
  initial,
  onClose,
  onAdded,
}: {
  existing: StartupItem[];
  elevated: boolean;
  /** A program already chosen (dropped on the page): opens on the second step. */
  initial?: StartupCandidate | null;
  onClose: () => void;
  onAdded: (id: string, name: string) => void;
}) {
  const [apps, setApps] = useState<StartupCandidate[] | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<StartupCandidate | null>(initial ?? null);
  const [name, setName] = useState(initial?.name ?? "");
  const [args, setArgs] = useState(initial?.args ?? "");
  const [everyone, setEveryone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    invoke<StartupCandidate[]>("startup_candidates")
      .then(setApps)
      .catch(() => setApps([]));
  }, []);

  useEffect(() => {
    if (chosen) nameRef.current?.focus();
    else searchRef.current?.focus();
  }, [chosen]);

  const starting = useMemo(() => new Set(existing.map((i) => key(i.path))), [existing]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (apps ?? []).filter((a) => !q || a.name.toLowerCase().includes(q) || a.path.toLowerCase().includes(q));
  }, [apps, query]);

  function choose(c: StartupCandidate) {
    setChosen(c);
    setName(c.name);
    setArgs(c.args);
    setError(null);
  }

  async function browse() {
    setError(null);
    try {
      const path = await open({
        title: t("Choose a program to start with Windows"),
        multiple: false,
        directory: false,
        filters: [
          { name: t("Programs and shortcuts"), extensions: ["exe", "lnk", "bat", "cmd"] },
          { name: t("All files"), extensions: ["*"] },
        ],
      });
      if (typeof path !== "string") return;
      choose(await invoke<StartupCandidate>("startup_program", { path }));
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function add() {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const id = await invoke<string>("add_startup", { name: name.trim(), path: chosen.path, args: args.trim(), everyone });
      onAdded(id, name.trim());
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      nameRef.current?.select();
    }
  }

  const already = chosen && starting.has(key(chosen.path));

  return (
    <Modal
      title={t("Add a startup app")}
      size="medium"
      className="add-startup"
      onClose={onClose}
      footer={
        chosen ? (
          <>
            {!initial && (
              <Button appearance="subtle" iconBefore={ArrowLeft} className="footer-start" onClick={() => setChosen(null)}>
                {t("Back")}
              </Button>
            )}
            <Button appearance="subtle" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button appearance="primary" iconBefore={Plus} loading={busy} disabled={!name.trim()} onClick={add}>
              {t("Add to startup")}
            </Button>
          </>
        ) : (
          <>
            <Button iconBefore={FolderOpen} className="footer-start" onClick={browse}>
              {t("Browse for a program…")}
            </Button>
            <Button appearance="subtle" onClick={onClose}>
              {t("Cancel")}
            </Button>
          </>
        )
      }
    >
      {!chosen ? (
        <>
          <p className="dialog-text">{t("Choose an app to start each time you sign in to Windows.")}</p>
          <div className="search-input">
            <Search size={14} aria-hidden="true" />
            <input
              ref={searchRef}
              className="text-input"
              value={query}
              placeholder={t("Search installed apps")}
              aria-label={t("Search installed apps")}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && shown.length === 1) choose(shown[0]);
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  document.querySelector<HTMLButtonElement>(".app-pick-row:not(:disabled)")?.focus();
                }
              }}
            />
          </div>
          <div className="app-pick" role="listbox" aria-label={t("Installed apps")}>
            {apps === null ? (
              <p className="app-pick-empty">{t("Loading…")}</p>
            ) : shown.length === 0 ? (
              <p className="app-pick-empty">{query ? t("Nothing matches “{0}”", query) : t("No apps found in the Start menu.")}</p>
            ) : (
              shown.map((a) => {
                const on = starting.has(key(a.path));
                return (
                  <button
                    key={`${a.path}|${a.args}`}
                    type="button"
                    role="option"
                    aria-selected={false}
                    className={cx("app-pick-row", on && "is-on")}
                    data-tooltip={a.args ? `${a.path} ${a.args}` : a.path}
                    onClick={() => choose(a)}
                    onKeyDown={(e) => {
                      const sib = e.key === "ArrowDown" ? "nextElementSibling" : e.key === "ArrowUp" ? "previousElementSibling" : null;
                      if (!sib) return;
                      e.preventDefault();
                      const next = e.currentTarget[sib] as HTMLButtonElement | null;
                      if (next) next.focus();
                      else if (e.key === "ArrowUp") searchRef.current?.focus();
                    }}
                  >
                    <ProcIcon path={a.path} kind="app" />
                    <span className="cell-text">{a.name}</span>
                    {on && <span className="lozenge lozenge-success">{t("Starts already")}</span>}
                  </button>
                );
              })
            )}
          </div>
          <p className="dialog-hint">{t("Not in the list? Browse for it, or drop a program or shortcut on the Startup apps page.")}</p>
        </>
      ) : (
        <>
          <div className="app-chosen">
            <ProcIcon path={chosen.path} kind="app" />
            <div className="app-chosen-text">
              <strong>{chosen.name}</strong>
              <span className="path-text">{chosen.path}</span>
            </div>
          </div>
          {already && <p className="dialog-hint">{t("This program already starts with Windows. Adding it again starts a second copy, for example with other options.")}</p>}
          <label className="field">
            <span className="field-label">{t("Name")}</span>
            <input
              ref={nameRef}
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && name.trim() && void add()}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("Options (optional)")}</span>
            <input
              className="text-input mono-small"
              value={args}
              placeholder={t("for example --minimized")}
              onChange={(e) => setArgs(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && name.trim() && void add()}
            />
            <span className="field-help">{t("Passed to the program when it starts, if it understands them.")}</span>
          </label>
          <label className={cx("check-row", !elevated && "is-disabled")} data-tooltip={elevated ? undefined : t("Needs administrator rights: use the shield in the title bar to restart as administrator.")}>
            <input type="checkbox" checked={everyone} disabled={!elevated} onChange={(e) => setEveryone(e.target.checked)} />
            {!elevated && <ShieldCheck size={14} aria-hidden="true" />}
            {t("Start it for everyone who signs in to this PC")}
          </label>
        </>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
