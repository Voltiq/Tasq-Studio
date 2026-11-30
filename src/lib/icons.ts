/*
 * Program icons, read from each executable by the Rust side once per path
 * (16 × 16 pixels at 1x, 32 × 32 on high-DPI screens) and kept as data URLs.
 * Components ask with `iconFor(path)`; when an icon arrives the store is
 * nudged so the rows showing it redraw.
 */

import { invoke } from "@tauri-apps/api/core";

const cache = new Map<string, string | null>();
const pending = new Set<string>();
let queue: string[] = [];
let timer: number | undefined;
const listeners = new Set<() => void>();

export function onIcons(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The icon for a program file, or undefined while it loads (null: it has none). */
export function iconFor(path: string): string | null | undefined {
  if (!path) return null;
  const key = path.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  if (!pending.has(key)) {
    pending.add(key);
    queue.push(path);
    window.clearTimeout(timer);
    // Batched: one call for every icon the rows on screen need.
    timer = window.setTimeout(flush, 16);
  }
  return undefined;
}

async function flush() {
  const paths = queue;
  queue = [];
  const size = window.devicePixelRatio > 1.25 ? 32 : 16;
  let found: (string | null)[] = [];
  try {
    found = await invoke<(string | null)[]>("program_icons", { paths, size });
  } catch {
    found = paths.map(() => null);
  }
  paths.forEach((p, i) => {
    const key = p.toLowerCase();
    cache.set(key, found[i] ?? null);
    pending.delete(key);
  });
  listeners.forEach((f) => f());
}
