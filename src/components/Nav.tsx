import { Activity, History, ListTree, Rocket, Settings, Users, Puzzle, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { t } from "../lib/i18n";
import type { Page } from "../lib/settings";
import { cx } from "../lib/utils";
import { MOD } from "../lib/utils";

export const PAGE_INFO: Record<Page, { label: () => string; icon: typeof Activity }> = {
  processes: { label: () => t("Processes"), icon: ListTree },
  performance: { label: () => t("Performance"), icon: Activity },
  history: { label: () => t("App history"), icon: History },
  startup: { label: () => t("Startup apps"), icon: Rocket },
  users: { label: () => t("Users"), icon: Users },
  services: { label: () => t("Services"), icon: Puzzle },
};

const ORDER: Page[] = ["processes", "performance", "history", "startup", "users", "services"];

/** The left rail: one button per page (Ctrl+1…6), Settings at the bottom. */
export function Nav({
  page,
  onPage,
  onSettings,
  compact,
  onCompact,
}: {
  page: Page;
  onPage: (p: Page) => void;
  onSettings: () => void;
  compact: boolean;
  onCompact: (c: boolean) => void;
}) {
  return (
    <nav className={cx("nav", compact && "is-compact")} aria-label={t("Pages")}>
      <button
        type="button"
        className="nav-item nav-collapse"
        onClick={() => onCompact(!compact)}
        aria-label={compact ? t("Show page names") : t("Hide page names")}
        data-tooltip={compact ? t("Show page names") : t("Hide page names")}
      >
        {compact ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
      </button>
      {ORDER.map((p, i) => {
        const info = PAGE_INFO[p];
        const Icon = info.icon;
        return (
          <button
            key={p}
            type="button"
            className={cx("nav-item", page === p && "is-selected")}
            aria-current={page === p ? "page" : undefined}
            onClick={() => onPage(p)}
            data-tooltip={compact ? info.label() : undefined}
            data-tooltip-kbd={`${MOD}+${i + 1}`}
          >
            <Icon size={18} aria-hidden="true" />
            <span className="nav-label">{info.label()}</span>
          </button>
        );
      })}
      <div className="nav-spacer" />
      <button type="button" className="nav-item" onClick={onSettings} data-tooltip={compact ? t("Settings") : undefined} data-tooltip-kbd={`${MOD}+,`}>
        <Settings size={18} aria-hidden="true" />
        <span className="nav-label">{t("Settings")}</span>
      </button>
    </nav>
  );
}
