/* The Tauri commands, typed. In a plain browser `mock.ts` answers them. */

import { Channel, invoke } from "@tauri-apps/api/core";
import { store } from "./store";
import { setNetAvailable } from "./columns";
import { currentLanguage, te } from "./i18n";
import type { Connection, FileSignature, FindEvent, StackFrame, ThreadList, HandleList, Machine, ModuleInfo, Tick } from "./types";

let channel: Channel<Tick> | null = null;

/** Starts receiving ticks into the store. */
export async function connect(): Promise<void> {
  channel = new Channel<Tick>();
  channel.onmessage = (tick) => store.apply(tick);
  const machine = await invoke<Machine>("subscribe", { onTick: channel });
  setNetAvailable(machine.netPerProcess);
  void invoke("set_language", { language: currentLanguage() }).catch(() => {});
  store.setMachine(machine);
}

export const connections = (pid: number | null) => invoke<Connection[]>("connections", { pid });

export const setIntervalMs = (ms: number) => invoke<void>("set_interval", { ms });
export const setView = (processes: boolean) => invoke<void>("set_view", { processes });
export const sampleNow = () => invoke<void>("sample_now");

export const processExtra = (pid: number) => invoke<{ commandLine: string | null }>("process_extra", { pid });
export const processModules = (pid: number) => invoke<ModuleInfo[]>("process_modules", { pid });
export const processThreads = (pid: number) => invoke<ThreadList>("process_threads", { pid });
/** One thread's call stack, innermost first; the thread is paused for a moment while it is read. */
export const threadStack = (pid: number, tid: number) => invoke<StackFrame[]>("thread_stack", { pid, tid });
/** Who signed each file, in the same order. */
export const fileSignatures = (paths: string[]) => invoke<FileSignature[]>("file_signatures", { paths });
export const processHandles = (pid: number) => invoke<HandleList>("process_handles", { pid });
/** Closes one handle inside a process, if it still is the `kind` pointing to `name` the list showed. */
export const closeHandle = (pid: number, started: number, value: number, kind: string, name: string) =>
  invoke<void>("close_handle", { pid, started, value, kind, name });
/** Searches every process for a file, folder, key or DLL; `onEvent` hears progress and results. */
export function findInProcesses(query: string, onEvent: (e: FindEvent) => void) {
  const ch = new Channel<FindEvent>();
  ch.onmessage = onEvent;
  return invoke<void>("find_in_processes", { query, onEvent: ch });
}
export const cancelFind = () => invoke<void>("cancel_find");
export const endProcess = (pid: number, started: number) => invoke<void>("end_process", { pid, started });
export const endTree = (pid: number, started: number) => invoke<{ ended: number; error: string | null }>("end_tree", { pid, started });
export const treeSize = (pid: number) => invoke<number>("tree_size", { pid });
export const suspendProcess = (pid: number, started: number, resume: boolean) =>
  invoke<void>("suspend_process", { pid, started, resume });
export type PriorityName = "realtime" | "high" | "aboveNormal" | "normal" | "belowNormal" | "idle";
export const setPriority = (pid: number, started: number, cls: PriorityName) => invoke<void>("set_priority", { pid, started, class: cls });
export const getAffinity = (pid: number, started: number) => invoke<[number, number]>("get_affinity", { pid, started });
export const setAffinity = (pid: number, started: number, mask: number) => invoke<void>("set_affinity", { pid, started, mask });
export const setEfficiency = (pid: number, started: number, on: boolean) => invoke<void>("set_efficiency", { pid, started, on });
export const runTask = (command: string, admin: boolean) => invoke<void>("run_task", { command, admin });
export const relaunchAsAdmin = () => invoke<void>("relaunch_as_admin");

/** Text of an error thrown by a command (a string from Rust, or an Error). */
export function errorText(e: unknown): string {
  if (typeof e === "string") return te(e);
  if (e instanceof Error) return te(e.message);
  return String(e);
}
