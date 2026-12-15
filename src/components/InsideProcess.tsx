import { useEffect, useMemo, useState } from "react";
import { Copy, FolderOpen, RefreshCw, ShieldAlert, ShieldCheck, ShieldX, Unlink } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import * as api from "../lib/api";
import * as f from "../lib/format";
import { t, te } from "../lib/i18n";
import { displayName } from "../lib/processes";
import { useStore } from "../lib/store";
import { toast } from "../lib/toast";
import type { FileSignature, HandleInfo, HandleList, ModuleInfo } from "../lib/types";
import { cx } from "../lib/utils";
import { CloseHandleDialog, type CloseHandleRequest } from "./CloseHandleDialog";
import { copyText } from "./PropertiesPanel";
import { SearchBox } from "./SearchBox";
import { Segmented } from "./SettingsDialog";
import { Button, IconButton } from "./ui/Button";
import { Spinner } from "./ui/Feedback";

/** Rows drawn at once; the search narrows the rest. */
export const SHOWN = 300;

const hex = (n: number, width = 0) =>
  `0x${n.toString(16).toUpperCase().padStart(width, "0")}`;

/** The one refusal that restarting as administrator fixes (from inspect.rs). */
export const NEED_ADMIN = "Restart Tasq Studio as administrator to look inside this process.";

export type Load<T> =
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

export function restartAsAdmin() {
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
export function Status({ load }: { load: Load<unknown> }) {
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

export function More({ shown, total }: { shown: number; total: number }) {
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

type Signatures = Map<string, FileSignature>;

/** Files checked per call: few enough that closing the tab soon stops the work. */
const BATCH = 40;

/** Who signed each module, filled in a batch at a time while the tab is open. */
function useSignatures(modules: ModuleInfo[]): [Signatures, boolean] {
  const [found, setFound] = useState<Signatures>(new Map());
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let live = true;
    const paths = [...new Set(modules.map((m) => m.path))];
    setFound(new Map());
    setChecking(paths.length > 0);
    void (async () => {
      const all: Signatures = new Map();
      try {
        for (let i = 0; live && i < paths.length; i += BATCH) {
          const part = paths.slice(i, i + BATCH);
          const sigs = await api.fileSignatures(part);
          part.forEach((p, n) => all.set(p, sigs[n]));
          if (live) setFound(new Map(all));
        }
      } catch {
        // The list is complete without them.
      }
      if (live) setChecking(false);
    })();
    return () => {
      live = false;
    };
  }, [modules]);
  return [found, checking];
}

/** By Microsoft, going by the file's own claim unless someone else signed it. */
const isMicrosoft = (m: ModuleInfo, s?: FileSignature) =>
  /^microsoft/i.test(m.company) && !(s?.status === "valid" && !s.microsoft);

const isUnverified = (s?: FileSignature) =>
  s?.status === "unsigned" || s?.status === "invalid";

/** What the signature says, in words; empty while it isn't known. */
function signatureText(s?: FileSignature) {
  if (s?.status === "valid") return t("Signed by {0}", s.publisher);
  if (s?.status === "unsigned") return t("Not signed");
  if (s?.status === "invalid")
    return t("Signature not valid: {0}", te(s.problem));
  return "";
}

function SignatureIcon({ s }: { s?: FileSignature }) {
  if (!s || s.status === "unknown") return <span className="signature" />;
  const Icon =
    s.status === "valid"
      ? ShieldCheck
      : s.status === "unsigned"
        ? ShieldAlert
        : ShieldX;
  return (
    <span
      className={`signature is-${s.status}`}
      role="img"
      aria-label={signatureText(s)}
    >
      <Icon size={14} aria-hidden="true" />
    </span>
  );
}

const NO_MODULES: ModuleInfo[] = [];

/** The DLLs (and the program itself) loaded into a process. */
export function ModulesTab({ pid, started }: { pid: number; started: number }) {
  const [load, again] = useRead(
    () => api.processModules(pid),
    `${pid}:${started}`,
  );
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<"all" | "others" | "unverified">("all");

  const all = load.state === "done" ? load.data : NO_MODULES;
  const [signatures, checking] = useSignatures(all);
  const others = all.filter(
    (m) => !isMicrosoft(m, signatures.get(m.path)),
  ).length;
  const unverified = all.filter((m) =>
    isUnverified(signatures.get(m.path)),
  ).length;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    // The program first, then by name.
    const [main, ...rest] = all;
    const sorted = main
      ? [main, ...rest.sort((a, b) => a.name.localeCompare(b.name))]
      : [];
    return sorted.filter(
      (m) =>
        (only === "all" ||
          (only === "others"
            ? !isMicrosoft(m, signatures.get(m.path))
            : isUnverified(signatures.get(m.path)))) &&
        (!q ||
          m.name.toLowerCase().includes(q) ||
          m.path.toLowerCase().includes(q) ||
          m.description.toLowerCase().includes(q) ||
          m.company.toLowerCase().includes(q) ||
          signatures.get(m.path)?.publisher.toLowerCase().includes(q)),
    );
  }, [all, query, only, signatures]);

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
                {
                  value: "unverified",
                  label: t("Unverified ({0})", f.num(unverified)),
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
                title={[
                  m.path,
                  t("Loaded at {0}", hex(m.base)),
                  signatureText(signatures.get(m.path)),
                ]
                  .filter(Boolean)
                  .join("\n")}
              >
                <SignatureIcon s={signatures.get(m.path)} />
                <div className="inside-row-text">
                  <b>{m.name}</b>
                  <span>
                    {[
                      m.description,
                      signatures.get(m.path)?.publisher || m.company,
                    ]
                      .filter(Boolean)
                      .join(" · ") || m.path}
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
                : only === "others"
                  ? t("Every module is by Microsoft.")
                  : checking
                    ? t("Checking signatures…")
                    : t("No module is unsigned or has a bad signature.")}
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
