import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorText } from "../lib/api";
import { t } from "../lib/i18n";
import type { Prefs } from "../lib/settings";
import { toast } from "../lib/toast";
import { Row, Section, Toggle } from "./SettingsDialog";

/** Settings › Window: notification area, start with Windows, always on top. */
export function WindowSection({ prefs, setPrefs }: { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void }) {
  const [autostart, setAutostart] = useState<boolean | null>(null);

  useEffect(() => {
    invoke<boolean>("get_autostart")
      .then(setAutostart)
      .catch(() => setAutostart(false));
  }, []);

  return (
    <Section id="window" title={t("Window")}>
      <Row label={t("Close to the notification area")} hint={t("Closing the window keeps Tasq Studio running next to the clock, with alerts and app history.")}>
        <Toggle label={t("Close to the notification area")} checked={prefs.closeToTray} onChange={(closeToTray) => setPrefs({ closeToTray })} />
      </Row>
      <Row label={t("Start with Windows")} hint={t("Starts in the notification area when you sign in.")}>
        <Toggle
          label={t("Start with Windows")}
          checked={!!autostart}
          onChange={async (on) => {
            try {
              await invoke("set_autostart", { on });
              setAutostart(on);
              if (on && !prefs.closeToTray) setPrefs({ closeToTray: true });
            } catch (e) {
              toast({ kind: "error", title: t("Couldn't change this"), description: errorText(e) });
            }
          }}
        />
      </Row>
      <Row label={t("Always on top")} hint={t("Keeps the window above others. Mini mode (Ctrl+Shift+M) is always on top.")}>
        <Toggle label={t("Always on top")} checked={prefs.alwaysOnTop} onChange={(alwaysOnTop) => setPrefs({ alwaysOnTop })} />
      </Row>
    </Section>
  );
}
