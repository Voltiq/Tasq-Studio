import { currentLanguage, locale, t } from "./i18n";

export type Units = "binary" | "decimal";
let units: Units = "binary";

/** "binary": 1 KB = 1,024 bytes, as Task Manager shows. "decimal": 1 kB = 1,000 bytes. */
export function setUnits(u: Units) {
  units = u;
}

const numberFormats = new Map<number, Intl.NumberFormat>();
function nf(digits: number) {
  let f = numberFormats.get(digits);
  if (!f) {
    f = new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
    numberFormats.set(digits, f);
  }
  return f;
}

export function num(n: number, digits = 0): string {
  return nf(digits).format(n);
}

function unitNames(): string[] {
  // French writes octets: Ko, Mo, Go.
  if (currentLanguage() === "fr") return units === "binary" ? ["o", "Ko", "Mo", "Go", "To"] : ["o", "ko", "Mo", "Go", "To"];
  return units === "binary" ? ["B", "KB", "MB", "GB", "TB"] : ["B", "kB", "MB", "GB", "TB"];
}

/** 0 B, 12 KB, 1.4 MB, 12.3 GB: three significant figures at most. */
export function bytes(n: number, digits?: number): string {
  const base = units === "binary" ? 1024 : 1000;
  const names = unitNames();
  let i = 0;
  let v = Math.max(0, n);
  while (v >= base && i < names.length - 1) {
    v /= base;
    i++;
  }
  const d = digits ?? (i === 0 ? 0 : v < 10 ? 1 : v < 100 ? 1 : 0);
  return `${num(v, d)} ${names[i]}`;
}

/** Memory in a fixed unit for columns, like Task Manager: "123.4 MB". */
export function memory(n: number): string {
  const base = units === "binary" ? 1024 : 1000;
  const names = unitNames();
  if (n >= base ** 3 * 10) return `${num(n / base ** 3, 1)} ${names[3]}`;
  return `${num(n / base ** 2, 1)} ${names[2]}`;
}

/** A transfer rate: "0 MB/s" for nothing, "0.1 MB/s", "12 KB/s". */
export function rate(n: number): string {
  if (n <= 0) return `0 ${unitNames()[2]}/s`;
  return `${bytes(n)}/s`;
}

/** Network rates in bits, as adapters are sold: "12.5 Mbps". */
export function bits(bytesPerSecond: number): string {
  const b = bytesPerSecond * 8;
  const names = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let v = b;
  while (v >= 1000 && i < names.length - 1) {
    v /= 1000;
    i++;
  }
  return `${num(v, i === 0 || v >= 100 ? 0 : 1)} ${names[i]}`;
}

export function percent(n: number, digits = 0): string {
  return `${num(n, digits)}%`;
}

/** CPU in a column: "0%", "0.4%", "12%". */
export function cpu(n: number): string {
  if (n <= 0) return "0%";
  if (n < 10) return `${num(n, 1)}%`;
  return `${num(n, 0)}%`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Up time: "3:04:05:06" (days:hours:minutes:seconds), as Task Manager shows it. */
export function uptime(seconds: number): string {
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  return `${d}:${pad(Math.floor((s % 86400) / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** CPU time: "0:01:23" (hours:minutes:seconds). */
export function hms(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** "2 h 5 min", "45 s": how long something has been running. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return t("{0} s", s);
  const m = Math.floor(s / 60);
  if (m < 60) return t("{0} min", m);
  const h = Math.floor(m / 60);
  if (h < 48) return t("{0} h {1} min", h, m % 60);
  return t("{0} days", Math.floor(h / 24));
}

export function dateTime(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "medium" });
}

export function mhz(n: number): string {
  return n >= 1000 ? `${num(n / 1000, 2)} GHz` : `${num(n)} MHz`;
}
