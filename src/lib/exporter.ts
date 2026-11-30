/*
 * Exports: the process list as CSV (for Excel) or JSON, and the performance
 * history as CSV. Numbers are written raw (bytes, percent), so they can be
 * calculated with; the CSV uses the list's own column names.
 */

import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { Column } from "./columns";
import { t } from "./i18n";
import type { Agg } from "./processes";
import type { History } from "./store";
import { D, type Proc } from "./types";

const own = (p: Proc): Agg => ({ cpu: p.d[D.cpu], mem: p.d[D.mem], disk: p.d[D.read] + p.d[D.write], net: p.d[D.net], gpu: p.d[D.gpu], gpuMem: p.d[D.gpuMem], count: 1 });

/** A CSV field, quoted when it has to be. */
export function csvField(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function processesCsv(procs: Proc[], columns: Column[]): string {
  const cols = columns.filter((c) => c.id !== "name");
  const head = [t("Name"), t("PID"), ...cols.filter((c) => c.id !== "pid").map((c) => c.label)];
  const lines = [head.map(csvField).join(",")];
  for (const p of procs) {
    const a = own(p);
    const values = cols.filter((c) => c.id !== "pid").map((c) => (c.numeric || c.heat ? c.value(p, a) : c.text(p, a)));
    lines.push([p.description || p.name, p.pid, ...values].map(csvField).join(","));
  }
  // A byte order mark, so Excel reads the names as UTF-8.
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export function processesJson(procs: Proc[]): string {
  return JSON.stringify(
    procs.map((p) => ({
      pid: p.pid,
      parentPid: p.ppid,
      name: p.name,
      description: p.description,
      company: p.company,
      path: p.path,
      user: p.user,
      session: p.session,
      started: new Date(p.started).toISOString(),
      architecture: p.arch,
      elevated: p.elevated,
      windowTitle: p.title,
      cpuPercent: p.d[D.cpu],
      privateWorkingSet: p.d[D.mem],
      workingSet: p.d[D.ws],
      commit: p.d[D.commit],
      readBytesPerSecond: p.d[D.read],
      writeBytesPerSecond: p.d[D.write],
      networkBytesPerSecond: p.d[D.net],
      gpuPercent: p.d[D.gpu],
      gpuEngine: p.engine,
      gpuMemory: p.d[D.gpuMem],
      threads: p.d[D.threads],
      handles: p.d[D.handles],
      basePriority: p.d[D.priority],
      cpuTimeMs: p.d[D.cpuTime],
    })),
    null,
    2,
  );
}

export function historyCsv(h: History): string {
  const disks = [...h.disks.keys()];
  const nets = [...h.nets.keys()];
  const gpus = [...h.gpus.keys()];
  const head = [
    "time",
    "cpu_percent",
    "memory_used_bytes",
    "commit_bytes",
    ...disks.flatMap((d) => [`disk${d}_active_percent`, `disk${d}_read_Bps`, `disk${d}_write_Bps`]),
    ...nets.flatMap((_, i) => [`net${i}_sent_Bps`, `net${i}_received_Bps`]),
    ...gpus.map((_, i) => `gpu${i}_percent`),
  ];
  const n = h.time.length;
  const lines = [head.join(",")];
  // Series can be shorter (a device that appeared later): read them aligned to the newest sample.
  const at = (s: { length: number; at: (i: number) => number }, i: number) => {
    const j = s.length - (n - i);
    return j >= 0 ? Math.round(s.at(j) * 100) / 100 : "";
  };
  for (let i = 0; i < n; i++) {
    const row: (string | number)[] = [new Date(h.time.at(i) * 1000).toISOString(), at(h.cpu, i), at(h.memUsed, i), at(h.commit, i)];
    for (const d of disks) {
      const s = h.disks.get(d)!;
      row.push(at(s.active, i), at(s.read, i), at(s.write, i));
    }
    for (const k of nets) {
      const s = h.nets.get(k)!;
      row.push(at(s.sent, i), at(s.received, i));
    }
    for (const g of gpus) row.push(at(h.gpus.get(g)!.usage, i));
    lines.push(row.join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/** Asks where to save, then writes. Returns the path, or null if cancelled. */
export async function saveText(defaultName: string, contents: string, kind: "csv" | "json"): Promise<string | null> {
  const path = await save({
    defaultPath: defaultName,
    filters: [kind === "csv" ? { name: t("CSV (Excel)"), extensions: ["csv"] } : { name: "JSON", extensions: ["json"] }],
  });
  if (!path) return null;
  await invoke("write_text_file", { path, contents });
  return path;
}

export function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
}
