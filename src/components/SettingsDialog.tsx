import type { ReactNode } from "react";
import { useState } from "react";
import { Check, RotateCw } from "lucide-react";
import { relaunch } from "@tauri-apps/plugin-process";
import { languageChoice, saveLanguageChoice, type LanguageChoice } from "../lib/i18n";
import { Button } from "./ui/Button";
import { t } from "../lib/i18n";
import { ACCENTS, INTERVALS, intervalLabel, PAGES, type Prefs } from "../lib/settings";
import type { ThemePreference } from "../lib/types";
import { cx } from "../lib/utils";
import { PAGE_INFO } from "./Nav";
import { Modal } from "./Modal";
import { Select } from "./ui/Select";

export interface SettingsProps {
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
  theme: ThemePreference;
  setTheme: (t: ThemePreference) => void;
  onClose: () => void;
  /** Sections added by later milestones (tray, alerts, language, updates). */
  extra?: ReactNode;
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={cx("segment", value === o.value && "is-selected")}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={cx("toggle", checked && "is-on")} onClick={() => onChange(!checked)}>
      <span className="toggle-knob" />
    </button>
  );
}

export function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-label">
        {label}
        {hint && <span className="settings-hint">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="settings-section" aria-labelledby={`set-${id}`}>
      <h3 className="eyebrow" id={`set-${id}`}>
        {title}
      </h3>
      {children}
    </section>
  );
}

function LanguageRow() {
  const [start] = useState(languageChoice);
  const [choice, setChoice] = useState<LanguageChoice>(start);
  return (
    <Row label={t("Language")} hint={choice !== start ? t("Applies the next time Tasq Studio starts.") : undefined}>
      <div className="settings-inline">
        {choice !== start && (
          <Button spacing="compact" iconBefore={RotateCw} onClick={() => void relaunch().catch(() => {})}>
            {t("Restart now")}
          </Button>
        )}
        <Select
          label={t("Language")}
          value={choice}
          options={[
            { value: "system", label: t("Same as Windows") },
            { value: "en", label: "English" },
            { value: "de", label: "Deutsch" },
            { value: "es", label: "Español" },
            { value: "fr", label: "Français" },
          ]}
          onChange={(c) => {
            setChoice(c);
            saveLanguageChoice(c);
          }}
        />
      </div>
    </Row>
  );
}

export function SettingsDialog({ prefs, setPrefs, theme, setTheme, onClose, extra }: SettingsProps) {
  return (
    <Modal title={t("Settings")} size="medium" className="settings" onClose={onClose}>
      <Section id="appearance" title={t("Appearance")}>
        <Row label={t("Theme")}>
          <Segmented
            label={t("Theme")}
            value={theme}
            options={[
              { value: "dark", label: t("Dark") },
              { value: "light", label: t("Light") },
              { value: "system", label: t("Windows") },
            ]}
            onChange={setTheme}
          />
        </Row>
        <LanguageRow />
        <Row label={t("Accent colour")}>
          <div className="accent-swatches" role="radiogroup" aria-label={t("Accent colour")}>
            {ACCENTS.map((a) => (
              <button
                key={a.value}
                type="button"
                role="radio"
                aria-checked={prefs.accent === a.value}
                aria-label={t(a.name)}
                data-tooltip={t(a.name)}
                className={cx("accent-swatch", prefs.accent === a.value && "is-selected")}
                style={{ ["--swatch" as string]: a.value }}
                onClick={() => setPrefs({ accent: a.value })}
              >
                {prefs.accent === a.value && <Check size={14} aria-hidden="true" />}
              </button>
            ))}
          </div>
        </Row>
        <Row label={t("Shade busy cells")} hint={t("Colours CPU, memory, disk, network and GPU cells by how busy they are.")}>
          <Toggle label={t("Shade busy cells")} checked={prefs.heat} onChange={(heat) => setPrefs({ heat })} />
        </Row>
      </Section>
      <Section id="sampling" title={t("Sampling")}>
        <Row label={t("Refresh speed")} hint={t("How often the numbers update. Slower uses less power.")}>
          <Select
            label={t("Refresh speed")}
            value={prefs.interval}
            options={INTERVALS.map((ms) => ({ value: ms, label: intervalLabel(ms) }))}
            onChange={(interval) => setPrefs({ interval })}
          />
        </Row>
        <Row label={t("Units")} hint={t("Binary: 1 KB = 1,024 bytes, as Windows shows. Decimal: 1 kB = 1,000 bytes.")}>
          <Segmented
            label={t("Units")}
            value={prefs.units}
            options={[
              { value: "binary", label: t("Binary") },
              { value: "decimal", label: t("Decimal") },
            ]}
            onChange={(units) => setPrefs({ units })}
          />
        </Row>
      </Section>
      <Section id="behaviour" title={t("Behaviour")}>
        <Row label={t("Start on")}>
          <Select
            label={t("Start on")}
            value={prefs.startPage}
            options={PAGES.map((p) => ({ value: p, label: PAGE_INFO[p].label() }))}
            onChange={(startPage) => setPrefs({ startPage })}
          />
        </Row>
        <Row label={t("Ask before ending a process")} hint={t("Windows' own processes always ask.")}>
          <Toggle label={t("Ask before ending a process")} checked={prefs.confirmEnd} onChange={(confirmEnd) => setPrefs({ confirmEnd })} />
        </Row>
      </Section>
      {extra}
    </Modal>
  );
}
