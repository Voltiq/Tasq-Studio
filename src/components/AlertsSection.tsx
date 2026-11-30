import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import type { AlertEvent, AlertRule } from "../lib/types";
import { Row, Section, Toggle } from "./SettingsDialog";

export function alertTitle(e: AlertEvent): string {
  switch (e.kind) {
    case "processCpu":
      return t("{0} is using a lot of CPU", e.name);
    case "processMemory":
      return t("{0} is using a lot of memory", e.name);
    case "systemCpu":
      return t("The processor is very busy");
    default:
      return t("Memory is running low");
  }
}

export function alertDetail(e: AlertEvent): string {
  switch (e.kind) {
    case "processCpu":
      return t("{0} of all processors (PID {1})", f.percent(e.value), e.pid);
    case "processMemory":
      return t("{0} (PID {1})", f.bytes(e.value * 2 ** 30), e.pid);
    default:
      return t("{0} in use", f.percent(e.value));
  }
}

const LABELS: Record<AlertRule["kind"], { label: () => string; unit: string; max: number; step: number }> = {
  processCpu: { label: () => t("A process uses more CPU than"), unit: "%", max: 100, step: 5 },
  processMemory: { label: () => t("A process uses more memory than"), unit: "GB", max: 1024, step: 0.5 },
  systemCpu: { label: () => t("The whole processor is busier than"), unit: "%", max: 100, step: 5 },
  systemMemory: { label: () => t("Memory in use is more than"), unit: "%", max: 100, step: 5 },
};

/** Settings › Alerts: the four rules, and what fired lately. */
export function AlertsSection() {
  const [rules, setRules] = useState<AlertRule[] | null>(null);
  const [log, setLog] = useState<AlertEvent[]>([]);

  useEffect(() => {
    invoke<AlertRule[]>("alert_rules").then(setRules).catch(() => setRules([]));
    invoke<AlertEvent[]>("alert_log").then(setLog).catch(() => setLog([]));
  }, []);

  const update = (id: string, change: Partial<AlertRule>) => {
    if (!rules) return;
    const next = rules.map((r) => (r.id === id ? { ...r, ...change } : r));
    setRules(next);
    void invoke("set_alert_rules", { rules: next }).catch(() => {});
  };

  return (
    <Section id="alerts" title={t("Alerts")}>
      <p className="settings-hint">
        {t("Tasq Studio tells you when something hogs your PC: in the window, or as a Windows notification while it runs in the background.")}
      </p>
      {rules?.map((r) => {
        const info = LABELS[r.kind];
        if (!info) return null;
        return (
          <Row key={r.id} label={info.label()}>
            <div className="alert-rule">
              <input
                type="number"
                className="text-input number-input"
                aria-label={t("Threshold")}
                min={info.step}
                max={info.max}
                step={info.step}
                value={r.threshold}
                disabled={!r.enabled}
                onChange={(e) => update(r.id, { threshold: Math.max(info.step, Math.min(info.max, Number(e.target.value) || info.step)) })}
              />
              <span>{info.unit}</span>
              <span className="settings-hint">{t("for")}</span>
              <input
                type="number"
                className="text-input number-input"
                aria-label={t("Seconds")}
                min={1}
                max={3600}
                value={r.seconds}
                disabled={!r.enabled}
                onChange={(e) => update(r.id, { seconds: Math.max(1, Math.min(3600, Number(e.target.value) || 1)) })}
              />
              <span>{t("s")}</span>
              <Toggle label={info.label()} checked={r.enabled} onChange={(enabled) => update(r.id, { enabled })} />
            </div>
          </Row>
        );
      })}
      {log.length > 0 && (
        <details className="alert-log">
          <summary>{t("Recent alerts ({0})", log.length)}</summary>
          <ul>
            {[...log].reverse().slice(0, 30).map((e) => (
              <li key={e.id}>
                <span className="muted">{f.dateTime(e.time)}</span> {alertTitle(e)} · {alertDetail(e)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}
