import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Copy, RefreshCw, ShieldCheck } from "lucide-react";
import * as api from "../lib/api";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import type { StackFrame, ThreadInfo, ThreadList } from "../lib/types";
import { cx } from "../lib/utils";
import { More, NEED_ADMIN, restartAsAdmin, SHOWN, Status, type Load } from "./InsideProcess";
import { copyText } from "./PropertiesPanel";
import { SearchBox } from "./SearchBox";
import { Button } from "./ui/Button";

/** How often the list is read again while the tab is open. */
const EVERY_MS = 2000;

/**
 * The threads of a process, read every two seconds; each one's CPU is the
 * time it used since the last read.
 */
function useThreads(pid: number, started: number): [Load<ThreadList>, Map<number, number> | null] {
  const logical = useStore().machine?.logical ?? 1;
  const [load, setLoad] = useState<Load<ThreadList>>({ state: "loading" });
  const [cpu, setCpu] = useState<Map<number, number> | null>(null);
  const prev = useRef<{ at: number; times: Map<number, number> } | null>(null);
  useEffect(() => {
    let live = true;
    let timer = 0;
    prev.current = null;
    setLoad({ state: "loading" });
    setCpu(null);
    const read = async () => {
      try {
        const data = await api.processThreads(pid);
        if (!live) return;
        const at = performance.now();
        const before = prev.current;
        if (before) {
          const ms = at - before.at;
          const shares = new Map<number, number>();
          for (const th of data.list) {
            const was = before.times.get(th.tid);
            // 100 ns units over the time between reads, shared by every logical processor.
            if (was != null) shares.set(th.tid, Math.max(0, (th.cpuTime - was) / (ms * 1e4) / logical) * 100);
          }
          setCpu(shares);
        }
        prev.current = { at, times: new Map(data.list.map((th) => [th.tid, th.cpuTime])) };
        setLoad({ state: "done", data });
      } catch (e) {
        if (live) setLoad({ state: "error", message: api.errorText(e), needsAdmin: e === NEED_ADMIN });
        return;
      }
      if (live) timer = window.setTimeout(read, EVERY_MS);
    };
    void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [pid, started, logical]);
  return [load, cpu];
}

/** Where one thread is right now: the functions it is in, innermost first. */
function Stack({ pid, tid }: { pid: number; tid: number }) {
  const [round, setRound] = useState(0);
  const [load, setLoad] = useState<Load<StackFrame[]>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    api
      .threadStack(pid, tid)
      .then((data) => live && setLoad({ state: "done", data }))
      .catch((e) => live && setLoad({ state: "error", message: api.errorText(e), needsAdmin: e === NEED_ADMIN }));
    return () => {
      live = false;
    };
  }, [pid, tid, round]);

  return (
    <div className="thread-stack">
      {load.state === "done" ? (
        <>
          {load.data.length ? (
            <ol className="thread-frames" aria-label={t("Call stack, innermost first")}>
              {load.data.map((fr, i) => (
                <li key={i} title={`0x${fr.address.toString(16).toUpperCase()}`}>
                  {fr.text}
                </li>
              ))}
            </ol>
          ) : (
            <p className="inside-more">{t("Windows returned no frames for this thread.")}</p>
          )}
          <div className="thread-stack-actions">
            <Button spacing="compact" appearance="subtle" iconBefore={RefreshCw} onClick={() => setRound((r) => r + 1)}>
              {t("Read again")}
            </Button>
            {load.data.length > 0 && (
              <Button
                spacing="compact"
                appearance="subtle"
                iconBefore={Copy}
                onClick={() => copyText(load.data.map((fr) => fr.text).join("\n"), t("stack"))}
              >
                {t("Copy stack")}
              </Button>
            )}
          </div>
        </>
      ) : (
        <Status load={load} />
      )}
    </div>
  );
}

/** What it is doing, in words, with Windows' own wait reason when there is one. */
function stateOf(th: ThreadInfo) {
  return t(th.state);
}

/** Every thread of a process: what it is doing, its CPU, and its stack on request. */
export function ThreadsTab({ pid, started }: { pid: number; started: number }) {
  const [load, cpu] = useThreads(pid, started);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const elevated = !!useStore().machine?.elevated;

  // While a stack is open the order stays as it was, so the stack doesn't move while it is read.
  const frozen = useRef<Map<number, number> | null>(null);

  const data = load.state === "done" ? load.data : { list: [], named: true };
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const order = open != null ? frozen.current : null;
    const place = (tid: number) => order?.get(tid) ?? Number.MAX_SAFE_INTEGER;
    return data.list
      .filter(
        (th) =>
          !q ||
          th.name.toLowerCase().includes(q) ||
          th.start.toLowerCase().includes(q) ||
          stateOf(th).toLowerCase().includes(q) ||
          String(th.tid) === q,
      )
      .sort(
        (a, b) =>
          place(a.tid) - place(b.tid) ||
          (cpu?.get(b.tid) ?? 0) - (cpu?.get(a.tid) ?? 0) ||
          b.cpuTime - a.cpuTime ||
          a.tid - b.tid,
      );
  }, [data, query, cpu, open]);

  function toggle(tid: number) {
    frozen.current = open === tid ? null : new Map(rows.map((r, i) => [r.tid, i]));
    setOpen(open === tid ? null : tid);
  }

  return (
    <div className="inside">
      <div className="inside-tools">
        <SearchBox value={query} onChange={setQuery} placeholder={t("Search threads")} />
      </div>
      {load.state === "done" ? (
        <>
          {!data.named && pid > 4 && (
            <div className="inside-notice">
              <span>{t("Windows shows where these threads start only to administrators.")}</span>
              {!elevated && (
                <Button spacing="compact" iconBefore={ShieldCheck} onClick={restartAsAdmin}>
                  {t("Restart as administrator")}
                </Button>
              )}
            </div>
          )}
          <p className="inside-more thread-count">{t("{0} threads", f.num(data.list.length))}</p>
          <ul className="inside-list" aria-label={t("Threads")}>
            {rows.slice(0, SHOWN).map((th) => {
              const isOpen = open === th.tid;
              const title = th.start || th.name || t("Thread {0}", th.tid);
              return (
                <li key={th.tid} className={cx("thread", isOpen && "is-open")}>
                  <button
                    type="button"
                    className="inside-row thread-row"
                    aria-expanded={isOpen}
                    title={[
                      th.waitReason ? `${stateOf(th)} (${th.waitReason})` : stateOf(th),
                      t("Priority {0}", th.priority),
                      t("Running since {0}", new Date(th.started).toLocaleString()),
                    ].join("\n")}
                    onClick={() => toggle(th.tid)}
                  >
                    <ChevronRight className="thread-chevron" size={14} aria-hidden="true" />
                    <div className="inside-row-text">
                      <b>{th.name || title}</b>
                      <span>{[th.name && th.start, stateOf(th), t("TID {0}", th.tid)].filter(Boolean).join(" · ")}</span>
                    </div>
                    <span className="inside-row-meta thread-cpu">{cpu ? f.cpu(cpu.get(th.tid) ?? 0) : "–"}</span>
                  </button>
                  {isOpen && <Stack pid={pid} tid={th.tid} />}
                </li>
              );
            })}
          </ul>
          {rows.length === 0 && query && <p className="inside-more">{t("No thread matches “{0}”", query)}</p>}
          <More shown={SHOWN} total={rows.length} />
        </>
      ) : (
        <Status load={load} />
      )}
    </div>
  );
}

