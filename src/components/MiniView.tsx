import { useEffect } from "react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { Maximize2, X } from "lucide-react";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Graph } from "./Graph";

const SIZE = { w: 340, h: 300 };
const SAVED = "tasq-studio.windowSize";

/** Shrinks the window to a small always-on-top panel; `leaveMini` puts it back. */
export async function enterMini() {
  const w = getCurrentWindow();
  try {
    const scale = await w.scaleFactor();
    const size = (await w.innerSize()).toLogical(scale);
    localStorage.setItem(SAVED, JSON.stringify({ w: size.width, h: size.height, max: await w.isMaximized() }));
  } catch {
    // Not remembered: the normal size comes back.
  }
  await w.unmaximize().catch(() => {});
  await w.setMinSize(new LogicalSize(280, 200)).catch(() => {});
  await w.setSize(new LogicalSize(SIZE.w, SIZE.h)).catch(() => {});
  await w.setAlwaysOnTop(true).catch(() => {});
}

export async function leaveMini(alwaysOnTop: boolean) {
  const w = getCurrentWindow();
  let saved = { w: 1280, h: 820, max: false };
  try {
    saved = { ...saved, ...JSON.parse(localStorage.getItem(SAVED) ?? "{}") };
  } catch {
    // Default size.
  }
  await w.setAlwaysOnTop(alwaysOnTop).catch(() => {});
  await w.setMinSize(new LogicalSize(900, 560)).catch(() => {});
  await w.setSize(new LogicalSize(Math.max(900, saved.w), Math.max(560, saved.h))).catch(() => {});
  if (saved.max) await w.maximize().catch(() => {});
}

/** Mini mode: CPU, memory, disk, network and GPU at a glance, always on top. */
export function MiniView({ onLeave }: { onLeave: () => void }) {
  const store = useStore();
  const s = store.system;
  const h = store.history;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onLeave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onLeave]);

  const mem = s ? ((s.memory.total - s.memory.available) / s.memory.total) * 100 : 0;
  const disk = s?.disks.length ? Math.max(...s.disks.map((d) => d.active)) : 0;
  const diskSeries = [...h.disks.values()][0]?.active;
  const net = s ? s.nets.reduce((a, n) => a + n.sent + n.received, 0) : 0;
  const netSeries = [...h.nets.values()].sort((a, b) => b.received.max(60) - a.received.max(60))[0];
  const gpu = s?.gpus.length ? Math.max(...s.gpus.map((g) => g.usage)) : null;
  const gpuSeries = [...h.gpus.values()][0]?.usage;
  const netMax = Math.max(1, ...(netSeries ? netSeries.received.tail(60) : [1])) * 1.2;

  const tiles = [
    { label: t("CPU"), value: s ? f.percent(s.cpu) : "–", series: h.cpu, max: 100, color: "var(--accent)" },
    { label: t("Memory"), value: f.percent(mem), series: h.memUsed, max: s?.memory.total ?? 1, color: "#8b7cf6" },
    { label: t("Disk"), value: f.percent(disk), series: diskSeries, max: 100, color: "#3dbf8a" },
    { label: t("Network"), value: f.bits(net), series: netSeries?.received, max: netMax, color: "#e0a03a" },
    ...(gpu !== null ? [{ label: t("GPU"), value: f.percent(gpu), series: gpuSeries, max: 100, color: "#5ba8ff" }] : []),
  ];

  return (
    <div className="mini" data-tauri-drag-region>
      <div className="mini-bar" data-tauri-drag-region>
        <img src="/app-icon.svg" alt="" width={14} height={14} data-tauri-drag-region />
        <span data-tauri-drag-region>{t("Tasq Studio")}</span>
        <button type="button" className="titlebar-button" aria-label={t("Leave mini mode")} data-tooltip={t("Leave mini mode")} onClick={onLeave}>
          <Maximize2 size={12} />
        </button>
        <button type="button" className="titlebar-button is-close" aria-label={t("Close window")} onClick={() => getCurrentWindow().close().catch(() => {})}>
          <X size={12} />
        </button>
      </div>
      <div className="mini-tiles">
        {tiles.map((tile) => (
          <div key={tile.label} className="mini-tile" onDoubleClick={onLeave}>
            <div className="mini-head">
              <span>{tile.label}</span>
              <b>{tile.value}</b>
            </div>
            <Graph lines={tile.series ? [{ values: tile.series.tail(60), color: tile.color }] : []} max={tile.max} points={60} grid={false} version={store.version} />
          </div>
        ))}
      </div>
    </div>
  );
}
