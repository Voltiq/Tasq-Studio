import { useEffect, useState } from "react";
import * as api from "../lib/api";
import { t } from "../lib/i18n";
import { displayName } from "../lib/processes";
import { toast } from "../lib/toast";
import type { Proc } from "../lib/types";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { Spinner } from "./ui/Feedback";

/** Which logical processors a process may run on (the first 64). */
export function AffinityDialog({ proc, onClose }: { proc: Proc; onClose: () => void }) {
  const [mask, setMask] = useState<bigint | null>(null);
  const [system, setSystem] = useState<bigint>(0n);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .getAffinity(proc.pid, proc.started)
      .then(([p, s]) => {
        setMask(BigInt(p));
        setSystem(BigInt(s));
      })
      .catch((e) => setError(api.errorText(e)));
  }, [proc.pid, proc.started]);

  const cpus: number[] = [];
  for (let i = 0; i < 64; i++) if ((system >> BigInt(i)) & 1n) cpus.push(i);
  const all = mask !== null && cpus.every((i) => (mask >> BigInt(i)) & 1n);

  async function save() {
    if (mask === null) return;
    setBusy(true);
    try {
      await api.setAffinity(proc.pid, proc.started, Number(mask));
      toast({ kind: "success", title: t("Processor affinity of {0} changed", displayName(proc)) });
      onClose();
    } catch (e) {
      setError(api.errorText(e));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t("Processor affinity")}
      onClose={onClose}
      footer={
        <>
          <Button appearance="subtle" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" loading={busy} disabled={mask === null || mask === 0n} onClick={save}>
            {t("Save")}
          </Button>
        </>
      }
    >
      <p className="dialog-text">{t("Which processors may {0} run on? Windows resets this when the process restarts.", displayName(proc))}</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      {mask === null && !error ? (
        <Spinner label={t("Loading")} />
      ) : (
        mask !== null && (
          <>
            <label className="check-row">
              <input type="checkbox" checked={all} onChange={(e) => setMask(e.target.checked ? system : 0n)} />
              {t("All processors")}
            </label>
            <div className="affinity-grid">
              {cpus.map((i) => (
                <label key={i} className="check-row">
                  <input
                    type="checkbox"
                    checked={((mask >> BigInt(i)) & 1n) === 1n}
                    onChange={(e) => setMask(e.target.checked ? mask | (1n << BigInt(i)) : mask & ~(1n << BigInt(i)))}
                  />
                  {t("CPU {0}", i)}
                </label>
              ))}
            </div>
          </>
        )
      )}
    </Modal>
  );
}
