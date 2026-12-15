/*
 * A stand-in for the Rust side, so the interface can be worked on in a plain
 * browser (`npm run dev`, then http://localhost:1420). It invents a believable
 * Windows machine: a process tree with apps, background and Windows
 * processes whose numbers drift, and ticks shaped exactly like the real ones.
 * Only loaded in development, outside Tauri.
 */

import type { Dyn, Machine, ProcStatic, SystemSample, Tick } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface MockProc {
  s: ProcStatic;
  cpu: number;
  mem: number;
  busy: number;
  cpuTime: number;
  read: number;
  write: number;
  net: number;
  gpu: number;
  title: string;
  engine: string;
  flags: number;
  priority: number;
  threads: number;
  handles: number;
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const now0 = Date.now();

function rnd(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return x / 0x7fffffff;
  };
}

function build(): MockProc[] {
  const r = rnd(42);
  const out: MockProc[] = [];
  let nextPid = 100;
  const add = (
    name: string,
    ppid: number,
    o: Partial<ProcStatic> & { mem?: number; busy?: number; title?: string; gpu?: number; net?: number; engine?: string; flags?: number },
  ) => {
    const pid = o.pid ?? (nextPid += 4 + Math.floor(r() * 40) * 4);
    const win = name.toLowerCase().match(/^(svchost|csrss|wininit|winlogon|services|lsass|smss|dwm|fontdrvhost|sihost|ctfmon|conhost|spoolsv|searchindexer|runtimebroker|taskhostw|explorer|audiodg|wudfhost|dllhost)\.exe$/);
    const path = o.path ?? (win ? `C:\\Windows\\System32\\${name}` : `C:\\Program Files\\${name.replace(".exe", "")}\\${name}`);
    const p: MockProc = {
      s: {
        pid,
        ppid,
        name,
        path,
        user: o.user ?? (win ? "SYSTEM" : "Alex"),
        description: o.description ?? "",
        company: o.company ?? (win ? "Microsoft Corporation" : ""),
        session: o.session ?? (o.user === "Alex" || !win ? 1 : 0),
        // After its parent, as Windows guarantees for real children.
        started: o.started ?? (() => {
          const parent = out.find((x) => x.s.pid === ppid);
          const from = parent ? parent.s.started : now0 - 3 * 86400e3;
          return from + Math.floor(r() * (now0 - from) * 0.5);
        })(),
        arch: o.arch ?? "x64",
        elevated: o.elevated ?? false,
        critical: o.critical ?? false,
      },
      cpu: 0,
      mem: o.mem ?? (2 + r() * 40) * MB,
      busy: o.busy ?? r() * 0.4,
      cpuTime: Math.floor(r() * 3600e3),
      read: 0,
      write: 0,
      net: o.net ?? 0,
      gpu: o.gpu ?? 0,
      title: o.title ?? "",
      engine: o.engine ?? "",
      flags: (o.title ? 8 : 0) | (o.flags ?? 0),
      priority: 8,
      threads: 2 + Math.floor(r() * 40),
      handles: 50 + Math.floor(r() * 900),
    };
    out.push(p);
    return pid;
  };
  const sys = (n: string, ppid: number, o: any = {}) => add(n, ppid, { user: "SYSTEM", session: 0, company: "Microsoft Corporation", ...o });

  add("System", 0, { pid: 4, path: "", user: "SYSTEM", description: "NT Kernel & System", critical: true, mem: 0.1 * MB, busy: 0.8, session: 0 });
  sys("Registry", 4, { pid: 140, path: "", critical: true, mem: 30 * MB, description: "" });
  const smss = sys("smss.exe", 4, { pid: 512, critical: true, mem: 0.4 * MB, description: "Windows Session Manager" });
  sys("csrss.exe", smss, { pid: 760, critical: true, mem: 1.2 * MB, description: "Client Server Runtime Process" });
  const wininit = sys("wininit.exe", smss, { pid: 864, critical: true, mem: 1.1 * MB, description: "Windows Start-Up Application" });
  const services = sys("services.exe", wininit, { pid: 940, critical: true, mem: 5.6 * MB, description: "Services and Controller app" });
  sys("lsass.exe", wininit, { pid: 960, critical: true, mem: 9.8 * MB, description: "Local Security Authority Process" });
  sys("Memory Compression", 4, { pid: 2440, path: "", critical: true, mem: 260 * MB, description: "" });
  const hostNames = ["DCOM Server Process Launcher", "Remote Procedure Call (RPC)", "Windows Audio", "Network Store Interface Service", "Windows Event Log", "Task Scheduler", "Windows Update", "Delivery Optimization", "Windows Defender Firewall", "Diagnostic Policy Service", "Connected Devices Platform Service", "State Repository Service", "Windows Push Notifications", "Clipboard User Service", "Geolocation Service", "Bluetooth Support Service", "Print Spooler", "Windows Search"];
  for (const h of hostNames) sys("svchost.exe", services, { description: `Host Process for Windows Services`, mem: (1 + r() * 18) * MB, busy: r() * 0.3, title: "" , company: "Microsoft Corporation", path: "C:\\Windows\\System32\\svchost.exe", user: r() > 0.7 ? "LOCAL SERVICE" : "SYSTEM", engine: h === "x" ? "" : "" });
  sys("spoolsv.exe", services, { description: "Spooler SubSystem App", mem: 6 * MB });
  sys("SearchIndexer.exe", services, { description: "Microsoft Windows Search Indexer", mem: 28 * MB, busy: 0.6 });
  sys("MsMpEng.exe", services, { description: "Antimalware Service Executable", mem: 210 * MB, busy: 1.2, path: "C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18.25010.11-0\\MsMpEng.exe" });
  const csrss2 = sys("csrss.exe", smss, { critical: true, mem: 2.2 * MB, session: 1, description: "Client Server Runtime Process" });
  void csrss2;
  const winlogon = sys("winlogon.exe", smss, { critical: true, mem: 3.1 * MB, session: 1, description: "Windows Log-on Application" });
  sys("dwm.exe", winlogon, { user: "DWM-1", session: 1, mem: 98 * MB, busy: 2.5, gpu: 4, engine: "GPU 0 - 3D", description: "Desktop Window Manager" });
  sys("fontdrvhost.exe", winlogon, { user: "UMFD-1", session: 1, mem: 2.4 * MB, description: "Usermode Font Driver Host" });
  const explorer = add("explorer.exe", 7212, {
    path: "C:\\Windows\\explorer.exe",
    description: "Windows Explorer",
    company: "Microsoft Corporation",
    mem: 142 * MB,
    busy: 0.7,
    title: "Downloads - File Explorer",
  });
  add("sihost.exe", services, { path: "C:\\Windows\\System32\\sihost.exe", description: "Shell Infrastructure Host", company: "Microsoft Corporation", mem: 14 * MB });
  add("ctfmon.exe", services, { path: "C:\\Windows\\System32\\ctfmon.exe", description: "CTF Loader", company: "Microsoft Corporation", mem: 8 * MB });
  add("RuntimeBroker.exe", services, { path: "C:\\Windows\\System32\\RuntimeBroker.exe", description: "Runtime Broker", company: "Microsoft Corporation", mem: 6 * MB });
  add("SearchHost.exe", services, { path: "C:\\Windows\\SystemApps\\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\\SearchHost.exe", description: "Search", company: "Microsoft Corporation", mem: 64 * MB, flags: 1 });
  add("StartMenuExperienceHost.exe", services, { path: "C:\\Windows\\SystemApps\\StartMenuExperienceHost.exe", description: "Windows Start Experience Host", company: "Microsoft Corporation", mem: 38 * MB, flags: 1 });

  // Apps with their helper processes.
  const chrome = add("chrome.exe", explorer, {
    path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    description: "Google Chrome",
    company: "Google LLC",
    mem: 310 * MB,
    busy: 3,
    title: "Tasq Studio – GitHub - Google Chrome",
    gpu: 2,
    engine: "GPU 0 - 3D",
    net: 120e3,
  });
  for (let i = 0; i < 14; i++) {
    add("chrome.exe", chrome, {
      path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      description: "Google Chrome",
      company: "Google LLC",
      mem: (20 + r() * 240) * MB,
      busy: r() * 2.5,
      net: i === 2 ? 900e3 : 0,
      gpu: i === 0 ? 6 : 0,
      engine: i === 0 ? "GPU 0 - Video Decode" : "",
      flags: i > 9 ? 4 : 0,
    });
  }
  const code = add("Code.exe", explorer, {
    path: "C:\\Users\\Alex\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
    description: "Visual Studio Code",
    company: "Microsoft Corporation",
    mem: 180 * MB,
    busy: 1.5,
    title: "sampler.rs - Tasq-Studio - Visual Studio Code",
  });
  for (let i = 0; i < 6; i++) add("Code.exe", code, { path: "C:\\Users\\Alex\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", description: "Visual Studio Code", company: "Microsoft Corporation", mem: (30 + r() * 300) * MB, busy: r() * 3 });
  const term = add("WindowsTerminal.exe", explorer, {
    path: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21\\WindowsTerminal.exe",
    description: "Windows Terminal",
    company: "Microsoft Corporation",
    mem: 76 * MB,
    title: "PowerShell",
  });
  const pwsh = add("pwsh.exe", term, { path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", description: "PowerShell 7", company: "Microsoft Corporation", mem: 92 * MB });
  const cargo = add("cargo.exe", pwsh, { path: "C:\\Users\\Alex\\.cargo\\bin\\cargo.exe", description: "", company: "", mem: 24 * MB, busy: 1 });
  add("rustc.exe", cargo, { path: "C:\\Users\\Alex\\.rustup\\toolchains\\stable-x86_64-pc-windows-msvc\\bin\\rustc.exe", description: "", company: "", mem: 820 * MB, busy: 38 });
  add("Spotify.exe", explorer, { path: "C:\\Users\\Alex\\AppData\\Roaming\\Spotify\\Spotify.exe", description: "Spotify", company: "Spotify Ltd", mem: 260 * MB, busy: 1.2, title: "Spotify Premium", net: 40e3 });
  add("Teams.exe", explorer, { path: "C:\\Program Files\\WindowsApps\\MSTeams\\ms-teams.exe", description: "Microsoft Teams", company: "Microsoft Corporation", mem: 410 * MB, busy: 0.9, title: "Chat | Microsoft Teams", flags: 2 });
  add("Tasq Studio.exe", explorer, { path: "C:\\Users\\Alex\\AppData\\Local\\Tasq Studio\\tasq-studio.exe", description: "Tasq Studio", company: "Voltiq", mem: 34 * MB, busy: 0.3, title: "Tasq Studio" });
  add("OneDrive.exe", explorer, { path: "C:\\Users\\Alex\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe", description: "Microsoft OneDrive", company: "Microsoft Corporation", mem: 46 * MB, busy: 0.2, net: 8e3 });
  add("Steam.exe", explorer, { path: "C:\\Program Files (x86)\\Steam\\steam.exe", description: "Steam", company: "Valve Corporation", mem: 120 * MB, busy: 0.4, arch: "x86" });
  add("game.exe", 7, { path: "D:\\Games\\Starfield\\game.exe", description: "Orbital Drift", company: "Example Games", mem: 4.2 * GB, busy: 24, gpu: 71, engine: "GPU 0 - 3D", title: "Orbital Drift", net: 15e3, elevated: true });
  return out;
}

function machine(): Machine {
  return {
    computerName: "DESKTOP-EXAMPLE",
    os: "Windows 11 Pro 24H2 (build 26100)",
    cpuName: "AMD Ryzen 7 7840U w/ Radeon 780M Graphics",
    sockets: 1,
    cores: 8,
    logical: 16,
    baseMhz: 3301,
    l1Cache: 512 * 1024,
    l2Cache: 8 * MB,
    l3Cache: 16 * MB,
    virtualization: true,
    memoryTotal: 31.3 * GB,
    memorySpeed: 6400,
    memorySlotsUsed: 8,
    memorySlots: 8,
    memoryForm: "Row of chips",
    hardwareReserved: 0.7 * GB,
    elevated: false,
    netPerProcess: true,
    disks: [
      { id: "0", index: 0, letters: "C:", model: "Samsung SSD 990 PRO 1TB", kind: "SSD (NVMe)", size: 1000 * 1e9, system: true, pageFile: true },
      { id: "1", index: 1, letters: "D:", model: "WD Blue SN580 2TB", kind: "SSD (NVMe)", size: 2000 * 1e9, system: false, pageFile: false },
    ],
    nets: [
      { id: "wifi", name: "Wi-Fi", description: "MediaTek Wi-Fi 6E MT7922", kind: "Wi-Fi", linkSpeed: 1201e6, ipv4: ["192.168.1.24"], ipv6: ["fe80::1c2b:3aff:fe4d:5e6f"], mac: "8C-17-59-AA-BB-CC" },
      { id: "eth", name: "Ethernet", description: "Realtek USB GbE Family Controller", kind: "Ethernet", linkSpeed: 1e9, ipv4: ["192.168.1.30"], ipv6: [], mac: "00-E0-4C-11-22-33" },
    ],
    gpus: [{ id: "gpu0", name: "AMD Radeon 780M Graphics", dedicated: 4 * GB, shared: 15.6 * GB, driver: "32.0.11021.1011" }],
  };
}

const SERVICES: [string, string, string, string, string][] = [
  ["Appinfo", "Application Information", "running", "manual", "netsvcs"],
  ["AudioSrv", "Windows Audio", "running", "auto", "LocalServiceNetworkRestricted"],
  ["BITS", "Background Intelligent Transfer Service", "stopped", "manual", "netsvcs"],
  ["BthAvctpSvc", "AVCTP service", "running", "manual", "LocalService"],
  ["CryptSvc", "Cryptographic Services", "running", "auto", "NetworkService"],
  ["DiagTrack", "Connected User Experiences and Telemetry", "running", "auto", "utcsvc"],
  ["Dnscache", "DNS Client", "running", "auto", "NetworkService"],
  ["DoSvc", "Delivery Optimization", "running", "delayed", "NetworkService"],
  ["EventLog", "Windows Event Log", "running", "auto", "LocalServiceNetworkRestricted"],
  ["Fax", "Fax", "stopped", "manual", ""],
  ["MpsSvc", "Windows Defender Firewall", "running", "auto", "LocalServiceNoNetworkFirewall"],
  ["Spooler", "Print Spooler", "running", "auto", ""],
  ["SysMain", "SysMain", "running", "auto", "LocalSystemNetworkRestricted"],
  ["Themes", "Themes", "running", "auto", "netsvcs"],
  ["W32Time", "Windows Time", "stopped", "manual", "LocalService"],
  ["WSearch", "Windows Search", "running", "delayed", ""],
  ["wuauserv", "Windows Update", "running", "manual", "netsvcs"],
  ["XblAuthManager", "Xbox Live Auth Manager", "stopped", "disabled", "netsvcs"],
];

const STARTUP_CANDIDATES = [
  { name: "Discord", path: "C:\\Users\\Alex\\AppData\\Local\\Discord\\Update.exe", args: "--processStart Discord.exe" },
  { name: "Google Chrome", path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", args: "" },
  { name: "Microsoft Edge", path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", args: "" },
  { name: "Notepad++", path: "C:\\Program Files\\Notepad++\\notepad++.exe", args: "" },
  { name: "OBS Studio", path: "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe", args: "" },
  { name: "Obsidian", path: "C:\\Users\\Alex\\AppData\\Local\\Programs\\Obsidian\\Obsidian.exe", args: "" },
  { name: "OneDrive", path: "C:\\Users\\Alex\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe", args: "" },
  { name: "Slack", path: "C:\\Users\\Alex\\AppData\\Local\\slack\\slack.exe", args: "" },
  { name: "Spotify", path: "C:\\Users\\Alex\\AppData\\Roaming\\Spotify\\Spotify.exe", args: "" },
  { name: "Steam", path: "C:\\Program Files (x86)\\Steam\\steam.exe", args: "" },
  { name: "Tasq Studio", path: "C:\\Users\\Alex\\AppData\\Local\\Tasq Studio\\tasq-studio.exe", args: "" },
  { name: "Visual Studio Code", path: "C:\\Users\\Alex\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", args: "" },
];

/** A pretend update for the browser preview (open it with ?update). */
export function mockUpdate() {
  return {
    version: "1.2.1",
    currentVersion: "1.1.0",
    body: "Tasq Studio tells you when a new version is out.\n\n### Added\n- **Update popup**: what's new, and one click to install.\n- Subtle animations on hover, click and drop.\n\n### Changed\n- Pages fade in when you switch.\n\n**Install:** download the installer below.",
    async downloadAndInstall(onEvent: (e: any) => void) {
      onEvent({ event: "Started", data: { contentLength: 3_600_000 } });
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 120));
        onEvent({ event: "Progress", data: { chunkLength: 180_000 } });
      }
      throw "Not available in the browser preview";
    },
  } as any;
}

export function installMockBackend() {
  let startupList: any[] = [
    { id: "hkcu-run|OneDrive", name: "Microsoft OneDrive", command: '"C:\\Users\\Alex\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background', path: "C:\\Users\\Alex\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe", publisher: "Microsoft Corporation", location: "HKCU\\…\\Run", scope: "user", enabled: true, canChange: true, disabledAt: null },
    { id: "hkcu-run|Spotify", name: "Spotify", command: '"C:\\Users\\Alex\\AppData\\Roaming\\Spotify\\Spotify.exe" --autostart --minimized', path: "C:\\Users\\Alex\\AppData\\Roaming\\Spotify\\Spotify.exe", publisher: "Spotify Ltd", location: "HKCU\\…\\Run", scope: "user", enabled: true, canChange: true, disabledAt: null },
    { id: "hkcu-run|Steam", name: "Steam", command: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent', path: "C:\\Program Files (x86)\\Steam\\steam.exe", publisher: "Valve Corporation", location: "HKCU\\…\\Run", scope: "user", enabled: true, canChange: true, disabledAt: null },
    { id: "hklm-run|SecurityHealth", name: "Windows Security notification icon", command: "%windir%\\system32\\SecurityHealthSystray.exe", path: "C:\\Windows\\system32\\SecurityHealthSystray.exe", publisher: "Microsoft Corporation", location: "HKLM\\…\\Run", scope: "machine", enabled: true, canChange: false, disabledAt: null },
    { id: "user-folder|Teams.lnk", name: "Teams", command: "C:\\Users\\Alex\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Teams.lnk", path: "C:\\Program Files\\WindowsApps\\MSTeams\\ms-teams.exe", publisher: "Microsoft Corporation", location: "Startup folder", scope: "user", enabled: true, canChange: true, disabledAt: null },
  ];
  startupList[1].enabled = false;
  startupList[1].disabledAt = Date.now() - 86400e3 * 12;
  const serviceState: Record<string, string> = {};
  let alertRules = [
    { id: "process-cpu", kind: "processCpu", threshold: 80, seconds: 30, enabled: true },
    { id: "process-memory", kind: "processMemory", threshold: 4, seconds: 10, enabled: true },
    { id: "system-cpu", kind: "systemCpu", threshold: 95, seconds: 60, enabled: false },
    { id: "system-memory", kind: "systemMemory", threshold: 90, seconds: 30, enabled: true },
  ];
  const procs = build();
  const m = machine();
  const callbacks = new Map<number, (e: unknown) => void>();
  let nextCb = 1;
  let channel: { id: number; index: number } | null = null;
  let findRun = 0;
  const closedHandles = new Set<string>();
  let interval = 1000;
  let timer: number | undefined;
  let seq = 0;
  let full = true;
  let wantProcs = true;
  const sent = new Map<number, string>();
  const r = rnd(7);
  const phase = new Map<string, number>();
  const wave = (key: string, base: number, amp: number, speed = 0.15) => {
    const p = (phase.get(key) ?? r() * 6) + speed * (0.5 + r());
    phase.set(key, p);
    return Math.max(0, base + amp * Math.sin(p) + amp * 0.4 * (r() - 0.5));
  };

  const tick = () => {
    const system: SystemSample = {
      cpu: 0,
      cpuKernel: 0,
      cores: [],
      mhz: Math.round(wave("mhz", 3900, 600)),
      memory: {
        total: m.memoryTotal,
        available: 0,
        commitTotal: 0,
        commitLimit: m.memoryTotal + 8 * GB,
        cached: 9.2 * GB,
        pagedPool: 640 * MB,
        nonpagedPool: 820 * MB,
        pageSize: 4096,
        handles: 0,
        processes: 0,
        threads: 0,
        modified: 120 * MB,
        standby: 8.9 * GB,
        free: 2.1 * GB,
        compressed: 320 * MB,
      },
      uptime: Math.floor((Date.now() - now0) / 1000) + 3 * 86400 + 4 * 3600,
      disks: [
        { id: "0", active: wave("d0", 6, 6, 0.4), read: wave("d0r", 3e6, 3e6, 0.5), write: wave("d0w", 1.2e6, 1.4e6, 0.5), responseMs: wave("d0l", 0.4, 0.3) },
        { id: "1", active: wave("d1", 1, 1.5, 0.6), read: wave("d1r", 0.2e6, 0.4e6, 0.7), write: wave("d1w", 0.05e6, 0.08e6), responseMs: wave("d1l", 0.2, 0.1) },
      ],
      nets: [
        { id: "wifi", sent: wave("ns", 60e3, 60e3, 0.5), received: wave("nr", 900e3, 900e3, 0.4) },
        { id: "eth", sent: 0, received: 0 },
      ],
      gpus: [],
    };
    let used = 0;
    let threads = 0;
    let handles = 0;
    let cpu = 0;
    let gpu3d = 0;
    let gpuVideo = 0;
    const changed: Dyn[] = [];
    const texts: [number, string, string][] = [];
    for (const p of procs) {
      if (p.flags & 1) p.cpu = 0;
      else p.cpu = Math.min(100, wave(`c${p.s.pid}`, p.busy, p.busy * 0.9, 0.3) / 1.6);
      p.mem = Math.max(MB, p.mem * (1 + (r() - 0.5) * 0.01));
      p.cpuTime += p.cpu * 10 * m.logical * (interval / 1000);
      p.read = p.busy > 1 ? wave(`r${p.s.pid}`, 40e3 * p.busy, 40e3 * p.busy) : 0;
      p.write = p.busy > 1 ? wave(`w${p.s.pid}`, 10e3 * p.busy, 10e3 * p.busy) : 0;
      const net = p.net ? wave(`n${p.s.pid}`, p.net, p.net) : 0;
      const g = p.gpu ? wave(`g${p.s.pid}`, p.gpu, p.gpu * 0.2) : 0;
      if (p.engine.includes("3D")) gpu3d += g;
      else gpuVideo += g;
      cpu += p.cpu;
      used += p.mem;
      threads += p.threads;
      handles += p.handles;
      const d: Dyn = [
        p.s.pid,
        Math.round(p.cpu * 100) / 100,
        Math.round(p.mem),
        Math.round(p.mem * 1.4),
        Math.round(p.mem * 1.2),
        Math.round(p.read),
        Math.round(p.write),
        m.netPerProcess ? Math.round(net) : 0,
        Math.round(g * 10) / 10,
        p.gpu ? Math.round(p.mem * 0.6) : 0,
        p.threads,
        p.handles,
        p.flags,
        p.priority,
        Math.round(p.cpuTime),
        0,
        0,
      ];
      const key = JSON.stringify(d);
      if (full || sent.get(p.s.pid) !== key) {
        sent.set(p.s.pid, key);
        changed.push(d);
      }
      if (full) texts.push([p.s.pid, p.title, p.engine]);
    }
    system.cores = Array.from({ length: m.logical }, (_, i) => Math.min(100, wave(`core${i}`, cpu * (0.6 + (i % 4) * 0.25), 12, 0.5)));
    system.cpu = system.cores.reduce((a, b) => a + b, 0) / m.logical;
    system.cpuKernel = system.cpu * 0.3;
    system.memory.available = m.memoryTotal - used - 3.1 * GB;
    system.memory.commitTotal = used * 1.3 + 4 * GB;
    system.memory.processes = procs.length;
    system.memory.threads = threads;
    system.memory.handles = handles;
    system.gpus = [
      {
        id: "gpu0",
        usage: Math.min(100, Math.max(gpu3d, gpuVideo)),
        engines: [
          { name: "3D", usage: Math.min(100, gpu3d) },
          { name: "Copy", usage: wave("gcopy", 1, 1) },
          { name: "Video Decode", usage: Math.min(100, gpuVideo) },
          { name: "Video Encode", usage: 0 },
          { name: "Compute", usage: wave("gcomp", 2, 2) },
        ],
        dedicatedUsed: wave("gded", 2.6 * GB, 0.2 * GB, 0.05),
        sharedUsed: wave("gsh", 0.9 * GB, 0.1 * GB, 0.05),
      },
    ];
    const t: Tick = {
      seq: seq++,
      time: Date.now(),
      full: full && wantProcs,
      system,
      added: full && wantProcs ? procs.map((p) => p.s) : [],
      removed: [],
      changed: wantProcs ? changed : [],
      texts: wantProcs ? texts : [],
      costUs: Math.round(900 + r() * 400),
    };
    if (wantProcs) full = false;
    if (channel) callbacks.get(channel.id)?.({ index: channel.index++, message: t });
  };

  const restart = () => {
    window.clearInterval(timer);
    if (interval > 0) timer = window.setInterval(tick, interval);
  };

  const end = (pid: number) => {
    const i = procs.findIndex((p) => p.s.pid === pid);
    if (i < 0) throw "The process has already ended.";
    if (procs[i].s.critical) throw "Access denied: Windows protects this process. Restarting Tasq Studio as administrator may help.";
    procs.splice(i, 1);
    sent.delete(pid);
    full = true;
    tick();
  };
  const treeOf = (pid: number): number[] => {
    const kids = procs.filter((p) => p.s.ppid === pid && p.s.pid !== pid).flatMap((p) => treeOf(p.s.pid));
    return [...kids, pid];
  };

  const handlers: Record<string, (a: any) => unknown> = {
    subscribe: ({ onTick }) => {
      channel = { id: onTick.id, index: 0 };
      full = true;
      window.setTimeout(tick, 30);
      restart();
      return m;
    },
    set_interval: ({ ms }) => {
      interval = ms;
      restart();
    },
    set_view: ({ processes }) => {
      if (processes && !wantProcs) full = true;
      wantProcs = processes;
    },
    sample_now: () => tick(),
    process_extra: ({ pid }) => {
      const p = procs.find((x) => x.s.pid === pid);
      return { commandLine: p ? `"${p.s.path}" --type=renderer --lang=en-GB` : null };
    },
    process_modules: ({ pid }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (!p) throw "The process has already ended.";
      if (!p.s.path) throw "This is part of the Windows kernel; it has no modules of its own.";
      if (p.s.user === "SYSTEM") throw "Restart Tasq Studio as administrator to look inside this process.";
      const sys = "C:\\Windows\\System32\\";
      const ms = "Microsoft Corporation";
      const list: [string, string, string, number][] = [
        [p.s.path, p.s.description, p.s.company, 2.4 * MB],
        [`${sys}ntdll.dll`, "NT Layer DLL", ms, 2.1 * MB],
        [`${sys}KERNEL32.DLL`, "Windows NT BASE API Client DLL", ms, 760e3],
        [`${sys}KERNELBASE.dll`, "Windows NT BASE API Client DLL", ms, 3.9 * MB],
        [`${sys}USER32.dll`, "Multi-User Windows USER API Client DLL", ms, 1.7 * MB],
        [`${sys}win32u.dll`, "Win32u", ms, 160e3],
        [`${sys}GDI32.dll`, "GDI Client DLL", ms, 180e3],
        [`${sys}ucrtbase.dll`, "Microsoft® C Runtime Library", ms, 1.1 * MB],
        [`${sys}combase.dll`, "Microsoft COM for Windows", ms, 3.5 * MB],
        [`${sys}dxgi.dll`, "DirectX Graphics Infrastructure", ms, 1.0 * MB],
        [`${sys}DriverStore\\FileRepository\\nv_dispi.inf_amd64\\nvldumdx.dll`, "NVIDIA Driver Loader", "NVIDIA Corporation", 1.2 * MB],
        ["C:\\Program Files\\Logitech\\LogiOptionsPlus\\logi_hook.dll", "Logi Options+ hook", "Logitech", 420e3],
      ];
      return list.map(([path, description, company, size], i) => ({
        name: path.split("\\").pop(),
        path,
        base: 0x7ff800000000 + i * 0x1000000,
        size: Math.round(size / 4096) * 4096,
        description,
        company,
      }));
    },
    process_threads: ({ pid }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (!p) throw "The process has already ended.";
      const exe = p.s.name;
      const kinds: [string, string, string, number][] = [
        ["", `${exe}!wWinMain+0x4A`, "Waiting", 0.4],
        ["CrBrowserMain", `${exe}+0x1A2B30`, "Running", 3],
        ["", "ntdll.dll+0x24D0E", "Waiting for work", 0],
        ["", "ntdll.dll+0x24D0E", "Waiting for work", 0],
        ["Chrome_IOThread", `${exe}+0x2F8C10`, "Waiting", 0.8],
        ["", "combase.dll!CoInitializeEx+0x1F0", "Waiting for another process", 0],
        ["", "ucrtbase.dll!_beginthreadex+0x60", "Sleeping", 0.05],
        ["", "ntdll.dll+0x24D0E", "Waiting for a lock", 0],
      ];
      const now = Date.now();
      const list = kinds.slice(0, Math.max(2, Math.min(kinds.length, 4 + (pid % 5)))).map(([name, start, state, busy], i) => ({
        tid: pid * 4 + i * 4 + 8,
        started: p.s.started + i * 1500,
        cpuTime: Math.round((now / 1000) * busy * 1e5 + i * 3e6),
        state,
        waitReason: state === "Running" ? "" : state === "Waiting for work" ? "WrQueue" : state === "Sleeping" ? "DelayExecution" : "UserRequest",
        priority: 8 + (i % 3),
        basePriority: 8,
        switches: 1000 * (i + 1),
        start: p.s.user === "SYSTEM" ? "" : start,
        name,
      }));
      return { list, named: p.s.user !== "SYSTEM" };
    },
    thread_stack: async ({ pid, tid }) => {
      await new Promise((r) => window.setTimeout(r, 250));
      const p = procs.find((x) => x.s.pid === pid);
      if (!p) throw "The process has already ended.";
      if (pid <= 4) throw "This thread runs in the Windows kernel; apps can't read its stack.";
      if (p.s.user === "SYSTEM") throw "Restart Tasq Studio as administrator to look inside this process.";
      const frames = [
        "ntdll.dll!ZwWaitForMultipleObjects+0x14",
        "KERNELBASE.dll!WaitForMultipleObjectsEx+0xF0",
        tid % 8 === 0 ? `${p.s.name}+0x1A2C44` : "combase.dll!CoWaitForMultipleHandles+0xC4",
        `${p.s.name}+0x2F8D02`,
        "KERNEL32.DLL!BaseThreadInitThunk+0x17",
        "ntdll.dll!RtlUserThreadStart+0x2C",
      ];
      return frames.map((text, i) => ({ address: 0x7ffc01000000 + i * 0x1234 + (tid % 97), text }));
    },
    file_signatures: async ({ paths }) => {
      await new Promise((r) => window.setTimeout(r, 400));
      const sig = { status: "valid", publisher: "", microsoft: false, problem: "" };
      return (paths as string[]).map((p) => {
        if (/logi_hook/i.test(p)) return { ...sig, status: "invalid", problem: "The file was changed after it was signed." };
        if (/dxgi|rustc|cargo/i.test(p)) return { ...sig, status: "unsigned" };
        if (/nvldumdx/i.test(p)) return { ...sig, publisher: "NVIDIA Corporation" };
        if (/windows/i.test(p)) return { ...sig, publisher: "Microsoft Windows", microsoft: true };
        return { ...sig, publisher: procs.find((x) => x.s.path === p)?.s.company || "Example Ltd" };
      });
    },
    process_handles: ({ pid }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (!p) throw "The process has already ended.";
      if (!p.s.path) throw "Restart Tasq Studio as administrator to look inside this process.";
      const dir = p.s.path.replace(/\\[^\\]+$/, "");
      const other = procs.find((x) => x.s.pid !== pid && x.s.path) ?? p;
      const named: [string, string, Partial<{ pid: number; tid: number }>?][] = [
        ["File", dir],
        ["File", "C:\\Windows\\System32\\en-US\\KernelBase.dll.mui"],
        ["File", `C:\\Users\\Alex\\AppData\\Local\\${p.s.name.replace(/\.exe$/i, "")}\\User Data\\Default\\History`],
        ["File", "\\\\.\\pipe\\mojo.4242.1189.83127"],
        ["File", "\\Device\\CNG"],
        ["File", "\\Device\\Afd"],
        ["Key", "HKLM\\SYSTEM\\ControlSet001\\Control\\Nls\\Sorting\\Versions"],
        ["Key", "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options"],
        ["Key", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
        ["Key", "HKCU\\Software\\Classes\\Local Settings"],
        ["Section", "\\BaseNamedObjects\\windows_shell_global_counters"],
        ["Mutant", "\\Sessions\\1\\BaseNamedObjects\\SM0:4242:304:WilStaging_02"],
        ["Event", "\\KernelObjects\\MaximumCommitCondition"],
        ["ALPC Port", "\\RPC Control\\OLE5A1F8E0C2D4B3A9F0E7C1D2B3A4F"],
        ["Directory", "\\KnownDlls"],
        ["Directory", "\\Sessions\\1\\BaseNamedObjects"],
        ["Process", "", { pid: other.s.pid }],
        ["Thread", "", { pid, tid: pid + 12 }],
        ["Thread", "", { pid, tid: pid + 36 }],
      ];
      const unnamed = ["Event", "Event", "Event", "EtwRegistration", "EtwRegistration", "IoCompletion", "TpWorkerFactory", "WaitCompletionPacket", "Semaphore", "IRTimer", "Token"];
      const list = [
        ...named.map(([kind, name, x]) => ({ kind, name, pid: x?.pid ?? null, tid: x?.tid ?? null })),
        ...Array.from({ length: 64 }, (_, i) => ({ kind: unnamed[i % unnamed.length], name: "", pid: null, tid: null })),
      ]
        .map((h, i) => ({ ...h, value: 4 * (i + 1) + 0x40, access: 0x1f0003 }))
        .filter((h) => !closedHandles.has(`${pid}:${h.value}`));
      return { list, named: p.s.user !== "SYSTEM" };
    },
    find_in_processes: ({ query, onEvent }) => {
      const needle = String(query).trim().toLowerCase();
      if (needle.length < 2) throw "Type at least two characters.";
      const send = (message: unknown) => callbacks.get(onEvent.id)?.({ index: findIndex++, message });
      let findIndex = 0;
      const mine = ++findRun;
      const list = procs.filter((p) => p.s.pid > 4);
      const sys = "C:\\Windows\\System32\\";
      const total = list.length;
      send({ event: "progress", done: 0, total });
      let done = 0;
      let skipped = 0;
      const step = () => {
        if (mine !== findRun) return send({ event: "done", searched: done - skipped, skipped, truncated: false, cancelled: true });
        for (const p of list.slice(done, done + 6)) {
          done++;
          if (p.s.user === "SYSTEM") {
            skipped++;
            continue;
          }
          const dir = p.s.path.replace(/\\[^\\]+$/, "");
          const held = [
            ["DLL", p.s.path],
            ["DLL", `${sys}kernel32.dll`],
            ["DLL", `${sys}ntdll.dll`],
            ["File", dir],
            ["File", `C:\\Users\\Alex\\Documents\\Quarterly report.docx`],
            ["Key", "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion"],
          ].filter(([, name], i) => name.toLowerCase().includes(needle) && (i !== 4 || p.s.name === "WINWORD.EXE" || p.s.pid % 7 === 0));
          if (held.length)
            send({
              event: "hits",
              hits: held.map(([kind, name], i) => ({ pid: p.s.pid, started: p.s.started, process: p.s.name, kind, name, handle: kind === "DLL" ? null : 0x40 + i * 4 })),
            });
        }
        send({ event: "progress", done, total });
        if (done < total) window.setTimeout(step, 60);
        else send({ event: "done", searched: done - skipped, skipped, truncated: false, cancelled: false });
      };
      window.setTimeout(step, 60);
      return new Promise((resolve) => window.setTimeout(resolve, 60 * (total / 6 + 2)));
    },
    close_handle: ({ pid, value, name }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (!p) throw "The process has already ended.";
      if (p.s.critical) throw "Windows needs this process; closing its handles could stop Windows.";
      if (!name) throw "Tasq Studio closes only handles it can name, so it can check what it is closing.";
      if (closedHandles.has(`${pid}:${value}`)) throw "The handle is already closed.";
      closedHandles.add(`${pid}:${value}`);
    },
    cancel_find: () => {
      findRun++;
    },
    end_process: ({ pid }) => end(pid),
    end_tree: ({ pid }) => {
      const list = treeOf(pid);
      for (const p of list) end(p);
      return { ended: list.length, error: null };
    },
    tree_size: ({ pid }) => treeOf(pid).length,
    suspend_process: ({ pid, resume }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (p) p.flags = resume ? p.flags & ~1 : p.flags | 1;
      tick();
    },
    set_priority: ({ pid, class: c }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (p) p.priority = { realtime: 24, high: 13, aboveNormal: 10, normal: 8, belowNormal: 6, idle: 4 }[c as string] ?? 8;
      tick();
    },
    get_affinity: () => [0xffff, 0xffff],
    set_affinity: () => null,
    set_efficiency: ({ pid, on }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (p) {
        p.flags = on ? p.flags | 4 : p.flags & ~4;
        p.priority = on ? 4 : 8;
      }
      tick();
    },
    run_task: ({ command }) => {
      if (!command.trim()) throw "Type the name of a program, folder, document or website.";
    },
    program_icons: ({ paths }) => paths.map(() => null),
    hardware: () => ({ disks: m.disks, nets: m.nets, gpus: m.gpus }),
    startup_items: () => startupList.map((i) => ({ ...i })),
    set_startup_enabled: ({ id, enabled }) => {
      const i = startupList.find((x) => x.id === id);
      if (i) Object.assign(i, { enabled, disabledAt: enabled ? null : Date.now() });
    },
    startup_candidates: () => STARTUP_CANDIDATES,
    startup_program: ({ path }) => {
      const file = String(path).split("\\").pop() ?? "";
      if (!/\.(exe|lnk|bat|cmd)$/i.test(file)) throw "Choose a program (.exe) or a shortcut to one.";
      const known = STARTUP_CANDIDATES.find((c) => c.path.toLowerCase() === String(path).toLowerCase());
      return known ?? { name: file.replace(/\.\w+$/, ""), path, args: "" };
    },
    add_startup: ({ name, path, args, everyone }) => {
      const scope = everyone ? "hklm-run" : "hkcu-run";
      if (startupList.some((i) => i.id === `${scope}|${name}`)) throw `A startup app called “${name}” is already there. Choose another name.`;
      startupList.push({
        id: `${scope}|${name}`,
        name,
        command: args ? `"${path}" ${args}` : `"${path}"`,
        path,
        publisher: "",
        location: everyone ? "HKLM\\…\\Run" : "HKCU\\…\\Run",
        scope: everyone ? "machine" : "user",
        enabled: true,
        canChange: true,
        disabledAt: null,
      });
      return `${scope}|${name}`;
    },
    remove_startup: ({ id }) => {
      startupList = startupList.filter((i) => i.id !== id);
    },
    services: () =>
      SERVICES.map(([name, display, status, start, group], i) => ({
        name,
        display,
        description: `${display} keeps a part of Windows working.`,
        status: serviceState[name] ?? status,
        startType: start,
        pid: (serviceState[name] ?? status) === "running" ? 1000 + i * 4 : 0,
        group,
        path: `C:\\Windows\\system32\\svchost.exe -k ${group || "LocalService"}`,
        account: "LocalSystem",
      })),
    service_action: ({ name, action }) => {
      serviceState[name] = action === "stop" ? "stopped" : "running";
    },
    usage_history: () => ({
      since: now0 - 9 * 86400e3,
      entries: procs
        .filter((p) => p.busy > 0.3 && p.s.path)
        .filter((p, i, all) => all.findIndex((q) => q.s.path === p.s.path) === i)
        .map((p) => ({
          key: p.s.path.toLowerCase(),
          name: p.s.description || p.s.name,
          path: p.s.path,
          cpuSeconds: p.busy * 3600 * 4,
          readBytes: p.busy * 2e9,
          writeBytes: p.busy * 6e8,
          netBytes: p.net * 20000,
          gpuSeconds: p.gpu * 600,
          lastSeen: Date.now() - Math.floor(p.busy * 1e6),
        })),
    }),
    reset_usage_history: () => null,
    alert_rules: () => alertRules,
    set_alert_rules: ({ rules }) => {
      alertRules = rules;
    },
    alert_log: () => [{ id: 1, time: Date.now() - 3600e3, rule: "process-cpu", kind: "processCpu", pid: 4242, started: 0, name: "rustc.exe", value: 92 }],
    set_window_visible: () => null,
    set_close_to_tray: () => null,
    get_autostart: () => false,
    set_autostart: () => null,
    write_text_file: ({ path, contents }) => console.info(`Would write ${contents.length} characters to ${path}`),
    user_sessions: () => [{ id: 1, user: "Alex", domain: "DESKTOP-EXAMPLE", state: "Active", station: "Console" }],
    connections: ({ pid }) => {
      const p = procs.find((x) => x.s.pid === pid);
      if (!p || !p.net) return [];
      return [
        { protocol: "TCP", local: "192.168.1.24:53122", remote: "142.250.185.78:443", state: "Established", pid },
        { protocol: "TCP", local: "192.168.1.24:53140", remote: "151.101.1.140:443", state: "Established", pid },
        { protocol: "UDP", local: "0.0.0.0:5353", remote: "", state: "", pid },
        { protocol: "TCPv6", local: "[::]:7680", remote: "", state: "Listening", pid },
      ];
    },
    relaunch_as_admin: () => {
      throw "Not available in the browser preview";
    },
    "plugin:window|is_maximized": () => false,
    "plugin:event|listen": () => nextCb++,
    "plugin:event|unlisten": () => null,
    "plugin:dialog|open": () => "C:\\Tools\\Everything\\Everything.exe",
    "plugin:dialog|save": ({ options }) => `C:\\Users\\Alex\\Documents\\${options?.defaultPath ?? "export.csv"}`,
    "plugin:opener|reveal_item_in_dir": () => null,
    "plugin:opener|open_path": () => null,
    "plugin:opener|open_url": () => null,
  };
  (window as any).__TAURI_MOCK_HANDLERS__ = handlers;
  (window as any).__TAURI_INTERNALS__ = {
    transformCallback: (cb: (e: unknown) => void) => {
      const id = nextCb++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (cmd: string, args: any) => {
      const handler = handlers[cmd];
      if (!handler) {
        if (cmd.startsWith("plugin:window|") || cmd.startsWith("plugin:webview|")) return null;
        throw new Error(`Not available in the browser preview: ${cmd}`);
      }
      return handler(args ?? {});
    },
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
  };
}
