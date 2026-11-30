import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ShieldCheck } from "lucide-react";
import { t } from "../lib/i18n";

/*
 * The window's own title bar, as in Inq and Uplinq and Disq Studio: icon and name on
 * the left, the location in view in the middle, and the three window buttons
 * on the right. The whole bar drags the window; a double click maximises it.
 * Tauri only starts a drag when the element pressed carries
 * `data-tauri-drag-region` itself, so every part of the bar except the
 * buttons has it.
 */
export function TitleBar({ location, elevated, extra }: { location: string | null; elevated: boolean; extra?: React.ReactNode }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let live = true;
    const read = () =>
      win
        .isMaximized()
        .then((m) => live && setMaximized(!!m))
        .catch(() => {});
    read();
    const un = win.onResized(read);
    return () => {
      live = false;
      un.then((f) => f()).catch(() => {});
    };
  }, []);

  const win = () => getCurrentWindow();
  return (
    <div className={maximized ? "titlebar is-maximized" : "titlebar"} data-tauri-drag-region>
      <div className="titlebar-brand" data-tauri-drag-region>
        <img className="titlebar-icon" src="/app-icon.svg" alt="" data-tauri-drag-region />
        <span className="titlebar-name" data-tauri-drag-region>
          {t("Tasq")}{" "}<span className="titlebar-studio" data-tauri-drag-region>{t("Studio")}</span>
        </span>
        {elevated && (
          <span
            className="lozenge lozenge-information titlebar-badge"
            data-tooltip={t("Running as administrator: every process can be read and managed")}
            data-tauri-drag-region
          >
            <ShieldCheck size={11} aria-hidden="true" />
            {t("Admin")}
          </span>
        )}
      </div>
      <div className="titlebar-location" data-tauri-drag-region>
        {location}
      </div>
      {/* The free space left of the buttons drags the window too; the buttons themselves do not. */}
      <div className="titlebar-buttons" data-tauri-drag-region>
        {extra}
        <button
          type="button"
          className="titlebar-button"
          aria-label={t("Minimise")}
          data-tooltip={t("Minimise")}
          tabIndex={-1}
          onClick={() => win().minimize().catch(() => {})}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 5h10" fill="none" stroke="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          className="titlebar-button"
          aria-label={maximized ? t("Restore") : t("Maximise")}
          data-tooltip={maximized ? t("Restore") : t("Maximise")}
          tabIndex={-1}
          onClick={() => win().toggleMaximize().catch(() => {})}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            {maximized ? (
              <path d="M2.5 2.5v-2h7v7h-2M0.5 2.5h7v7h-7z" fill="none" stroke="currentColor" />
            ) : (
              <path d="M0.5 0.5h9v9h-9z" fill="none" stroke="currentColor" />
            )}
          </svg>
        </button>
        <button
          type="button"
          className="titlebar-button is-close"
          aria-label={t("Close window")}
          data-tooltip={t("Close window")}
          tabIndex={-1}
          onClick={() => win().close().catch(() => {})}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 0l10 10M10 0L0 10" fill="none" stroke="currentColor" />
          </svg>
        </button>
      </div>
    </div>
  );
}
