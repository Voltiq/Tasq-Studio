import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { errorText } from "../lib/api";
import { t } from "../lib/i18n";
import type { Prefs } from "../lib/settings";
import { useStore } from "../lib/store";
import { findUpdate, installUpdate, type Update } from "../lib/updates";
import { Row, Section, Toggle } from "./SettingsDialog";
import { Button } from "./ui/Button";

const REPO = "https://github.com/Voltiq/Tasq-Studio";

/** Settings › Updates and About. */
export function UpdatesSection({ prefs, setPrefs }: { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void }) {
  const store = useStore();
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<"idle" | "checking" | "none" | "found" | "installing" | "failed">("idle");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => setVersion(""));
  }, []);

  async function check() {
    setState("checking");
    setNote(null);
    try {
      const found = await findUpdate();
      setUpdate(found);
      setState(found ? "found" : "none");
    } catch (e) {
      setState("failed");
      setNote(errorText(e));
    }
  }

  async function install() {
    if (!update) return;
    setState("installing");
    try {
      await installUpdate(update, (f) => setNote(f == null ? t("Downloading…") : t("Downloading… {0}%", Math.round(f * 100))));
    } catch (e) {
      setState("failed");
      setNote(errorText(e));
    }
  }

  return (
    <>
      <Section id="updates" title={t("Updates")}>
        <Row
          label={
            state === "found" && update
              ? t("Tasq Studio {0} is available", update.version)
              : state === "none"
                ? t("Tasq Studio is up to date")
                : state === "installing"
                  ? t("Installing the update…")
                  : state === "failed"
                    ? t("Couldn't check for updates")
                    : t("Check for a new version")
          }
          hint={
            state === "found"
              ? t("It installs on its own, then Tasq Studio starts again.")
              : (note ?? t("New versions come from the project's releases on GitHub, signed so only real ones install."))
          }
        >
          {state === "found" ? (
            <Button appearance="primary" iconBefore={Download} onClick={install}>
              {t("Install and restart")}
            </Button>
          ) : (
            <Button iconBefore={RefreshCw} loading={state === "checking" || state === "installing"} onClick={check}>
              {t("Check now")}
            </Button>
          )}
        </Row>
        {state === "installing" && note && <p className="settings-hint">{note}</p>}
        <Row label={t("Ask when a new version is out")} hint={t("Shows what's new and installs with one click. Off: a quiet notice instead.")}>
          <Toggle checked={prefs.updatePrompt} onChange={(v) => setPrefs({ updatePrompt: v })} label={t("Ask when a new version is out")} />
        </Row>
      </Section>
      <Section id="about" title={t("About")}>
        <Row label={t("Tasq Studio {0}", version)} hint={t("Open source under the MIT license. Nothing leaves your PC except the update check.")}>
          <Button iconBefore={ExternalLink} onClick={() => void openUrl(REPO).catch(() => {})}>
            {t("Project on GitHub")}
          </Button>
        </Row>
        <p className="settings-hint">
          {t("One sample of every process took {0} ms.", (store.costUs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }))}
        </p>
      </Section>
    </>
  );
}
