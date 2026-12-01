import { useEffect, useMemo, useRef, useState } from "react";
import { CircleX, Copy, Search, ShieldCheck, SquareArrowOutUpRight, Unlink } from "lucide-react";
import * as api from "../lib/api";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { displayName } from "../lib/processes";
import { useStore } from "../lib/store";
import { toast } from "../lib/toast";
import type { FindHit } from "../lib/types";
import { CloseHandleDialog, type CloseHandleRequest } from "./CloseHandleDialog";
import { Modal } from "./Modal";
import { ProcIcon } from "./ProcIcon";
import { copyText } from "./PropertiesPanel";
import { Button, IconButton } from "./ui/Button";
import { ProgressBar } from "./ui/Feedback";

interface Summary {
  searched: number;
  skipped: number;
  truncated: boolean;
}

/** The last search, kept while the app runs, so closing the dialog to end a task loses nothing. */
let last: { query: string; hits: FindHit[]; summary: Summary | null } = { query: "", hits: [], summary: null };

/** `text` with each place `needle` occurs marked. */
function Marked({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>;
  const lower = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (let i = lower.indexOf(needle); i >= 0 && parts.length < 20; i = lower.indexOf(needle, at)) {
    if (i > at) parts.push(text.slice(at, i));
    parts.push(<mark key={i}>{text.slice(i, i + needle.length)}</mark>);
    at = i + needle.length;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

const needleOf = (q: string) => q.trim().replace(/^["']+|["']+$/g, "").trim().toLowerCase();

/**
 * Which app holds this file, folder, registry key or DLL? Searches every
 * process's open handles and loaded modules; results arrive as each process
 * is read.
 */
export function FindDialog({ onClose, onShow, onEnd }: { onClose: () => void; onShow: (pid: number) => void; onEnd: (pid: number) => void }) {
  const store = useStore();
  const elevated = !!store.machine?.elevated;
  const [query, setQuery] = useState(last.query);
  const [hits, setHits] = useState<FindHit[]>(last.hits);
  const [summary, setSummary] = useState<Summary | null>(last.summary);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [searched, setSearched] = useState(last.summary ? last.query : "");
  const [closing, setClosing] = useState<(CloseHandleRequest & { hit: FindHit }) | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const running = progress != null;
  const runningRef = useRef(false);
  runningRef.current = running;

  useEffect(() => {
    last = { query, hits, summary };
  }, [query, hits, summary]);

  // Closing the dialog stops a search that's still going.
  useEffect(
    () => () => {
      if (runningRef.current) void api.cancelFind().catch(() => {});
    },
    [],
  );

  async function search() {
    const q = query.trim();
    if (needleOf(q).length < 2) {
      toast({ kind: "info", title: t("Type at least two characters.") });
      return;
    }
    setHits([]);
    setSummary(null);
    setSearched(q);
    setProgress({ done: 0, total: 0 });
    const found: FindHit[] = [];
    let flush = 0;
    try {
      await api.findInProcesses(q, (e) => {
        if (e.event === "progress") setProgress({ done: e.done, total: e.total });
        else if (e.event === "hits") {
          found.push(...e.hits);
          // Draw at most a few times a second while results pour in.
          if (!flush) flush = window.setTimeout(() => ((flush = 0), setHits([...found])), 120);
        } else {
          window.clearTimeout(flush);
          setHits([...found]);
          if (!e.cancelled) setSummary({ searched: e.searched, skipped: e.skipped, truncated: e.truncated });
          setProgress(null);
        }
      });
    } catch (e) {
      setProgress(null);
      toast({ kind: "error", title: t("Couldn't search"), description: api.errorText(e) });
    }
  }

  function stop() {
    void api.cancelFind().catch(() => {});
  }

  const needle = needleOf(searched);
  const groups = useMemo(() => {
    const by = new Map<string, FindHit[]>();
    for (const h of hits) {
      const key = `${h.pid}:${h.started}`;
      const list = by.get(key);
      if (list) list.push(h);
      else by.set(key, [h]);
    }
    return [...by.values()].sort((a, b) => a[0].process.localeCompare(b[0].process) || a[0].pid - b[0].pid);
  }, [hits]);

  return (
    <Modal
      title={t("Find in processes")}
      size="large"
      onClose={onClose}
      initialFocus={inputRef}
      className="find-dialog"
      footer={<Button onClick={onClose}>{t("Close")}</Button>}
    >
      <p className="dialog-text">{t("Which app holds a file, folder, registry key or DLL? Handy when Windows says a file is open in another program.")}</p>
      <form
        className="find-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!running) void search();
        }}
      >
        <div className="search-input">
          <Search size={14} aria-hidden="true" />
          <input
            ref={inputRef}
            className="text-input"
            value={query}
            placeholder={t("Part of a path or name, like report.docx or nvldumdx.dll")}
            aria-label={t("Find in processes")}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
          />
        </div>
        {running ? (
          <Button onClick={stop}>{t("Stop")}</Button>
        ) : (
          <Button type="submit" appearance="primary" iconBefore={Search}>
            {t("Find")}
          </Button>
        )}
      </form>
      {progress && (
        <div className="find-progress" aria-live="polite">
          <ProgressBar value={progress.total ? progress.done / progress.total : 0} indeterminate={!progress.total} label={t("Searching")} />
          <span>{progress.total ? t("Searched {0} of {1} processes", f.num(progress.done), f.num(progress.total)) : t("Searching…")}</span>
        </div>
      )}
      {summary && (
        <p className="find-summary" aria-live="polite">
          {hits.length
            ? t("Found {0} in {1} of {2} processes.", f.num(hits.length), f.num(groups.length), f.num(summary.searched))
            : t("Nothing in the {0} processes searched holds “{1}”.", f.num(summary.searched), searched)}
          {summary.truncated && ` ${t("That's the first {0}; type more to narrow it down.", f.num(hits.length))}`}
        </p>
      )}
      {summary && summary.skipped > 0 && !elevated && (
        <div className="inside-notice">
          <span>{t("Without administrator rights, Windows kept {0} processes closed to the search.", f.num(summary.skipped))}</span>
          <Button
            spacing="compact"
            iconBefore={ShieldCheck}
            onClick={() =>
              void api.relaunchAsAdmin().catch((e) => toast({ kind: "error", title: t("Still running without administrator rights"), description: api.errorText(e) }))
            }
          >
            {t("Restart as administrator")}
          </Button>
        </div>
      )}
      {groups.length > 0 && (
        <div className="find-results">
          {groups.map((list) => {
            const h = list[0];
            const live = store.procs.get(h.pid);
            const p = live && live.started === h.started ? live : undefined;
            return (
              <section key={`${h.pid}:${h.started}`} className="find-group" aria-label={`${p ? displayName(p) : h.process} (${h.pid})`}>
                <div className="find-group-head">
                  <ProcIcon path={p?.path ?? ""} />
                  <b>{p ? displayName(p) : h.process}</b>
                  <span className="muted">
                    {t("PID {0}", h.pid)} · {p ? t("{0} found", f.num(list.length)) : t("Ended")}
                  </span>
                  {p && (
                    <span className="find-group-actions">
                      <Button spacing="compact" appearance="subtle" iconBefore={SquareArrowOutUpRight} onClick={() => onShow(h.pid)}>
                        {t("Show")}
                      </Button>
                      <Button spacing="compact" appearance="danger" iconBefore={CircleX} onClick={() => onEnd(h.pid)}>
                        {t("End task")}
                      </Button>
                    </span>
                  )}
                </div>
                <ul className="find-items">
                  {list.map((x, i) => (
                    <li key={i} className="inside-row is-handle">
                      <span className="kind-tag">{x.kind === "DLL" ? t("Module") : x.kind}</span>
                      <div className="inside-row-text is-name">
                        <span>
                          <Marked text={x.name} needle={needle} />
                        </span>
                      </div>
                      <span className="inside-row-actions">
                        <IconButton icon={Copy} label={x.kind === "Key" ? t("Copy name") : t("Copy path")} spacing="compact" onClick={() => copyText(x.name, x.kind === "Key" ? t("name") : t("path"))} />
                        {p && !p.critical && x.handle != null && (
                          <IconButton
                            icon={Unlink}
                            label={t("Close handle…")}
                            spacing="compact"
                            onClick={() => setClosing({ hit: x, pid: x.pid, started: x.started, app: displayName(p), value: x.handle!, kind: x.kind, name: x.name })}
                          />
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {closing && (
        <CloseHandleDialog
          request={closing}
          onClose={() => setClosing(null)}
          onDone={(closed) => {
            if (closed) setHits((all) => all.filter((x) => x !== closing.hit));
            setClosing(null);
          }}
        />
      )}
    </Modal>
  );
}
