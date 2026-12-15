import { useEffect, useRef, useState } from "react";
import { Copy, FolderOpen, Pause, Play, X, CircleX } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import * as api from "../lib/api";
import { priorityName, statusText } from "../lib/columns";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { displayName } from "../lib/processes";
import { useStore } from "../lib/store";
import { cx } from "../lib/utils";
import { toast } from "../lib/toast";
import { D, FLAG_SUSPENDED, type Connection, type Proc } from "../lib/types";
import { Graph } from "./Graph";
import { HandlesTab, ModulesTab } from "./InsideProcess";
import { ThreadsTab } from "./ThreadsTab";
import { ProcIcon } from "./ProcIcon";
import { Button, IconButton } from "./ui/Button";

const POINTS = 60;

type Tab = "overview" | "threads" | "modules" | "handles";

export function copyText(text: string, what: string) {
  navigator.clipboard
    .writeText(text)
    .then(() => toast({ kind: "success", title: t("Copied {0}", what) }))
    .catch(() =>
      toast({ kind: "error", title: t("Couldn't copy to the clipboard") }),
    );
}

/**
 * Everything about one process, kept live: what it is, where it came from,
 * and its CPU and memory over the last minute.
 */
export function PropertiesPanel({
  pid,
  started,
  onClose,
  onEnd,
  onSelectPid,
}: {
  pid: number;
  started: number;
  onClose: () => void;
  onEnd: (p: Proc) => void;
  onSelectPid: (pid: number) => void;
}) {
  const store = useStore();
  const live = store.procs.get(pid);
  const p = live && live.started === started ? live : undefined;
  const last = useRef<Proc | null>(null);
  if (p) last.current = p;
  const shown = p ?? last.current;
  const [tab, setTab] = useState<Tab>("overview");
  const [cmd, setCmd] = useState<string | null>(null);
  const [conns, setConns] = useState<Connection[] | null>(null);
  const hist = useRef({
    pid: -1,
    cpu: [] as number[],
    mem: [] as number[],
    seen: -1,
  });

  useEffect(() => {
    setCmd(null);
    api
      .processExtra(pid)
      .then((x) => setCmd(x.commandLine))
      .catch(() => setCmd(null));
  }, [pid, started]);

  // Its connections, refreshed every few seconds while the panel is open.
  useEffect(() => {
    let live = true;
    const load = () =>
      api
        .connections(pid)
        .then((c) => live && setConns(c))
        .catch(() => live && setConns([]));
    load();
    const timer = window.setInterval(load, 3000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [pid]);

  // A minute of this process's CPU and memory, from when the panel opened.
  const h = hist.current;
  if (h.pid !== pid) {
    h.pid = pid;
    h.cpu = [];
    h.mem = [];
    h.seen = -1;
  }
  if (p && store.lastTick !== h.seen) {
    h.seen = store.lastTick;
    h.cpu.push(p.d[D.cpu]);
    h.mem.push(p.d[D.mem]);
    if (h.cpu.length > POINTS) h.cpu.shift();
    if (h.mem.length > POINTS) h.mem.shift();
  }

  if (!shown) return null;
  const d = shown.d;
  const parent = store.procs.get(shown.ppid);
  const realParent =
    parent && parent.started <= shown.started ? parent : undefined;
  const children = [...store.procs.values()].filter(
    (c) => c.ppid === shown.pid && c.started >= shown.started,
  );
  const suspended = (d[D.flags] & FLAG_SUSPENDED) !== 0;
  const memMax = Math.max(...h.mem, 1) * 1.25;

  async function toggleSuspend() {
    try {
      await api.suspendProcess(shown!.pid, shown!.started, suspended);
    } catch (e) {
      toast({
        kind: "error",
        title: suspended
          ? t("Couldn't resume {0}", displayName(shown!))
          : t("Couldn't suspend {0}", displayName(shown!)),
        description: api.errorText(e),
      });
    }
  }

  const facts: [string, React.ReactNode][] = [
    [t("PID"), shown.pid],
    [
      t("Parent"),
      realParent ? (
        <button
          type="button"
          className="link-button"
          onClick={() => onSelectPid(realParent.pid)}
        >
          {displayName(realParent)} ({realParent.pid})
        </button>
      ) : (
        <span className="muted">{t("{0} (ended)", shown.ppid)}</span>
      ),
    ],
    [t("User name"), shown.user || "–"],
    [t("Session"), shown.session],
    [
      t("Started"),
      `${f.dateTime(shown.started)} · ${t("{0} ago", f.duration(Date.now() - shown.started))}`,
    ],
    [t("Status"), p ? statusText(shown) || t("Running") : t("Ended")],
    [t("Priority"), priorityName(d[D.priority])],
    [t("Architecture"), shown.arch || "–"],
    [t("Elevated"), shown.elevated ? t("Yes") : t("No")],
    [t("CPU time"), f.hms(d[D.cpuTime])],
    [t("Threads"), f.num(d[D.threads])],
    [t("Handles"), f.num(d[D.handles])],
    [t("Memory (private working set)"), f.memory(d[D.mem])],
    [t("Working set"), f.memory(d[D.ws])],
    [t("Commit size"), f.memory(d[D.commit])],
    [t("Read"), `${f.bytes(d[D.readTotal])} · ${f.rate(d[D.read])}`],
    [t("Written"), `${f.bytes(d[D.writeTotal])} · ${f.rate(d[D.write])}`],
  ];
  if (d[D.gpuMem] || d[D.gpu])
    facts.push([
      t("GPU"),
      `${f.cpu(d[D.gpu])} · ${shown.engine || "–"} · ${f.memory(d[D.gpuMem])}`,
    ]);
  if (shown.title) facts.splice(1, 0, [t("Window"), shown.title]);

  const tabs: [Tab, string][] = [
    ["overview", t("Overview")],
    ["threads", t("Threads")],
    ["modules", t("Modules")],
    ["handles", t("Handles")],
  ];

  return (
    <aside
      className={cx("panel props-panel", tab !== "overview" && "is-wide")}
      aria-label={t("Properties of {0}", displayName(shown))}
    >
      <div className="props-head">
        <div className="props-icon">
          <ProcIcon path={shown.path} />
        </div>
        <div className="props-title">
          <h2>{displayName(shown)}</h2>
          <span>{shown.company || shown.name}</span>
        </div>
        <IconButton
          icon={X}
          label={t("Close properties")}
          onClick={onClose}
          spacing="compact"
        />
      </div>
      <div className="props-tabs" role="tablist" aria-label={t("Properties")}>
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`props-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="props-tabpanel"
            className={cx("props-tab", tab === id && "is-selected")}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "threads" && (
        <div
          className="props-tabpanel"
          role="tabpanel"
          id="props-tabpanel"
          aria-labelledby="props-tab-threads"
        >
          <ThreadsTab pid={shown.pid} started={shown.started} />
        </div>
      )}
      {tab === "modules" && (
        <div
          className="props-tabpanel"
          role="tabpanel"
          id="props-tabpanel"
          aria-labelledby="props-tab-modules"
        >
          <ModulesTab pid={shown.pid} started={shown.started} />
        </div>
      )}
      {tab === "handles" && (
        <div
          className="props-tabpanel"
          role="tabpanel"
          id="props-tabpanel"
          aria-labelledby="props-tab-handles"
        >
          <HandlesTab
            pid={shown.pid}
            started={shown.started}
            onSelectPid={onSelectPid}
          />
        </div>
      )}
      {tab === "overview" && (
        <div
          className="props-body"
          role="tabpanel"
          id="props-tabpanel"
          aria-labelledby="props-tab-overview"
        >
          <div className="props-graphs">
            <div className="props-graph">
              <div className="props-graph-head">
                <span>{t("CPU")}</span>
                <b>{f.cpu(d[D.cpu])}</b>
              </div>
              <Graph
                lines={[{ values: h.cpu, color: "var(--accent)" }]}
                max={Math.max(10, ...h.cpu) * 1.1}
                points={POINTS}
                version={store.version}
                label={t("CPU over the last minute")}
              />
            </div>
            <div className="props-graph">
              <div className="props-graph-head">
                <span>{t("Memory")}</span>
                <b>{f.memory(d[D.mem])}</b>
              </div>
              <Graph
                lines={[
                  { values: h.mem, color: "var(--accent-blue, #5ba8ff)" },
                ]}
                max={memMax}
                points={POINTS}
                version={store.version}
                label={t("Memory over the last minute")}
              />
            </div>
          </div>
          <div className="props-actions">
            <Button
              spacing="compact"
              iconBefore={FolderOpen}
              disabled={!shown.path}
              onClick={() => void revealItemInDir(shown.path).catch(() => {})}
            >
              {t("Open file location")}
            </Button>
            <Button
              spacing="compact"
              iconBefore={suspended ? Play : Pause}
              disabled={!p}
              onClick={toggleSuspend}
            >
              {suspended ? t("Resume") : t("Suspend")}
            </Button>
            <Button
              spacing="compact"
              appearance="danger"
              iconBefore={CircleX}
              disabled={!p}
              onClick={() => onEnd(shown)}
            >
              {t("End task")}
            </Button>
          </div>
          <section className="props-section">
            <h3 className="eyebrow">{t("File")}</h3>
            <div className="props-path">
              <span>
                {shown.path || t("No file: part of the Windows kernel")}
              </span>
              {shown.path && (
                <IconButton
                  icon={Copy}
                  label={t("Copy path")}
                  spacing="compact"
                  onClick={() => copyText(shown.path, t("path"))}
                />
              )}
            </div>
            {shown.description && (
              <p className="props-note">{shown.description}</p>
            )}
          </section>
          <section className="props-section">
            <h3 className="eyebrow">{t("Command line")}</h3>
            <div className="props-path is-code">
              <span>
                {cmd ??
                  (shown.path
                    ? t(
                        "Windows doesn't show this process's command line without administrator rights.",
                      )
                    : "–")}
              </span>
              {cmd && (
                <IconButton
                  icon={Copy}
                  label={t("Copy command line")}
                  spacing="compact"
                  onClick={() => copyText(cmd, t("command line"))}
                />
              )}
            </div>
          </section>
          <section className="props-section">
            <h3 className="eyebrow">{t("Details")}</h3>
            <dl className="facts">
              {facts.map(([k, v]) => (
                <div key={k} className="fact">
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>
          {conns && conns.length > 0 && (
            <section className="props-section">
              <h3 className="eyebrow">
                {t("Network connections ({0})", conns.length)}
              </h3>
              <table className="conn-table">
                <thead>
                  <tr>
                    <th>{t("Protocol")}</th>
                    <th>{t("Local")}</th>
                    <th>{t("Remote")}</th>
                    <th>{t("State")}</th>
                  </tr>
                </thead>
                <tbody>
                  {conns.slice(0, 50).map((c, i) => (
                    <tr key={i}>
                      <td>{c.protocol}</td>
                      <td>{c.local}</td>
                      <td>{c.remote || "–"}</td>
                      <td>{c.state ? t(c.state) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {conns.length > 50 && (
                <p className="props-note">
                  {t("and {0} more", conns.length - 50)}
                </p>
              )}
            </section>
          )}
          {children.length > 0 && (
            <section className="props-section">
              <h3 className="eyebrow">
                {t("Started by it ({0})", children.length)}
              </h3>
              <ul className="props-children">
                {children.slice(0, 30).map((c) => (
                  <li key={c.pid}>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onSelectPid(c.pid)}
                    >
                      <ProcIcon path={c.path} />
                      {displayName(c)} <span className="muted">{c.pid}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </aside>
  );
}
