/*
 * The interface's copy of the process list and the system history. Each tick
 * from Rust is a patch (added, removed, changed); it's applied in place, and
 * components re-render once per tick through `useStore`.
 */

import { useSyncExternalStore } from "react";
import type { Dyn, Machine, Proc, SystemSample, Tick } from "./types";

/** A fixed-size ring of numbers: the newest `capacity` samples of one figure. */
export class Series {
  private buf: Float32Array;
  private head = 0;
  length = 0;

  constructor(readonly capacity: number) {
    this.buf = new Float32Array(capacity);
  }

  push(v: number) {
    this.buf[this.head] = v;
    this.head = (this.head + 1) % this.capacity;
    if (this.length < this.capacity) this.length++;
  }

  /** The i-th newest-but-`length-1-i`: 0 is the oldest kept, length-1 the newest. */
  at(i: number): number {
    return this.buf[(this.head - this.length + i + this.capacity * 2) % this.capacity];
  }

  last(): number {
    return this.length ? this.at(this.length - 1) : 0;
  }

  /** The newest `n` values, oldest first. */
  tail(n: number): number[] {
    const k = Math.min(n, this.length);
    const out = new Array<number>(k);
    for (let i = 0; i < k; i++) out[i] = this.at(this.length - k + i);
    return out;
  }

  max(n: number): number {
    let m = 0;
    const k = Math.min(n, this.length);
    for (let i = this.length - k; i < this.length; i++) m = Math.max(m, this.at(i));
    return m;
  }

  clear() {
    this.head = 0;
    this.length = 0;
  }
}

/** One hour at one sample a second. */
export const HISTORY = 3600;

export interface History {
  time: Series;
  cpu: Series;
  cpuKernel: Series;
  cores: Series[];
  memUsed: Series;
  commit: Series;
  disks: Map<string, { active: Series; read: Series; write: Series }>;
  nets: Map<string, { sent: Series; received: Series }>;
  gpus: Map<string, { usage: Series; dedicated: Series; shared: Series; engines: Map<string, Series> }>;
}

const newHistory = (): History => ({
  time: new Series(HISTORY),
  cpu: new Series(HISTORY),
  cpuKernel: new Series(HISTORY),
  cores: [],
  memUsed: new Series(HISTORY),
  commit: new Series(HISTORY),
  disks: new Map(),
  nets: new Map(),
  gpus: new Map(),
});

function keyed<T>(map: Map<string, T>, id: string, make: () => T): T {
  let v = map.get(id);
  if (!v) {
    v = make();
    map.set(id, v);
  }
  return v;
}

export class Store {
  procs = new Map<number, Proc>();
  system: SystemSample | null = null;
  machine: Machine | null = null;
  history: History = newHistory();
  /** Bumped on every tick: the React snapshot. */
  version = 0;
  /** Bumped only when processes came or went (for things that only care about the set). */
  membership = 0;
  lastTick = 0;
  costUs = 0;
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = () => this.version;

  setMachine(m: Machine) {
    this.machine = m;
    this.emit();
  }

  apply(tick: Tick) {
    const procs = this.procs;
    if (tick.full) procs.clear();
    for (const pid of tick.removed) procs.delete(pid);
    for (const s of tick.added) {
      procs.set(s.pid, { ...s, d: [s.pid, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0] as Dyn, title: "", engine: "" });
    }
    for (const d of tick.changed) {
      const p = procs.get(d[0]);
      if (p) p.d = d;
    }
    for (const [pid, title, engine] of tick.texts) {
      const p = procs.get(pid);
      if (p) {
        p.title = title;
        p.engine = engine;
      }
    }
    if (tick.full || tick.added.length || tick.removed.length) this.membership++;
    this.record(tick.system, tick.time);
    this.system = tick.system;
    this.lastTick = tick.time;
    this.costUs = tick.costUs;
    this.emit();
  }

  private record(s: SystemSample, time: number) {
    const h = this.history;
    h.time.push(time / 1000);
    h.cpu.push(s.cpu);
    h.cpuKernel.push(s.cpuKernel);
    while (h.cores.length < s.cores.length) {
      const series = new Series(HISTORY);
      // Line up with the others: missing history reads as zero.
      for (let i = 0; i < h.cpu.length - 1; i++) series.push(0);
      h.cores.push(series);
    }
    s.cores.forEach((c, i) => h.cores[i].push(c));
    const m = s.memory;
    h.memUsed.push(m.total - m.available);
    h.commit.push(m.commitTotal);
    for (const d of s.disks) {
      const e = keyed(h.disks, d.id, () => ({ active: new Series(HISTORY), read: new Series(HISTORY), write: new Series(HISTORY) }));
      e.active.push(d.active);
      e.read.push(d.read);
      e.write.push(d.write);
    }
    for (const n of s.nets) {
      const e = keyed(h.nets, n.id, () => ({ sent: new Series(HISTORY), received: new Series(HISTORY) }));
      e.sent.push(n.sent);
      e.received.push(n.received);
    }
    for (const g of s.gpus) {
      const e = keyed(h.gpus, g.id, () => ({
        usage: new Series(HISTORY),
        dedicated: new Series(HISTORY),
        shared: new Series(HISTORY),
        engines: new Map<string, Series>(),
      }));
      e.usage.push(g.usage);
      e.dedicated.push(g.dedicatedUsed);
      e.shared.push(g.sharedUsed);
      for (const en of g.engines) keyed(e.engines, en.name, () => new Series(HISTORY)).push(en.usage);
    }
  }

  emit() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}

export const store = new Store();

/** Re-renders the component on every tick; returns the store. */
export function useStore(): Store {
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store;
}
