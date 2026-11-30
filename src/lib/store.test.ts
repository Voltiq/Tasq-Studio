import { describe, expect, it } from "vitest";
import { Series, Store } from "./store";
import type { Dyn, ProcStatic, SystemSample, Tick } from "./types";

const sys = (cpu: number): SystemSample => ({
  cpu,
  cpuKernel: 0,
  cores: [cpu, cpu],
  mhz: 0,
  memory: { total: 100, available: 40, commitTotal: 0, commitLimit: 0, cached: 0, pagedPool: 0, nonpagedPool: 0, pageSize: 4096, handles: 0, processes: 0, threads: 0 },
  uptime: 0,
  disks: [],
  nets: [],
  gpus: [],
});
const stat = (pid: number): ProcStatic => ({ pid, ppid: 0, name: "a.exe", path: "", user: "", description: "", company: "", session: 0, started: 0, arch: "", elevated: false, critical: false });
const dyn = (pid: number, cpu: number) => [pid, cpu, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0] as Dyn;
const tick = (o: Partial<Tick>): Tick => ({ seq: 0, time: 1000, full: false, system: sys(5), added: [], removed: [], changed: [], texts: [], costUs: 0, ...o });

describe("store", () => {
  it("applies full lists and patches", () => {
    const s = new Store();
    s.apply(tick({ full: true, added: [stat(1), stat(2)], changed: [dyn(1, 3), dyn(2, 4)], texts: [[1, "Window", "GPU 0 - 3D"]] }));
    expect([...s.procs.keys()]).toEqual([1, 2]);
    expect(s.procs.get(1)!.title).toBe("Window");
    s.apply(tick({ removed: [2], added: [stat(3)], changed: [dyn(1, 9), dyn(3, 1)] }));
    expect([...s.procs.keys()].sort()).toEqual([1, 3]);
    expect(s.procs.get(1)!.d[1]).toBe(9);
    s.apply(tick({ full: true, added: [stat(7)], changed: [dyn(7, 0)] }));
    expect([...s.procs.keys()]).toEqual([7]);
    expect(s.history.cpu.length).toBe(3);
    expect(s.history.cores.length).toBe(2);
    expect(s.history.memUsed.last()).toBe(60);
  });
});

describe("series", () => {
  it("keeps the newest values in order", () => {
    const r = new Series(3);
    [1, 2, 3, 4].forEach((v) => r.push(v));
    expect(r.tail(5)).toEqual([2, 3, 4]);
    expect(r.last()).toBe(4);
    expect(r.max(2)).toBe(4);
    expect(r.tail(2)).toEqual([3, 4]);
  });
});
