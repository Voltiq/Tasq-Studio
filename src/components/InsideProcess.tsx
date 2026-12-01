import { useEffect, useMemo, useState } from "react";
import { Copy, FolderOpen, RefreshCw, ShieldCheck, Unlink } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import * as api from "../lib/api";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { displayName } from "../lib/processes";
import { useStore } from "../lib/store";
import { toast } from "../lib/toast";
import type { HandleInfo, HandleList, ModuleInfo } from "../lib/types";
import { cx } from "../lib/utils";
import { CloseHandleDialog, type CloseHandleRequest } from "./CloseHandleDialog";
import { copyText } from "./PropertiesPanel";
import { SearchBox } from "./SearchBox";
import { Segmented } from "./SettingsDialog";
import { Button, IconButton } from "./ui/Button";
import { Spinner } from "./ui/Feedback";

/** Rows drawn at once; the search narrows the rest. */
const SHOWN = 300;

const hex = (n: number, width = 0) =>
  `0x${n.toString(16).toUpperCase().padStart(width, "0")}`;

/** The one refusal that restarting as administrator fixes (from inspect.rs). */
const NEED_ADMIN = "Restart Tasq Studio as administrator to look inside this process.";

type Load<T> =
  | { state: "loading" }
  | { state: "error"; message: string; needsAdmin: boolean }
  | { state: "done"; data: T };

/** Runs `read` for this process now and whenever `again` is called. */
function useRead<T>(
  read: () => Promise<T>,
  key: string,
): [Load<T>, () => void] {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setLoad((l) =>
      l.state === "done" && round > 0 ? l : { state: "loading" },
    );
    read()
      .then((data) => live && setLoad({ state: "done", data }))
      .catch(
        (e) => live && setLoad({ state: "error", message: api.errorText(e), needsAdmin: e === NEED_ADMIN }),
      );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round]);
  return [load, () => setRound((r) => r + 1)];
}

function restartAsAdmin() {
  void api
    .relaunchAsAdmin()
    .catch((e) =>
      toast({
        kind: "error",
        title: t("Still running without administrator rights"),
        description: api.errorText(e),
      }),
    );
}

/** Waiting, or why Windows said no (with the way out, when there is one). */
function Status({ load }: { load: Load<unknown> }) {
  const elevated = !!useStore().machine?.elevated;
  if (load.state === "loading")
    return (
      <div className="inside-status">
        <Spinner size={20} />
        <span>{t("Reading…")}</span>
      </div>
    );
  if (load.state === "error")
    return (
      <div className="inside-status">
        <p>{load.message}</p>
        {!elevated && load.needsAdmin && (
          <Button
            spacing="compact"
            iconBefore={ShieldCheck}
            onClick={restartAsAdmin}
          >
            {t("Restart as administrator")}
          </Button>
        )}
      </div>
    );
  return null;
}

function More({ shown, total }: { shown: number; total: number }) {
  if (total <= shown) return null;
  return (
    <p className="inside-more">
      {t(
        "Showing {0} of {1}. Search to find the rest.",
        f.num(shown),
        f.num(total),
      )}
    </p>
  );
}

const isMicrosoft = (m: ModuleInfo) => /^microsoft/i.test(m.company);

/** The DLLs (and the program itself) loaded into a process. */
export function ModulesTab({ pid, started }: { pid: number; started: number }) {
  const [load, again] = useRead(
    () => api.processModules(pid),
    `${pid}:${started}`,
  );
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<"all" | "others">("all");

  const all = load.state === "done" ? load.data : [];
  const others = all.filter((m) => !isMicrosoft(m)).length;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    // The program first, then by name.
    const [main, ...rest] = all;
    const sorted = main
      ? [main, ...rest.sort((a, b) => a.name.localeCompare(b.name))]
      : [];
    return sorted.filter(
      (m) =>
        (only === "all" || !isMicrosoft(m)) &&
        (!q ||
          m.name.toLowerCase().includes(q) ||
          m.path.toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q) ||
          m.company.toLowerCase().includes(q)),
    );
  }, [all, query, only]);

  return (
    <div className="inside">
      <div className="inside-tools">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder={t("Search modules")}
        />
        <IconButton
          icon={RefreshCw}
          label={t("Read again")}
          spacing="compact"
          onClick={again}
        />
      </div>
      {load.state === "done" ? (
        <>
          <div className="inside-summary">
            <Segmented
              label={t("Show")}
              value={only}
              options={[
                { value: "all", label: t("All ({0})", f.num(all.length)) },
                {
                  value: "others",
                  label: t("Not by Microsoft ({0})", f.num(others)),
                },
              ]}
              onChange={setOnly}
            />
          </div>
          <ul className="inside-list" aria-label={t("Modules")}>
            {rows.slice(0, SHOWN).map((m) => (
              <li
                key={m.base + m.path}
                className="inside-row"
                title={`${m.path}\n${t("Loaded at {0}", hex(m.base))}`}
              >
                <div className="inside-row-text">
                  <b>{m.name}</b>
                  <span>
                    {[m.description, m.company].filter(Boolean).join(" · ") ||
                      m.path}
                  </span>
                </div>
                <span className="inside-row-meta">{f.bytes(m.size)}</span>
                <span className="inside-row-actions">
                  <IconButton
                    icon={FolderOpen}
                    label={t("Open file location")}
                    spacing="compact"
                    onClick={() => void revealItemInDir(m.path).catch(() => {})}
                  />
                  <IconButton
                    icon={Copy}
                    label={t("Copy path")}
                    spacing="compact"
                    onClick={() => copyText(m.path, t("path"))}
                  />
                </span>
              </li>
            ))}
          </ul>
          {rows.length === 0 && (
            <p className="inside-more">
              {query
                ? t("No module matches “{0}”", query)
                : t("Every module is by Microsoft.")}
            </p>
          )}
          <More shown={SHOWN} total={rows.length} />
        </>
      ) : (
        <Status load={load} />
      )}
    </div>
  );
}

/** What a handle points to, in words; a process or thread links to it. */
function HandleName({
  h,
  onSelectPid,
}: {
  h: HandleInfo;
  onSelectPid: (pid: number) => void;
}) {
  const store = useStore();
  if (h.pid != null) {
    const p = store.procs.get(h.pid);
    const who = p ? `${displayName(p)} (${h.pid})` : t("{0} (ended)", h.pid);
    const link = p ? (
      <button
        type="button"
        className="link-button"
        onClick={() => onSelectPid(h.pid!)}
      >
        {who}
      </button>
    ) : (
      <span className="muted">{who}</span>
    );
    return h.tid != null ? (
      <>
        {t("Thread {0} of", h.tid)} {link}
      </>
    ) : (
      link
    );
  }
  return h.name ? <>{h.name}</> : <span className="muted">{t("No name")}</span>;
}

/** Files, registry keys, events, other processes… everything a process holds open. */
export function HandlesTab({
  pid,
  started,
  onSelectPid,
}: {
  pid: number;
  started: number;
  onSelectPid: (pid: number) => void;
}) {
  const [load, again] = useRead<HandleList>(
    () => api.processHandles(pid),
    `${pid}:${started}`,
  );
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<string | null>(null);
  const [unnamed, setUnnamed] = useState(false);
  const [closing, setClosing] = useState<CloseHandleRequest | null>(null);
  const store = useStore();
  const elevated = !!store.machine?.elevated;
  const proc = store.procs.get(pid);
  // Windows' own processes keep their handles; so does Tasq Studio.
  const canClose = !!proc && proc.started === started && !proc.critical && pid > 4;

  const data = load.state === "done" ? load.data : { list: [], named: true };
  const hasName = (h: HandleInfo) => !!h.name || h.pid != null;
  const visible =
    data.named && !unnamed ? data.list.filter(hasName) : data.list;
  const kinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const h of visible) counts.set(h.kind, (counts.get(h.kind) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [visible]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visible
      .filter(
        (h) =>
          (!kind || h.kind === kind) &&
          (!q ||
            h.name.toLowerCase().includes(q) ||
            h.kind.toLowerCase().includes(q) ||
            hex(h.value).toLowerCase().includes(q) ||
            String(h.pid ?? "") === q),
      )
      .sort(
        (a, b) =>
          a.kind.localeCompare(b.kind) ||
          a.name.localeCompare(b.name) ||
          a.value - b.value,
      );
  }, [visible, query, kind]);

  return (
    <div className="inside">
      <div className="inside-tools">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder={t("Search handles")}
        />
        <IconButton
          icon={RefreshCw}
          label={t("Read again")}
          spacing="compact"
          onClick={again}
        />
      </div>
      {load.state === "done" ? (
        <>
          {!data.named && (
            <div className="inside-notice">
              <span>
                {t(
                  "Windows shows what these handles point to only to administrators.",
                )}
              </span>
              {!elevated && (
                <Button
                  spacing="compact"
                  iconBefore={ShieldCheck}
                  onClick={restartAsAdmin}
                >
                  {t("Restart as administrator")}
                </Button>
              )}
            </div>
          )}
          <div className="inside-kinds" role="group" aria-label={t("Types")}>
            <button
              type="button"
              className={cx("kind-chip", !kind && "is-selected")}
              aria-pressed={!kind}
              onClick={() => setKind(null)}
            >
              {t("All")} <b>{f.num(visible.length)}</b>
            </button>
            {kinds.map(([k, n]) => (
              <button
                key={k}
                type="button"
                className={cx("kind-chip", kind === k && "is-selected")}
                aria-pressed={kind === k}
                onClick={() => setKind(kind === k ? null : k)}
              >
                {k} <b>{f.num(n)}</b>
              </button>
            ))}
          </div>
          {data.named && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={unnamed}
                onChange={(e) => setUnnamed(e.target.checked)}
              />
              {t(
                "Show unnamed handles ({0})",
                f.num(data.list.length - data.list.filter(hasName).length),
              )}
            </label>
          )}
          <ul className="inside-list" aria-label={t("Handles")}>
            {rows.slice(0, SHOWN).map((h) => (
              <li
                key={h.value}
                className="inside-row is-handle"
                title={`${t("Handle {0}", hex(h.value))} · ${t("Access {0}", hex(h.access, 8))}`}
              >
                <span className="kind-tag">{h.kind}</span>
                <div className="inside-row-text is-name">
                  <span>
                    <HandleName h={h} onSelectPid={onSelectPid} />
                  </span>
                </div>
                <span className="inside-row-meta">{hex(h.value)}</span>
                {h.name && h.pid == null && (
                  <span className="inside-row-actions">
                    <IconButton
                      icon={Copy}
                      label={t("Copy name")}
                      spacing="compact"
                      onClick={() => copyText(h.name, t("name"))}
                    />
                    {canClose && (
                      <IconButton
                        icon={Unlink}
                        label={t("Close handle…")}
                        spacing="compact"
                        onClick={() =>
                          setClosing({
                            pid,
                            started,
                            app: displayName(proc!),
                            value: h.value,
                            kind: h.kind,
                            name: h.name,
                          })
                        }
                      />
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {rows.length === 0 && (
            <p className="inside-more">
              {query
                ? t("No handle matches “{0}”", query)
                : t("No handles of this type.")}
            </p>
          )}
          <More shown={SHOWN} total={rows.length} />
        </>
      ) : (
        <Status load={load} />
      )}
      {closing && (
        <CloseHandleDialog
          request={closing}
          onClose={() => setClosing(null)}
          onDone={() => {
            setClosing(null);
            again();
          }}
        />
      )}
    </div>
  );
}
