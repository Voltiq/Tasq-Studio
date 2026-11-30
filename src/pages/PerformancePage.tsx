import { useEffect, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as f from "../lib/format";
import { t } from "../lib/i18n";
import { GRAPH_SECONDS, type Prefs } from "../lib/settings";
import { store as storeInstance, useStore, type Series } from "../lib/store";
import type { DiskInfo, GpuInfo, NetInfo } from "../lib/types";
import { cx } from "../lib/utils";
import { Graph } from "../components/Graph";
import { Segmented, Toggle } from "../components/SettingsDialog";
import { Button } from "../components/ui/Button";
import { Download } from "lucide-react";
import { historyCsv, saveText, stamp } from "../lib/exporter";
import { toast } from "../lib/toast";
import { errorText } from "../lib/api";

type DeviceId = string; // "cpu", "memory", "disk:0", "net:<luid>", "gpu:<id>"

interface Device {
  id: DeviceId;
  title: string;
  subtitle: string;
  value: string;
  series: Series;
  max: number;
  color: string;
  second?: Series;
}

const COLORS = {
  cpu: "var(--accent)",
  memory: "#8b7cf6",
  disk: "#3dbf8a",
  net: "#e0a03a",
  gpu: "#5ba8ff",
};

/** Refetches disks, adapters and GPUs when the samples name one the interface hasn't heard of. */
function useHardware() {
  const s = useStore();
  const m = s.machine;
  const sys = s.system;
  useEffect(() => {
    if (!m || !sys) return;
    const unknown =
      sys.nets.some((n) => !m.nets.some((i) => i.id === n.id)) ||
      sys.disks.some((d) => !m.disks.some((i) => i.id === d.id)) ||
      sys.gpus.some((g) => !m.gpus.some((i) => i.id === g.id));
    if (!unknown) return;
    let live = true;
    invoke<{ disks: DiskInfo[]; nets: NetInfo[]; gpus: GpuInfo[] }>("hardware")
      .then((h) => {
        if (live && storeInstance.machine) storeInstance.setMachine({ ...storeInstance.machine, ...h });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [m, sys]);
}

export function PerformancePage({ prefs, setPrefs }: { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void }) {
  const store = useStore();
  useHardware();
  const [selected, setSelected] = useState<DeviceId>("cpu");
  const s = store.system;
  const m = store.machine;
  const h = store.history;
  const points = Math.max(10, Math.round((prefs.graphSeconds * 1000) / Math.max(250, prefs.interval || 1000)));

  const devices = useMemo<Device[]>(() => {
    if (!s || !m) return [];
    const out: Device[] = [
      {
        id: "cpu",
        title: t("CPU"),
        subtitle: `${f.percent(s.cpu)}  ${f.mhz(s.mhz || m.baseMhz)}`,
        value: f.percent(s.cpu),
        series: h.cpu,
        max: 100,
        color: COLORS.cpu,
      },
      {
        id: "memory",
        title: t("Memory"),
        subtitle: `${f.bytes(s.memory.total - s.memory.available)} / ${f.bytes(s.memory.total)} (${f.percent(((s.memory.total - s.memory.available) / s.memory.total) * 100)})`,
        value: f.percent(((s.memory.total - s.memory.available) / s.memory.total) * 100),
        series: h.memUsed,
        max: s.memory.total,
        color: COLORS.memory,
      },
    ];
    for (const d of s.disks) {
      const info = m.disks.find((x) => x.id === d.id);
      const hist = h.disks.get(d.id);
      if (!hist) continue;
      out.push({
        id: `disk:${d.id}`,
        title: info?.letters ? t("Disk {0} ({1})", d.id, info.letters) : t("Disk {0}", d.id),
        subtitle: `${info?.kind ? t(info.kind) + "  " : ""}${f.percent(d.active)}`,
        value: f.percent(d.active),
        series: hist.active,
        max: 100,
        color: COLORS.disk,
      });
    }
    for (const n of s.nets) {
      const info = m.nets.find((x) => x.id === n.id);
      const hist = h.nets.get(n.id);
      if (!hist) continue;
      const peak = Math.max(hist.sent.max(points), hist.received.max(points));
      out.push({
        id: `net:${n.id}`,
        title: info?.kind === "Wi-Fi" ? t("Wi-Fi") : info?.kind === "Ethernet" ? t("Ethernet") : info?.name || t("Network"),
        subtitle: `${info?.name ?? ""}  ${t("S: {0} R: {1}", f.bits(n.sent), f.bits(n.received))}`,
        value: f.bits(n.sent + n.received),
        series: hist.received,
        second: hist.sent,
        max: niceMax(peak),
        color: COLORS.net,
      });
    }
    for (const g of s.gpus) {
      const info = m.gpus.find((x) => x.id === g.id);
      const hist = h.gpus.get(g.id);
      if (!hist) continue;
      out.push({
        id: `gpu:${g.id}`,
        title: t("GPU {0}", s.gpus.indexOf(g)),
        subtitle: `${info?.name ?? ""}  ${f.percent(g.usage)}`,
        value: f.percent(g.usage),
        series: hist.usage,
        max: 100,
        color: COLORS.gpu,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.version, points]);

  const current = devices.find((d) => d.id === selected) ?? devices[0];

  return (
    <div className="page perf-page">
      <div className="page-header">
        <h1 className="page-title">{t("Performance")}</h1>
        <div className="page-actions">
          <Button
            iconBefore={Download}
            tooltip={t("Save the last hour of every graph as CSV")}
            onClick={async () => {
              try {
                const path = await saveText(`${t("Performance")} ${stamp()}.csv`, historyCsv(store.history), "csv");
                if (path) toast({ kind: "success", title: t("Exported the performance history"), description: path });
              } catch (e) {
                toast({ kind: "error", title: t("Couldn't export"), description: errorText(e) });
              }
            }}
          >
            {t("Export")}
          </Button>
          <span className="settings-hint">{t("Graph shows")}</span>
          <Segmented
            label={t("Graph shows")}
            value={prefs.graphSeconds}
            options={GRAPH_SECONDS.map((v) => ({ value: v, label: v < 3600 ? t("{0} min", v / 60) : t("{0} h", v / 3600) }))}
            onChange={(graphSeconds) => setPrefs({ graphSeconds })}
          />
        </div>
      </div>
      <div className="perf-body">
        <div className="panel perf-list" role="tablist" aria-orientation="vertical" aria-label={t("Devices")}>
          {devices.map((d) => (
            <button
              key={d.id}
              type="button"
              role="tab"
              aria-selected={current?.id === d.id}
              className={cx("perf-device", current?.id === d.id && "is-selected")}
              onClick={() => setSelected(d.id)}
            >
              <Graph
                className="perf-spark"
                lines={[{ values: d.series.tail(60), color: d.color }, ...(d.second ? [{ values: d.second.tail(60), color: d.color, fill: false, dashed: true }] : [])]}
                max={d.max}
                points={60}
                grid={false}
                version={store.version}
              />
              <span className="perf-device-text">
                <b>{d.title}</b>
                <span>{d.subtitle}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="panel perf-detail">
          {current && s && m && (
            <Detail id={current.id} device={current} points={points} prefs={prefs} setPrefs={setPrefs} />
          )}
        </div>
      </div>
    </div>
  );
}

/** Rounds a peak up to a tidy graph ceiling (in bytes per second). */
export function niceMax(v: number): number {
  const min = 100 * 1024 / 8; // 100 Kbps
  const x = Math.max(v, min) * 1.15;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}

function Stat({ label, value, big }: { label: string; value: ReactNode; big?: boolean }) {
  return (
    <div className={cx("perf-stat", big && "is-big")}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Detail({ id, device, points, prefs, setPrefs }: { id: DeviceId; device: Device; points: number; prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void }) {
  const store = useStore();
  const s = store.system!;
  const m = store.machine!;
  const h = store.history;
  const span = prefs.graphSeconds < 3600 ? t("{0} seconds", prefs.graphSeconds) : t("{0} minutes", prefs.graphSeconds / 60);

  const head = (title: string, name: string, extra?: ReactNode) => (
    <div className="perf-detail-head">
      <h2>{title}</h2>
      <span className="perf-detail-name">{name}</span>
      {extra}
    </div>
  );

  if (id === "cpu") {
    const cols = Math.ceil(Math.sqrt(h.cores.length * 1.6));
    return (
      <>
        {head(
          t("CPU"),
          m.cpuName,
          <label className="perf-toggle">
            {t("One graph per processor")}
            <Toggle label={t("One graph per processor")} checked={prefs.perCore} onChange={(perCore) => setPrefs({ perCore })} />
          </label>,
        )}
        <div className="perf-graph-label">
          <span>{t("% Utilization over {0}", span)}</span>
          <span>100%</span>
        </div>
        {prefs.perCore ? (
          <div className="perf-cores" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {h.cores.map((c, i) => (
              <div key={i} className="perf-core" data-tooltip={t("CPU {0}: {1}", i, f.percent(c.last()))}>
                <Graph lines={[{ values: c.tail(points), color: COLORS.cpu }]} max={100} points={points} grid={false} version={store.version} />
              </div>
            ))}
          </div>
        ) : (
          <div className="perf-graph">
            <Graph
              lines={[
                { values: h.cpu.tail(points), color: COLORS.cpu },
                { values: h.cpuKernel.tail(points), color: COLORS.cpu, fill: false, dashed: true },
              ]}
              max={100}
              points={points}
              version={store.version}
              label={t("CPU use over time")}
            />
          </div>
        )}
        <div className="perf-legend">
          <span className="legend-line" style={{ color: COLORS.cpu }} /> {t("Total")}
          <span className="legend-line is-dashed" style={{ color: COLORS.cpu }} /> {t("Kernel time")}
        </div>
        <div className="perf-stats">
          <div className="perf-stat-grid">
            <Stat big label={t("Utilization")} value={f.percent(s.cpu)} />
            <Stat big label={t("Speed")} value={s.mhz ? f.mhz(s.mhz) : "–"} />
            <Stat label={t("Processes")} value={f.num(s.memory.processes)} />
            <Stat label={t("Threads")} value={f.num(s.memory.threads)} />
            <Stat label={t("Handles")} value={f.num(s.memory.handles)} />
            <Stat label={t("Up time")} value={f.uptime(s.uptime)} />
          </div>
          <dl className="facts perf-facts">
            <Fact label={t("Base speed")} value={m.baseMhz ? f.mhz(m.baseMhz) : "–"} />
            <Fact label={t("Sockets")} value={m.sockets} />
            <Fact label={t("Cores")} value={m.cores} />
            <Fact label={t("Logical processors")} value={m.logical} />
            <Fact label={t("Virtualization")} value={m.virtualization ? t("Enabled") : t("Disabled")} />
            <Fact label={t("L1 cache")} value={f.bytes(m.l1Cache)} />
            <Fact label={t("L2 cache")} value={f.bytes(m.l2Cache)} />
            <Fact label={t("L3 cache")} value={m.l3Cache ? f.bytes(m.l3Cache) : "–"} />
          </dl>
        </div>
      </>
    );
  }

  if (id === "memory") {
    const mem = s.memory;
    const used = mem.total - mem.available;
    const modified = mem.modified ?? 0;
    // Standby and free make up "available"; in use and modified the rest, so the bar always adds up.
    const standby = Math.min(mem.standby ?? 0, mem.available);
    const free = Math.max(0, mem.available - standby);
    const inUse = Math.max(0, used - modified);
    const parts = [
      { label: t("In use"), value: inUse, cls: "is-used" },
      { label: t("Modified"), value: modified, cls: "is-modified" },
      { label: t("Standby"), value: standby, cls: "is-standby" },
      { label: t("Free"), value: free, cls: "is-free" },
    ];
    return (
      <>
        {head(t("Memory"), f.bytes(m.memoryTotal))}
        <div className="perf-graph-label">
          <span>{t("Memory usage over {0}", span)}</span>
          <span>{f.bytes(mem.total)}</span>
        </div>
        <div className="perf-graph">
          <Graph lines={[{ values: h.memUsed.tail(points), color: COLORS.memory }]} max={mem.total} points={points} version={store.version} label={t("Memory use over time")} />
        </div>
        {(mem.standby ?? 0) + (mem.free ?? 0) > 0 && (
          <>
            <div className="perf-graph-label">
              <span>{t("Memory composition")}</span>
            </div>
            <div className="mem-bar" role="img" aria-label={parts.map((p) => `${p.label} ${f.bytes(p.value)}`).join(", ")}>
              {parts.map((p) => (
                <span key={p.cls} className={p.cls} style={{ flexGrow: p.value }} data-tooltip={`${p.label}: ${f.bytes(p.value)}`} />
              ))}
            </div>
          </>
        )}
        <div className="perf-stats">
          <div className="perf-stat-grid">
            <Stat big label={t("In use")} value={f.bytes(used)} />
            <Stat big label={t("Available")} value={f.bytes(mem.available)} />
            <Stat label={t("Committed")} value={`${f.bytes(mem.commitTotal)} / ${f.bytes(mem.commitLimit)}`} />
            <Stat label={t("Cached")} value={f.bytes(mem.cached)} />
            <Stat label={t("Paged pool")} value={f.bytes(mem.pagedPool)} />
            <Stat label={t("Non-paged pool")} value={f.bytes(mem.nonpagedPool)} />
          </div>
          <dl className="facts perf-facts">
            <Fact label={t("Speed")} value={m.memorySpeed ? `${f.num(m.memorySpeed)} MT/s` : "–"} />
            <Fact label={t("Slots used")} value={m.memorySlots ? t("{0} of {1}", m.memorySlotsUsed, m.memorySlots) : "–"} />
            <Fact label={t("Form factor")} value={m.memoryForm ? t(m.memoryForm) : "–"} />
            <Fact label={t("Hardware reserved")} value={m.hardwareReserved ? f.bytes(m.hardwareReserved) : "–"} />
          </dl>
        </div>
      </>
    );
  }

  if (id.startsWith("disk:")) {
    const key = id.slice(5);
    const d = s.disks.find((x) => x.id === key);
    const info = m.disks.find((x) => x.id === key);
    const hist = h.disks.get(key);
    if (!d || !hist) return null;
    const peak = niceMax(Math.max(hist.read.max(points), hist.write.max(points)));
    return (
      <>
        {head(device.title, info?.model ?? "")}
        <div className="perf-graph-label">
          <span>{t("Active time over {0}", span)}</span>
          <span>100%</span>
        </div>
        <div className="perf-graph is-half">
          <Graph lines={[{ values: hist.active.tail(points), color: COLORS.disk }]} max={100} points={points} version={store.version} label={t("Disk activity over time")} />
        </div>
        <div className="perf-graph-label">
          <span>{t("Disk transfer rate")}</span>
          <span>{f.rate(peak)}</span>
        </div>
        <div className="perf-graph is-half">
          <Graph
            lines={[
              { values: hist.read.tail(points), color: COLORS.disk },
              { values: hist.write.tail(points), color: COLORS.disk, fill: false, dashed: true },
            ]}
            max={peak}
            points={points}
            version={store.version}
            label={t("Disk transfer rate over time")}
          />
        </div>
        <div className="perf-legend">
          <span className="legend-line" style={{ color: COLORS.disk }} /> {t("Read")}
          <span className="legend-line is-dashed" style={{ color: COLORS.disk }} /> {t("Write")}
        </div>
        <div className="perf-stats">
          <div className="perf-stat-grid">
            <Stat big label={t("Active time")} value={f.percent(d.active)} />
            <Stat big label={t("Average response time")} value={`${f.num(d.responseMs, 1)} ms`} />
            <Stat label={t("Read speed")} value={f.rate(d.read)} />
            <Stat label={t("Write speed")} value={f.rate(d.write)} />
          </div>
          <dl className="facts perf-facts">
            <Fact label={t("Capacity")} value={info?.size ? f.bytes(info.size) : "–"} />
            <Fact label={t("Type")} value={info?.kind ? t(info.kind) : "–"} />
            <Fact label={t("Drives")} value={info?.letters || "–"} />
            <Fact label={t("System disk")} value={info?.system ? t("Yes") : t("No")} />
            <Fact label={t("Page file")} value={info?.pageFile ? t("Yes") : t("No")} />
          </dl>
        </div>
      </>
    );
  }

  if (id.startsWith("net:")) {
    const key = id.slice(4);
    const n = s.nets.find((x) => x.id === key);
    const info = m.nets.find((x) => x.id === key);
    const hist = h.nets.get(key);
    if (!n || !hist) return null;
    const peak = niceMax(Math.max(hist.sent.max(points), hist.received.max(points)));
    return (
      <>
        {head(device.title, info?.description ?? "")}
        <div className="perf-graph-label">
          <span>{t("Throughput over {0}", span)}</span>
          <span>{f.bits(peak)}</span>
        </div>
        <div className="perf-graph">
          <Graph
            lines={[
              { values: hist.received.tail(points), color: COLORS.net },
              { values: hist.sent.tail(points), color: COLORS.net, fill: false, dashed: true },
            ]}
            max={peak}
            points={points}
            version={store.version}
            label={t("Network throughput over time")}
          />
        </div>
        <div className="perf-legend">
          <span className="legend-line" style={{ color: COLORS.net }} /> {t("Receive")}
          <span className="legend-line is-dashed" style={{ color: COLORS.net }} /> {t("Send")}
        </div>
        <div className="perf-stats">
          <div className="perf-stat-grid">
            <Stat big label={t("Send")} value={f.bits(n.sent)} />
            <Stat big label={t("Receive")} value={f.bits(n.received)} />
          </div>
          <dl className="facts perf-facts">
            <Fact label={t("Adapter name")} value={info?.name || "–"} />
            <Fact label={t("Connection type")} value={info?.kind ? t(info.kind) : "–"} />
            <Fact label={t("Link speed")} value={info?.linkSpeed ? f.bits(info.linkSpeed / 8) : "–"} />
            <Fact label={t("IPv4 address")} value={info?.ipv4.join(", ") || "–"} />
            <Fact label={t("IPv6 address")} value={info?.ipv6.join(", ") || "–"} />
            <Fact label={t("Physical address")} value={info?.mac || "–"} />
          </dl>
        </div>
      </>
    );
  }

  return <GpuDetail id={id.slice(4)} device={device} points={points} span={span} />;
}

function GpuDetail({ id, device, points, span }: { id: string; device: Device; points: number; span: string }) {
  const store = useStore();
  const g = store.system!.gpus.find((x) => x.id === id);
  const info = store.machine!.gpus.find((x) => x.id === id);
  const hist = store.history.gpus.get(id);
  if (!g || !hist) return null;
  const engines = [...g.engines].sort((a, b) => b.usage - a.usage).slice(0, 4);
  return (
    <>
      <div className="perf-detail-head">
        <h2>{device.title}</h2>
        <span className="perf-detail-name">{info?.name ?? ""}</span>
      </div>
      <div className="perf-engines">
        {engines.map((e) => {
          const series = hist.engines.get(e.name);
          return (
            <div key={e.name} className="perf-engine">
              <div className="perf-graph-label">
                <span>{e.name}</span>
                <span>{f.percent(e.usage)}</span>
              </div>
              <div className="perf-graph is-engine">
                <Graph lines={[{ values: series ? series.tail(points) : [], color: COLORS.gpu }]} max={100} points={points} version={store.version} label={e.name} />
              </div>
            </div>
          );
        })}
      </div>
      {info && info.dedicated > 0 && (
        <>
          <div className="perf-graph-label">
            <span>{t("Dedicated GPU memory usage over {0}", span)}</span>
            <span>{f.bytes(info.dedicated)}</span>
          </div>
          <div className="perf-graph is-small">
            <Graph lines={[{ values: hist.dedicated.tail(points), color: COLORS.gpu }]} max={info.dedicated} points={points} version={store.version} label={t("Dedicated GPU memory over time")} />
          </div>
        </>
      )}
      <div className="perf-stats">
        <div className="perf-stat-grid">
          <Stat big label={t("Utilization")} value={f.percent(g.usage)} />
          <Stat big label={t("Dedicated GPU memory")} value={`${f.bytes(g.dedicatedUsed)}${info?.dedicated ? ` / ${f.bytes(info.dedicated)}` : ""}`} />
          <Stat label={t("Shared GPU memory")} value={`${f.bytes(g.sharedUsed)}${info?.shared ? ` / ${f.bytes(info.shared)}` : ""}`} />
        </div>
        <dl className="facts perf-facts">
          <Fact label={t("Driver version")} value={info?.driver || "–"} />
          <Fact label={t("Dedicated memory")} value={info?.dedicated ? f.bytes(info.dedicated) : "–"} />
          <Fact label={t("Shared memory")} value={info?.shared ? f.bytes(info.shared) : "–"} />
        </dl>
      </div>
    </>
  );
}
