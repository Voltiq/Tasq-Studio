import { useRef, useState } from "react";
import { Play, ShieldCheck } from "lucide-react";
import * as api from "../lib/api";
import { t } from "../lib/i18n";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";

const RECENT = "tasq-studio.recentRuns";

function recent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

/** Run new task: like Windows' Run box, with "as administrator". */
export function RunDialog({ onClose, elevated }: { onClose: () => void; elevated: boolean }) {
  const [text, setText] = useState(() => recent()[0] ?? "");
  const [admin, setAdmin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      await api.runTask(text, admin);
      try {
        localStorage.setItem(RECENT, JSON.stringify([text, ...recent().filter((r) => r !== text)].slice(0, 8)));
      } catch {
        // Not remembered; not fatal.
      }
      onClose();
    } catch (e) {
      setError(api.errorText(e));
      setBusy(false);
      input.current?.focus();
    }
  }

  return (
    <Modal
      title={t("Run new task")}
      onClose={onClose}
      initialFocus={input}
      footer={
        <>
          <Button appearance="subtle" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" iconBefore={Play} loading={busy} disabled={!text.trim()} onClick={run}>
            {t("Run")}
          </Button>
        </>
      }
    >
      <p className="dialog-text">{t("Type the name of a program, folder, document or website, and Windows will open it.")}</p>
      <input
        ref={input}
        className="text-input"
        list="run-recent"
        value={text}
        aria-label={t("Open")}
        placeholder="notepad, cmd, C:\Users, https://…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && text.trim()) {
            e.preventDefault();
            void run();
          }
        }}
        onFocus={(e) => e.currentTarget.select()}
      />
      <datalist id="run-recent">
        {recent().map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      {!elevated && (
        <label className="check-row">
          <input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
          <ShieldCheck size={14} aria-hidden="true" />
          {t("Create this task with administrator rights")}
        </label>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
    </Modal>
  );
}
