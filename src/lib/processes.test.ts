import { describe, expect, it } from "vitest";
import { buildRows, groupMembers, heat, matches, parentOf } from "./processes";
import { COLUMN_BY_ID } from "./columns";
import type { Dyn, Proc } from "./types";

function proc(pid: number, ppid: number, o: Partial<Proc> & { cpu?: number; mem?: number; window?: boolean } = {}): Proc {
  const d = [pid, o.cpu ?? 0, o.mem ?? 1000, 0, 0, 0, 0, 0, 0, 0, 1, 1, o.window ? 8 : 0, 8, 0, 0, 0] as Dyn;
  return {
    pid,
    ppid,
    name: o.name ?? `p${pid}.exe`,
    path: o.path ?? `C:\\Apps\\p${pid}.exe`,
    user: "alex",
    description: o.description ?? "",
    company: "",
    session: 1,
    started: o.started ?? pid * 1000,
    arch: "x64",
    elevated: false,
    critical: o.critical ?? false,
    d,
    title: "",
    engine: "",
  };
}

const map = (...ps: Proc[]) => new Map(ps.map((p) => [p.pid, p]));
const cpu = COLUMN_BY_ID.get("cpu")!.value;

describe("process tree", () => {
  it("ignores a parent PID that was reused by a newer process", () => {
    const parent = proc(10, 1, { started: 5000 });
    const child = proc(20, 10, { started: 4000 });
    expect(parentOf(child, map(parent, child))).toBeUndefined();
    const real = proc(21, 10, { started: 6000 });
    expect(parentOf(real, map(parent, real))?.pid).toBe(10);
  });

  it("groups an app with its same-program helpers and sums them", () => {
    const chrome = "C:\\Chrome\\chrome.exe";
    const procs = map(
      proc(10, 1, { path: chrome, window: true, cpu: 5, mem: 100 }),
      proc(11, 10, { path: chrome, cpu: 2, mem: 50 }),
      proc(12, 11, { path: chrome, cpu: 1, mem: 25 }),
      proc(13, 10, { path: "C:\\Other\\crashpad.exe", cpu: 0, mem: 5 }),
      proc(30, 1, { path: "C:\\Windows\\System32\\svchost.exe", mem: 7 }),
    );
    const rows = buildRows(procs, "grouped", { key: "cpu", desc: true }, cpu, "", new Set(), new Set());
    expect(rows.map((r) => r.key)).toEqual(["s:apps", "g:apps/10", "s:background", "g:background/13", "s:windows", "g:windows/30"]);
    const app = rows[1];
    expect(app.agg.cpu).toBe(8);
    expect(app.agg.mem).toBe(175);
    expect(app.agg.count).toBe(3);
    expect(app.hasChildren).toBe(true);
    expect(groupMembers(procs.get(10)!, procs, "grouped").map((p) => p.pid)).toEqual([10, 11, 12]);

    const open = buildRows(procs, "grouped", { key: "cpu", desc: true }, cpu, "", new Set(["g:apps/10"]), new Set());
    expect(open.map((r) => r.key).slice(1, 4)).toEqual(["g:apps/10", "g:apps/10/11", "g:apps/10/12"]);
  });

  it("shows the full tree, sorted at each level", () => {
    const procs = map(proc(1, 0, { cpu: 1 }), proc(2, 1, { cpu: 1 }), proc(3, 1, { cpu: 9 }), proc(4, 0, { cpu: 50 }));
    const rows = buildRows(procs, "tree", { key: "cpu", desc: true }, cpu, "", new Set(), new Set());
    expect(rows.map((r) => [r.proc!.pid, r.depth])).toEqual([[4, 0], [1, 0], [3, 1], [2, 1]]);
    const closed = buildRows(procs, "tree", { key: "cpu", desc: true }, cpu, "", new Set(), new Set(["t/1"]));
    // Closed, process 1 is sorted by its whole tree's CPU (11), still below 4 (50).
    expect(closed.map((r) => r.proc!.pid)).toEqual([4, 1]);
  });

  it("keeps the parents of search matches and opens them", () => {
    const procs = map(proc(1, 0, { name: "explorer.exe" }), proc(2, 1, { name: "notepad.exe" }), proc(3, 0, { name: "other.exe" }));
    const rows = buildRows(procs, "tree", { key: "pid", desc: false }, (p) => p.pid, "notepad", new Set(), new Set(["t/1"]));
    expect(rows.map((r) => [r.proc!.pid, r.match])).toEqual([[1, false], [2, true]]);
    const list = buildRows(procs, "list", { key: "pid", desc: false }, (p) => p.pid, "exe -other", new Set(), new Set());
    expect(list.map((r) => r.proc!.pid)).toEqual([1, 2]);
  });

  it("matches on several fields", () => {
    const p = proc(4242, 1, { name: "Code.exe", description: "Visual Studio Code" });
    expect(matches(p, "visual")).toBe(true);
    expect(matches(p, "4242")).toBe(true);
    expect(matches(p, "code -studio")).toBe(false);
  });

  it("shades cells by how busy they are", () => {
    expect(heat("cpu", 0, 0)).toBe(0);
    expect(heat("cpu", 2, 0)).toBe(1);
    expect(heat("cpu", 90, 0)).toBe(5);
    expect(heat("mem", 8 * 2 ** 30, 16 * 2 ** 30)).toBe(5);
  });
});
