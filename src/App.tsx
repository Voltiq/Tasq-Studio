import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Minimize2, Moon, Pause, Play, RefreshCw, ShieldCheck, Sun, SunMoon } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as api from "./lib/api";
import * as f from "./lib/format";
import { t } from "./lib/i18n";
import { applyAccent, INTERVALS, intervalLabel, loadPrefs, savePrefs, type Page, type Prefs } from "./lib/settings";
import { useStore } from "./lib/store";
import { applyTheme, loadThemePreference, saveThemePreference, watchSystemTheme } from "./lib/theme";
import { toast } from "./lib/toast";
import type { ThemePreference } from "./lib/types";
import { isEditableTarget } from "./lib/utils";
import { Nav, PAGE_INFO } from "./components/Nav";
import { TitleBar } from "./components/TitleBar";
import { Toasts } from "./components/Toasts";
import { Menu, type MenuRequest } from "./components/ui/Menu";
import { TooltipLayer } from "./components/ui/Tooltip";
import { IconButton } from "./components/ui/Button";
import { Select } from "./components/ui/Select";
import { SettingsDialog } from "./components/SettingsDialog";
import { ProcessesPage } from "./pages/ProcessesPage";
import { PerformancePage } from "./pages/PerformancePage";
import { StartupPage } from "./pages/StartupPage";
import { ServicesPage } from "./pages/ServicesPage";
import { UsersPage } from "./pages/UsersPage";
import { HistoryPage } from "./pages/HistoryPage";
import { AlertsSection, alertDetail, alertTitle } from "./components/AlertsSection";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { AlertEvent } from "./lib/types";
import { enterMini, leaveMini, MiniView } from "./components/MiniView";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { WindowSection } from "./components/WindowSection";
import { UpdatesSection } from "./components/UpdatesSection";
import { findUpdateQuietly, installUpdate, type Update } from "./lib/updates";
import { UpdateDialog } from "./components/UpdateDialog";

const PAGE_KEYS: Page[] = ["processes", "performance", "history", "startup", "users", "services"];
const COMPACT = "tasq-studio.navCompact";

export default function App() {
  const store = useStore();
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [page, setPage] = useState<Page>(prefs.startPage);
  const [themePref, setThemePref] = useState<ThemePreference>(loadThemePreference);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [settings, setSettings] = useState(false);
  const [focusSearch, setFocusSearch] = useState(0);
  const [runRequest, setRunRequest] = useState(0);
  const [findRequest, setFindRequest] = useState(0);
  const [exportRequest, setExportRequest] = useState(0);
  const [mini, setMini] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [revealRequest, setRevealRequest] = useState<{ pid: number; n: number } | null>(null);
  const goToProcess = useCallback((pid: number) => {
    setPage("processes");
    setRevealRequest((r) => ({ pid, n: (r?.n ?? 0) + 1 }));
  }, []);
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem(COMPACT) === "1";
    } catch {
      return false;
    }
  });
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");

  const setPrefs = useCallback((p: Partial<Prefs>) => {
    setPrefsState((old) => {
      const next = { ...old, ...p };
      savePrefs(next);
      return next;
    });
  }, []);

  // ----- Start: connect to the sampler -----
  useEffect(() => {
    api.connect().catch((e) => toast({ kind: "error", title: t("Couldn't start sampling"), description: api.errorText(e) }));
  }, []);

  useEffect(() => {
    applyAccent(prefs.accent);
  }, [prefs.accent]);

  // Updates: checked a few seconds after start and every 6 hours while running
  // (Tasq Studio often stays open in the notification area for days). A new
  // version is offered in a dialog, or in a quiet notice if the user chose that.
  const [offered, setOffered] = useState<Update | null>(null);
  const promptRef = useRef(prefs.updatePrompt);
  promptRef.current = prefs.updatePrompt;
  useEffect(() => {
    const preview = import.meta.env.DEV && new URLSearchParams(location.search).has("update");
    if (preview) {
      void import("./lib/mock").then((m) => setOffered(m.mockUpdate()));
      return;
    }
    if (!("__TAURI_INTERNALS__" in window) || import.meta.env.DEV) return;
    const asked = new Set<string>();
    const look = () =>
      findUpdateQuietly().then((u) => {
        if (!u || asked.has(u.version)) return;
        asked.add(u.version);
        if (promptRef.current) {
          setOffered(u);
          return;
        }
        toast({
          kind: "info",
          title: t("Tasq Studio {0} is available", u.version),
          description: t("It installs on its own, then Tasq Studio starts again."),
          action: {
            label: t("Install and restart"),
            run: () => void installUpdate(u).catch((e) => toast({ kind: "error", title: t("Couldn't install the update"), description: api.errorText(e) })),
          },
        });
      });
    const first = window.setTimeout(look, 5000);
    const every = window.setInterval(look, 6 * 3600_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);

  useEffect(() => {
    f.setUnits(prefs.units);
  }, [prefs.units]);

  useEffect(() => {
    void api.setIntervalMs(prefs.interval).catch(() => {});
  }, [prefs.interval]);

  useEffect(() => {
    void invoke("set_close_to_tray", { on: prefs.closeToTray }).catch(() => {});
  }, [prefs.closeToTray]);

  useEffect(() => {
    if (!mini) void getCurrentWindow().setAlwaysOnTop(prefs.alwaysOnTop).catch(() => {});
  }, [prefs.alwaysOnTop, mini]);

  const toggleMini = useCallback(
    (on: boolean) => {
      setMini(on);
      void (on ? enterMini() : leaveMini(prefs.alwaysOnTop));
    },
    [prefs.alwaysOnTop],
  );

  // The tray menu's "Mini mode", and the window hiding to (or coming back from) the tray.
  useEffect(() => {
    const a = listen<boolean>("mini-mode", () => toggleMini(true));
    const b = listen<boolean>("window-visible", ({ payload }) => setVisible(payload));
    return () => {
      void a.then((f) => f());
      void b.then((f) => f());
    };
  }, [toggleMini]);

  // ----- Theme -----
  useEffect(() => {
    void applyTheme(themePref);
    saveThemePreference(themePref);
    if (themePref !== "system") return;
    return watchSystemTheme(() => void applyTheme("system"));
  }, [themePref]);

  // ----- Only ask for processes when they're on screen -----
  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  useEffect(() => {
    const needs = visible && (page === "processes" || page === "users");
    void api.setView(needs).catch(() => {});
    void invoke("set_window_visible", { visible }).catch(() => {});
  }, [visible, page]);

  // Alerts from the sampler, while the window is on screen (otherwise Windows shows them).
  useEffect(() => {
    const un = listen<AlertEvent>("alert", ({ payload: e }) => {
      toast({
        kind: "warning",
        title: alertTitle(e),
        description: alertDetail(e),
        action: e.pid ? { label: t("Show"), run: () => goToProcess(e.pid) } : undefined,
      });
    });
    return () => {
      void un.then((f) => f());
    };
  }, [goToProcess]);

  // ----- Keyboard shortcuts -----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".blanket")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleMini(!mini);
        return;
      }
      if (mini) return;
      if (e.key === "F1" || (e.key === "?" && !isEditableTarget(e.target))) {
        e.preventDefault();
        setShortcuts(true);
      } else if (mod && e.key.toLowerCase() === "e") {
        e.preventDefault();
        setPage("processes");
        setExportRequest((n) => n + 1);
      } else if (mod && e.key >= "1" && e.key <= "6") {
        e.preventDefault();
        setPage(PAGE_KEYS[Number(e.key) - 1]);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setPage("processes");
        setFindRequest((n) => n + 1);
      } else if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setPage("processes");
        setFocusSearch((n) => n + 1);
      } else if (mod && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setPage("processes");
        setRunRequest((n) => n + 1);
      } else if (mod && e.key === ",") {
        e.preventDefault();
        setSettings(true);
      } else if (e.key === "F5") {
        e.preventDefault();
        void api.sampleNow();
      } else if (mod && e.key.toLowerCase() === "p" && !isEditableTarget(e.target)) {
        e.preventDefault();
        setPrefs({ interval: prefs.interval === 0 ? 1000 : 0 });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefs.interval, setPrefs, mini, toggleMini]);

  useEffect(() => {
    try {
      localStorage.setItem(COMPACT, compact ? "1" : "0");
    } catch {
      // Not remembered.
    }
  }, [compact]);

  const nextTheme: Record<ThemePreference, ThemePreference> = { dark: "light", light: "system", system: "dark" };
  const ThemeIcon = themePref === "dark" ? Moon : themePref === "light" ? Sun : SunMoon;
  const themeLabel = themePref === "dark" ? t("Theme: dark") : themePref === "light" ? t("Theme: light") : t("Theme: follow Windows");

  const s = store.system;
  const memUsed = s ? (s.memory.total - s.memory.available) / s.memory.total : 0;

  if (mini) {
    return (
      <>
        <MiniView onLeave={() => toggleMini(false)} />
        <TooltipLayer />
      </>
    );
  }

  return (
    <div className="app">
      <TitleBar
        location={PAGE_INFO[page].label()}
        elevated={!!store.machine?.elevated}
        extra={
          <>
            {store.machine && !store.machine.elevated && (
              <IconButton
                icon={ShieldCheck}
                label={t("Restart as administrator: see and manage every process")}
                spacing="compact"
                className="titlebar-tool"
                onClick={() =>
                  void api.relaunchAsAdmin().catch((e) =>
                    toast({ kind: "error", title: t("Still running without administrator rights"), description: api.errorText(e) }),
                  )
                }
              />
            )}
            <IconButton icon={Keyboard} label={t("Keyboard shortcuts")} shortcut="F1" spacing="compact" className="titlebar-tool" onClick={() => setShortcuts(true)} />
            <IconButton icon={Minimize2} label={t("Mini mode")} shortcut="Ctrl+Shift+M" spacing="compact" className="titlebar-tool" onClick={() => toggleMini(true)} />
            <IconButton icon={ThemeIcon} label={themeLabel} spacing="compact" className="titlebar-tool" onClick={() => setThemePref(nextTheme[themePref])} />
          </>
        }
      />
      <div className="shell">
        <Nav page={page} onPage={setPage} onSettings={() => setSettings(true)} compact={compact} onCompact={setCompact} />
        <main className="main">
          {page === "processes" ? (
            <ProcessesPage prefs={prefs} setPrefs={setPrefs} openMenu={setMenu} focusSearch={focusSearch} runRequest={runRequest} revealRequest={revealRequest} exportRequest={exportRequest} findRequest={findRequest} />
          ) : page === "performance" ? (
            <PerformancePage prefs={prefs} setPrefs={setPrefs} />
          ) : page === "startup" ? (
            <StartupPage openMenu={setMenu} elevated={!!store.machine?.elevated} />
          ) : page === "services" ? (
            <ServicesPage openMenu={setMenu} onGoToProcess={goToProcess} visible={visible} />
          ) : page === "users" ? (
            <UsersPage prefs={prefs} onOpenProcess={goToProcess} />
          ) : (
            <HistoryPage openMenu={setMenu} visible={visible} />
          )}
          <footer className="appbar">
            <span className="appbar-stat" data-tooltip={t("Processor use")}>
              {t("CPU")} <b>{s ? f.percent(s.cpu) : "–"}</b>
            </span>
            <span className="appbar-stat" data-tooltip={t("Memory in use")}>
              {t("Memory")} <b>{s ? f.percent(memUsed * 100) : "–"}</b>
            </span>
            {s && (
              <span className="appbar-stat" data-tooltip={t("Time since Windows started")}>
                {t("Up time")} <b>{f.uptime(s.uptime)}</b>
              </span>
            )}
            <span className="appbar-spacer" />
            <span className="appbar-label">{t("Refresh")}</span>
            <Select
              label={t("Refresh speed")}
              value={prefs.interval}
              options={INTERVALS.map((ms) => ({ value: ms, label: intervalLabel(ms) }))}
              onChange={(interval) => setPrefs({ interval })}
              className="appbar-select"
            />
            <IconButton
              icon={prefs.interval === 0 ? Play : Pause}
              label={prefs.interval === 0 ? t("Resume") : t("Pause")}
              shortcut="Ctrl+P"
              spacing="compact"
              onClick={() => setPrefs({ interval: prefs.interval === 0 ? 1000 : 0 })}
            />
            <IconButton icon={RefreshCw} label={t("Refresh now")} shortcut="F5" spacing="compact" onClick={() => void api.sampleNow()} />
          </footer>
        </main>
      </div>
      {settings && (
        <SettingsDialog
          prefs={prefs}
          setPrefs={setPrefs}
          theme={themePref}
          setTheme={setThemePref}
          onClose={() => setSettings(false)}
          extra={
            <>
              <WindowSection prefs={prefs} setPrefs={setPrefs} />
              <AlertsSection />
              <UpdatesSection prefs={prefs} setPrefs={setPrefs} />
            </>
          }
        />
      )}
      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
      {offered && <UpdateDialog update={offered} onQuiet={() => setPrefs({ updatePrompt: false })} onClose={() => setOffered(null)} />}
      {menu && <Menu request={menu} onClose={() => setMenu(null)} />}
      <TooltipLayer />
      <Toasts />
    </div>
  );
}
