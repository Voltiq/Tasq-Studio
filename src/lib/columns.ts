/* The Processes table's columns: what each shows, how it sorts, its default width. */

import * as f from "./format";
import { t } from "./i18n";
import type { Agg } from "./processes";
import { D, FLAG_ECO, FLAG_HUNG, FLAG_SUSPENDED, type Proc } from "./types";

/** Network per process needs administrator rights; without them the column shows a dash. */
let netAvailable = true;
export function setNetAvailable(v: boolean) {
  netAvailable = v;
}

export type HeatKind = "cpu" | "mem" | "disk" | "net" | "gpu";

export interface Column {
  id: string;
  label: string;
  /** What the column counts, in the header's tooltip. */
  tooltip: string;
  numeric: boolean;
  width: number;
  value: (p: Proc, a: Agg) => number | string;
  text: (p: Proc, a: Agg) => string;
  heat?: HeatKind;
  /** Sorts biggest first on the first click. */
  descFirst?: boolean;
}

export function priorityName(base: number): string {
  if (base >= 24) return t("Realtime");
  if (base >= 13) return t("High");
  if (base >= 10) return t("Above normal");
  if (base >= 8) return t("Normal");
  if (base >= 6) return t("Below normal");
  return t("Low");
}

export function statusText(p: Proc): string {
  const flags = p.d[D.flags];
  if (flags & FLAG_SUSPENDED) return t("Suspended");
  if (flags & FLAG_HUNG) return t("Not responding");
  if (flags & FLAG_ECO) return t("Efficiency mode");
  return "";
}

export const COLUMNS: Column[] = [
  {
    id: "name",
    label: t("Name"),
    tooltip: t("The program's description, or its file name"),
    numeric: false,
    width: 300,
    value: (p) => (p.description || p.name).toLowerCase(),
    text: (p) => p.description || p.name,
  },
  {
    id: "status",
    label: t("Status"),
    tooltip: t("Suspended, not responding, or in efficiency mode"),
    numeric: false,
    width: 120,
    value: (p) => statusText(p),
    text: (p) => statusText(p),
  },
  {
    id: "pid",
    label: t("PID"),
    tooltip: t("Process ID: the number Windows gives the process while it runs"),
    numeric: true,
    width: 72,
    value: (p) => p.pid,
    text: (p) => String(p.pid),
  },
  {
    id: "image",
    label: t("Image name"),
    tooltip: t("The program file's name"),
    numeric: false,
    width: 160,
    value: (p) => p.name.toLowerCase(),
    text: (p) => p.name,
  },
  {
    id: "user",
    label: t("User name"),
    tooltip: t("The account the process runs as"),
    numeric: false,
    width: 120,
    value: (p) => p.user.toLowerCase(),
    text: (p) => p.user,
  },
  {
    id: "cpu",
    label: t("CPU"),
    tooltip: t("Share of all processors used over the last refresh"),
    numeric: true,
    width: 76,
    value: (_, a) => a.cpu,
    text: (_, a) => f.cpu(a.cpu),
    heat: "cpu",
    descFirst: true,
  },
  {
    id: "memory",
    label: t("Memory"),
    tooltip: t("Private working set: memory in use that only this process can use, as Task Manager shows"),
    numeric: true,
    width: 96,
    value: (_, a) => a.mem,
    text: (_, a) => f.memory(a.mem),
    heat: "mem",
    descFirst: true,
  },
  {
    id: "disk",
    label: t("Disk"),
    tooltip: t("Reads and writes of files and devices per second, including reads served from the cache"),
    numeric: true,
    width: 96,
    value: (_, a) => a.disk,
    text: (_, a) => f.rate(a.disk),
    heat: "disk",
    descFirst: true,
  },
  {
    id: "network",
    label: t("Network"),
    tooltip: t("Data sent and received per second (needs administrator rights)"),
    numeric: true,
    width: 96,
    value: (_, a) => a.net,
    text: (_, a) => (netAvailable ? f.bits(a.net) : "–"),
    heat: "net",
    descFirst: true,
  },
  {
    id: "gpu",
    label: t("GPU"),
    tooltip: t("Use of the busiest GPU engine"),
    numeric: true,
    width: 72,
    value: (_, a) => a.gpu,
    text: (_, a) => f.cpu(a.gpu),
    heat: "gpu",
    descFirst: true,
  },
  {
    id: "gpuEngine",
    label: t("GPU engine"),
    tooltip: t("The GPU engine this process uses most"),
    numeric: false,
    width: 130,
    value: (p) => p.engine,
    text: (p) => p.engine,
  },
  {
    id: "gpuMem",
    label: t("GPU memory"),
    tooltip: t("Dedicated GPU memory in use"),
    numeric: true,
    width: 96,
    value: (_, a) => a.gpuMem,
    text: (_, a) => (a.gpuMem ? f.memory(a.gpuMem) : ""),
    descFirst: true,
  },
  {
    id: "description",
    label: t("Description"),
    tooltip: t("From the program file's version information"),
    numeric: false,
    width: 200,
    value: (p) => p.description.toLowerCase(),
    text: (p) => p.description,
  },
  {
    id: "publisher",
    label: t("Publisher"),
    tooltip: t("The company named in the program file"),
    numeric: false,
    width: 160,
    value: (p) => p.company.toLowerCase(),
    text: (p) => p.company,
  },
  {
    id: "path",
    label: t("Path"),
    tooltip: t("Where the program file is"),
    numeric: false,
    width: 280,
    value: (p) => p.path.toLowerCase(),
    text: (p) => p.path,
  },
  {
    id: "title",
    label: t("Window title"),
    tooltip: t("The title of the process's main window"),
    numeric: false,
    width: 200,
    value: (p) => p.title.toLowerCase(),
    text: (p) => p.title,
  },
  {
    id: "threads",
    label: t("Threads"),
    tooltip: t("Threads running in the process"),
    numeric: true,
    width: 72,
    value: (p) => p.d[D.threads],
    text: (p) => f.num(p.d[D.threads]),
    descFirst: true,
  },
  {
    id: "handles",
    label: t("Handles"),
    tooltip: t("Files, keys, events and other objects the process holds open"),
    numeric: true,
    width: 76,
    value: (p) => p.d[D.handles],
    text: (p) => f.num(p.d[D.handles]),
    descFirst: true,
  },
  {
    id: "priority",
    label: t("Priority"),
    tooltip: t("The process's base priority"),
    numeric: false,
    width: 100,
    value: (p) => p.d[D.priority],
    text: (p) => priorityName(p.d[D.priority]),
  },
  {
    id: "workingSet",
    label: t("Working set"),
    tooltip: t("All memory the process has in RAM, including memory shared with others"),
    numeric: true,
    width: 100,
    value: (p) => p.d[D.ws],
    text: (p) => f.memory(p.d[D.ws]),
    descFirst: true,
  },
  {
    id: "commit",
    label: t("Commit size"),
    tooltip: t("Private memory the process has reserved, in RAM or the page file"),
    numeric: true,
    width: 100,
    value: (p) => p.d[D.commit],
    text: (p) => f.memory(p.d[D.commit]),
    descFirst: true,
  },
  {
    id: "cpuTime",
    label: t("CPU time"),
    tooltip: t("Processor time used since the process started"),
    numeric: true,
    width: 90,
    value: (p) => p.d[D.cpuTime],
    text: (p) => f.hms(p.d[D.cpuTime]),
    descFirst: true,
  },
  {
    id: "started",
    label: t("Started"),
    tooltip: t("When the process started"),
    numeric: true,
    width: 160,
    value: (p) => p.started,
    text: (p) => f.dateTime(p.started),
    descFirst: true,
  },
  {
    id: "arch",
    label: t("Architecture"),
    tooltip: t("x64, x86 or ARM64"),
    numeric: false,
    width: 92,
    value: (p) => p.arch,
    text: (p) => p.arch,
  },
  {
    id: "elevated",
    label: t("Elevated"),
    tooltip: t("Runs with administrator rights"),
    numeric: false,
    width: 80,
    value: (p) => (p.elevated ? 1 : 0),
    text: (p) => (p.elevated ? t("Yes") : t("No")),
  },
  {
    id: "session",
    label: t("Session"),
    tooltip: t("0 is Windows' own services; signed-in users have 1 and up"),
    numeric: true,
    width: 72,
    value: (p) => p.session,
    text: (p) => String(p.session),
  },
];

export const COLUMN_BY_ID = new Map(COLUMNS.map((c) => [c.id, c]));

export const DEFAULT_COLUMNS = ["name", "status", "cpu", "memory", "disk", "network", "gpu", "gpuEngine"];
