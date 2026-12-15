/* What the Rust side sends; see src-tauri/src/sampler.rs. */

export type ThemePreference = "light" | "dark" | "system";

export interface ProcStatic {
  pid: number;
  ppid: number;
  name: string;
  path: string;
  user: string;
  description: string;
  company: string;
  session: number;
  /** Milliseconds since 1970. */
  started: number;
  arch: string;
  elevated: boolean;
  critical: boolean;
}

/** Positions in a `Dyn` array. */
export const D = {
  pid: 0,
  cpu: 1,
  mem: 2,
  ws: 3,
  commit: 4,
  read: 5,
  write: 6,
  net: 7,
  gpu: 8,
  gpuMem: 9,
  threads: 10,
  handles: 11,
  flags: 12,
  priority: 13,
  cpuTime: 14,
  readTotal: 15,
  writeTotal: 16,
} as const;

export type Dyn = [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];

export const FLAG_SUSPENDED = 1;
export const FLAG_HUNG = 2;
export const FLAG_ECO = 4;
export const FLAG_WINDOW = 8;

export interface Memory {
  total: number;
  available: number;
  commitTotal: number;
  commitLimit: number;
  cached: number;
  pagedPool: number;
  nonpagedPool: number;
  pageSize: number;
  handles: number;
  processes: number;
  threads: number;
  /** Composition from performance counters (0 when unknown). */
  modified?: number;
  standby?: number;
  free?: number;
  compressed?: number;
}

export interface DiskSample {
  id: string;
  active: number;
  read: number;
  write: number;
  responseMs: number;
}

export interface NetSample {
  id: string;
  sent: number;
  received: number;
}

export interface GpuSample {
  id: string;
  usage: number;
  engines: { name: string; usage: number }[];
  dedicatedUsed: number;
  sharedUsed: number;
}

export interface SystemSample {
  cpu: number;
  cpuKernel: number;
  cores: number[];
  mhz: number;
  memory: Memory;
  uptime: number;
  disks: DiskSample[];
  nets: NetSample[];
  gpus: GpuSample[];
}

export interface Tick {
  seq: number;
  time: number;
  full: boolean;
  system: SystemSample;
  added: ProcStatic[];
  removed: number[];
  changed: Dyn[];
  /** [pid, window title, GPU engine] */
  texts: [number, string, string][];
  costUs: number;
}

export interface DiskInfo {
  id: string;
  index: number;
  letters: string;
  model: string;
  kind: string;
  size: number;
  system: boolean;
  pageFile: boolean;
}

export interface NetInfo {
  id: string;
  name: string;
  description: string;
  kind: string;
  linkSpeed: number;
  ipv4: string[];
  ipv6: string[];
  mac: string;
}

export interface GpuInfo {
  id: string;
  name: string;
  dedicated: number;
  shared: number;
  driver: string;
}

export interface Machine {
  computerName: string;
  os: string;
  cpuName: string;
  sockets: number;
  cores: number;
  logical: number;
  baseMhz: number;
  l1Cache: number;
  l2Cache: number;
  l3Cache: number;
  virtualization: boolean;
  memoryTotal: number;
  memorySpeed: number;
  memorySlotsUsed: number;
  memorySlots: number;
  memoryForm: string;
  hardwareReserved: number;
  elevated: boolean;
  disks: DiskInfo[];
  nets: NetInfo[];
  gpus: GpuInfo[];
  netPerProcess: boolean;
}

/** One process in the interface: what it is, its newest numbers, and its texts. */
export interface Proc extends ProcStatic {
  d: Dyn;
  title: string;
  engine: string;
}

export interface StartupItem {
  id: string;
  name: string;
  command: string;
  path: string;
  publisher: string;
  location: string;
  scope: "user" | "machine";
  enabled: boolean;
  /** Whether it can be switched without administrator rights. */
  canChange: boolean;
  disabledAt: number | null;
}

/** A program that could start with Windows: from the Start menu, or picked by the user. */
export interface StartupCandidate {
  name: string;
  path: string;
  args: string;
}

export interface Service {
  name: string;
  display: string;
  description: string;
  status: "running" | "stopped" | "starting" | "stopping" | "paused" | "other";
  startType: "auto" | "delayed" | "manual" | "disabled" | "boot" | "system" | "other";
  pid: number;
  group: string;
  path: string;
  account: string;
}

export interface UserSession {
  id: number;
  user: string;
  domain: string;
  state: string;
  station: string;
}

export interface Connection {
  protocol: "TCP" | "UDP" | "TCPv6" | "UDPv6";
  local: string;
  remote: string;
  state: string;
  pid: number;
}

/** A DLL (or the program itself) loaded into a process. */
export interface ModuleInfo {
  name: string;
  path: string;
  base: number;
  size: number;
  description: string;
  company: string;
}

/** One thread of a process. */
export interface ThreadInfo {
  tid: number;
  started: number;
  /** Kernel and user time, in 100 ns units. */
  cpuTime: number;
  /** In words: Running, Waiting, Sleeping… (translated on this side). */
  state: string;
  /** Windows' own name for why it waits (WrQueue…), or "". */
  waitReason: string;
  priority: number;
  basePriority: number;
  switches: number;
  /** module!function+0x10, module+0x1234, or "" when it can't be read. */
  start: string;
  /** The name the app gave the thread, or "". */
  name: string;
}

export interface ThreadList {
  list: ThreadInfo[];
  /** False when Windows hides where the threads start. */
  named: boolean;
}

/** One function on a thread's call stack. */
export interface StackFrame {
  address: number;
  text: string;
}

/** Who signed a file, as Windows verifies it. */
export interface FileSignature {
  status: "valid" | "unsigned" | "invalid" | "unknown";
  /** The name on the certificate; only when valid. */
  publisher: string;
  /** Signed with Microsoft's own certificate. */
  microsoft: boolean;
  /** Why an invalid signature isn't accepted. */
  problem: string;
}

/** One handle a process holds: a file, registry key, event, another process… */
export interface HandleInfo {
  value: number;
  kind: string;
  name: string;
  access: number;
  pid: number | null;
  tid: number | null;
}

export interface HandleList {
  list: HandleInfo[];
  /** False when Windows showed the handles but not what they point to. */
  named: boolean;
}

/** Something a process holds that matches a search in every process. */
export interface FindHit {
  pid: number;
  started: number;
  process: string;
  /** "DLL", or the handle's type (File, Key). */
  kind: string;
  name: string;
  handle: number | null;
}

export type FindEvent =
  | { event: "progress"; done: number; total: number }
  | { event: "hits"; hits: FindHit[] }
  | { event: "done"; searched: number; skipped: number; truncated: boolean; cancelled: boolean };

export interface UsageEntry {
  key: string;
  name: string;
  path: string;
  cpuSeconds: number;
  readBytes: number;
  writeBytes: number;
  netBytes: number;
  gpuSeconds: number;
  lastSeen: number;
}

export interface UsageHistory {
  since: number;
  entries: UsageEntry[];
}

export interface AlertRule {
  id: string;
  kind: "processCpu" | "processMemory" | "systemCpu" | "systemMemory";
  threshold: number;
  seconds: number;
  enabled: boolean;
}

export interface AlertEvent {
  id: number;
  time: number;
  rule: string;
  kind: AlertRule["kind"];
  pid: number;
  started: number;
  name: string;
  value: number;
}
