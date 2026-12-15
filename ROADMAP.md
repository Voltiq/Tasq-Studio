# Tasq Studio — Roadmap

A fast, Graphiq-styled task manager and system monitor for Windows, built with Tauri 2, Rust and React.
`[x]` = done, `[ ]` = to do. Work top to bottom: each milestone builds on the one before it.

**Ground rules for every milestone**

- **Cheap to leave open.** Everything is sampled in Rust on one background thread, with as few system calls
  as possible (one `NtQuerySystemInformation` call returns every process); the interface only gets what
  changed. Measure idle CPU and memory after each milestone and write the numbers down here.
- **Numbers must match Windows.** Memory is the private working set, as Task Manager shows; CPU is the share
  of all logical processors; each column says in its tooltip what it counts.
- **Never surprise.** Ending a process asks first (unless turned off), says what will be lost, and never
  touches a critical system process without a second warning.

---

## v0.1 — Foundation

### Backend (Rust)
- [x] Sampler thread: one `NtQuerySystemInformation(SystemProcessInformation)` call per tick gives every
      process with its threads, handles, times, memory and I/O counters
- [x] CPU % per process from kernel + user time deltas over all logical processors
- [x] Memory: private working set (Task Manager's "Memory" column), working set, commit (private bytes)
- [x] Static details looked up once per process (keyed by PID + start time, so a reused PID is a new process):
      full path, command line, user, description and publisher from the file's version info
- [x] **Diffed updates**: each tick sends only added processes, removed PIDs and the values that changed,
      as compact arrays; system totals ride along
- [x] Refresh speed: 0.5 s, 1 s, 2 s, 5 s, or paused; F5 samples once
- [x] End task (`TerminateProcess`), with a clear error when Windows refuses

### Frontend (React + Graphiq design system)
- [x] Own title bar (icon, name, minimise / maximise / close), Graphite (dark) and Porcelain (light) themes
- [x] Left navigation in the Graphiq look: Processes, Performance, … (later pages say they are coming)
- [x] Virtualized process list: only the rows on screen are in the DOM; 28 px rows; smooth with 1,000+ rows
- [x] Sortable columns (click, again to reverse), heat shading of busy cells like Task Manager
- [x] Search box (name, PID, path, description, user); `Ctrl+F` focuses it
- [x] Status bar: process count, CPU, memory, refresh speed
- [x] Browser mock backend (`npm run dev` → localhost:1420) with a believable, moving process list
- [x] Unit tests: delta maths, diffing, record parsing (`cargo test`); formatting and the store (`vitest`)

**Measured (v0.1, release build):** one sample of ~300 processes with their windows and efficiency
state takes **2.6 ms** on the sampler thread (`cargo test --release sample_cost -- --ignored --nocapture`),
under 0.3 % of one core at the default 1 s refresh.

## v0.2 — Process tree and actions
- [x] Tree view: children under their parent (start-time checked, so an orphan whose parent PID was reused
      is not adopted); expand / collapse, expand all; tree rows sum their children's CPU and memory
- [x] Grouping like Task Manager: Apps (a visible window), Background processes, Windows processes
- [x] Status: Suspended (every thread suspended), Not responding (hung window), Efficiency mode
- [x] Process icons from each executable, cached per path
- [x] Context menu: End task, End process tree, Suspend / Resume, Efficiency mode, Set priority, Set
      affinity (per logical processor), Open file location, Copy details, Properties
- [x] Properties panel: path, command line, user, start time and running time, parent, priority, threads,
      handles, memory breakdown, I/O totals, architecture, elevation
- [x] Ending protected Windows processes (csrss, wininit, smss, lsass, services…) needs a second confirmation
- [x] Run new task (`Ctrl+N`), optionally as administrator; "Restart as administrator" for full access

## v0.3 — Performance graphs
- [x] CPU: overall graph, one small graph per logical processor (toggle), speed, base speed, sockets / cores
      / logical processors, processes, threads, handles, up time, CPU name
- [x] Memory: in use, available, committed / limit, cached, paged / non-paged pool, composition bar
      (in use · modified · standby · free), memory speed and slots from SMBIOS
- [x] Disks: active time, read and write rates, response time per physical disk (PDH), model, SSD / HDD,
      capacity
- [x] Network: send / receive per adapter (`GetIfTable2`), link speed, adapter name and type, IPv4 / IPv6
      addresses
- [x] Canvas line graphs (HiDPI, theme-aware, no chart library), 60 s window; sidebar mini sparklines
- [x] Measured: idle CPU and memory of the app (release build, see v1.0)

## v0.4 — GPU
- [x] GPU engines per adapter from PDH `GPU Engine(*)\Utilization Percentage` (3D, Copy, Video Decode,
      Video Encode, Compute…), adapter names and dedicated memory from DXGI
- [x] Per-process GPU % (busiest engine) and GPU engine column, dedicated GPU memory per process
- [x] GPU page in Performance: utilisation per engine type, dedicated and shared memory graphs

## v0.5 — Disk and network per process
- [x] Per-process disk: read + write rate from the I/O counters (labelled honestly: files and devices)
- [x] Per-process network: ETW `Microsoft-Windows-Kernel-Network` session (as administrator); without
      admin the column explains why it's empty and offers to restart elevated
- [x] Network connections per process (TCP / UDP tables): local and remote address, state

## v0.6 — Startup apps, services, users
- [x] Startup apps: registry Run keys (user and machine, 32- and 64-bit) and Startup folders, with publisher,
      status from `StartupApproved`, enable / disable, open location
- [x] Services: name, description, status, start type, PID, group; start / stop / restart; open Services;
      filter running / stopped
- [x] Users: one row per signed-in session with its CPU, memory, disk and network; expand to its processes

## v0.7 — Columns, history and alerts
- [x] Column chooser: show / hide and reorder columns, widths remembered; Details-style extra columns
      (PID, threads, handles, session, priority, working set, commit, I/O reads / writes, start time…)
- [x] App history: CPU time, disk and network used per app, kept across runs (since a reset date)
- [x] Longer graph history: 1 min / 5 min / 1 h ranges
- [x] Resource-hog alerts: a process above X % CPU or Y GB memory for Z seconds, system memory above N %;
      in-app toast and Windows notification, with the process to jump to; alerts log

## v0.8 — Everyday use
- [x] Settings: theme, accent, refresh speed, units, default tab, confirmations, close to tray, start
      minimised, start with Windows
- [x] Tray icon with live CPU / memory tooltip; close to tray; left click restores
- [x] Always on top; mini mode (a small always-on-top window with CPU, memory, disk, network and GPU)
- [x] Keyboard shortcuts everywhere and a shortcut sheet (`?`)
- [x] Export the process list (CSV, JSON) and performance history (CSV)
- [x] Hidden or minimised: the interface stops getting process lists; only totals (and alerts) are sampled

## v0.9 — Languages
- [x] English, German, Spanish and French, following Windows or chosen in Settings; numbers and dates follow
- [x] `npm test` fails when a string has no translation

## v1.0 — Release
- [x] Public repository under Voltiq, MIT license
- [x] CI (tests, type check, release build) and a release workflow for `vX.Y.Z` tags: NSIS installer,
      signed update files and `latest.json`
- [x] Updates: daily quiet check at start, Settings › Updates on demand, signed, passive install, restart
- [x] README with download, features, building, releasing

**Measured (v1.0 release build, 10-core laptop, window open on the Processes page, 1 s refresh, 60 s):**

| Process | CPU (one core) | Private memory |
|---|---|---|
| tasq-studio (Rust sampler and commands) | 0.75 % | 14.5 MB |
| WebView2 renderer (the interface) | 0.78 % | 52.8 MB |
| WebView2 GPU, browser and utility processes | 0.45 % | 189 MB |
| **Total** | **2.0 % (0.2 % of the whole CPU)** | 256 MB |

Most of the memory is WebView2's own (its GPU process alone holds 129 MB); the app's own share is the Rust
process and the renderer. Hidden in the notification area, the interface gets no process list at all.

## v1.1 — Adding startup apps
- [x] Add app on the Startup apps page: installed apps from the Start menu (target and arguments read from
      each shortcut), or any program or shortcut; name, options, just me or everyone
- [x] Drop a program or shortcut on the page to add it
- [x] Remove an entry (Run value, or the Startup folder file to the Recycle Bin)
- [x] More space between icons and names

## v1.2 — Update popup and motion
- [x] A dialog when a new version is out: release notes, progress, Later, Skip this version, a setting
      for a quiet notice instead; checked at start and every 6 hours
- [x] Subtle animations on hover, click, page switches and drop; none with "reduce motion"

## v1.3 — Inside a process
- [x] Modules tab: every loaded DLL (64- and 32-bit), with description, publisher, size and load address;
      "Not by Microsoft" filter; open location, copy path
- [x] Handles tab: per-process handle list (`ProcessHandleInformation`), object type names
      (`ObjectTypesInformation`), names read by duplicating each handle: files as `C:\…` paths, keys as
      `HKLM` / `HKCU` / `HKU`, pipes as `\\.\pipe\…`, processes and threads linked to the process list
- [x] File names that can block forever (a pipe or folder with a waiting synchronous read) are read on
      worker threads with a 120 ms limit; a stuck worker is left behind, never the interface
- [x] Clear refusals: restart as administrator when that helps, "protected" when nothing can

**Measured (v1.3 release build, not elevated):** reading the modules and handles of all 130 processes that
Windows opens to a normal user takes 4.3 s in all; the slowest single process (1,700 handles, several
blocked pipes) takes 0.4 s, Explorer (7,500 handles) 0.17 s.

## v1.4 — Find in every process
- [x] Search every process's file and key handles and loaded modules for part of a path or name
      (`Ctrl+Shift+F`); results streamed as each process is read, grouped by app, match highlighted
- [x] Four processes read at a time, only `File` and `Key` handles named, no version info for modules;
      a newer search or Stop ends the old one; at most 2,000 results
- [x] Show the process, or end it, from the results; the last search is kept while the app runs
- [x] Says how many processes Windows kept closed without administrator rights

**Measured (v1.4 release build, not elevated, ~300 processes, 123 readable):** a whole search takes
0.9 s, whether it finds 130 results (`kernel32.dll`) or 1,756 (`hklm\software\microsoft`).

## v1.5 — Close a handle
- [x] Close one file, key or other named handle from the Handles tab or the Find results
      (`DuplicateHandle` with `DUPLICATE_CLOSE_SOURCE`)
- [x] A warning first, Cancel focused: the app isn't told and may fail the next time it uses the handle
- [x] Closes only what the list showed: same process (PID and start time), and the handle still has the
      same type and name; otherwise nothing is closed and the reason is given
- [x] Never closes handles of Windows' critical processes, of Tasq Studio itself, unnamed handles or
      handles protected against closing

**Tested:** a child process opens a file with no sharing; reading it fails. A wrong name, type or start
time is refused, the right one closes it, the file can then be read, and a second close says it is
already closed.

## v1.6 — Module signatures
- [x] Verified publisher of every module (`WinVerifyTrust`): the signature inside the file, or the Windows
      catalog that lists its hash
- [x] "Unverified" filter: unsigned, changed after signing, or signed with an untrusted certificate
- [x] Checked 40 files at a time on four threads while the tab is open; remembered until a file's size or
      time changes
- [x] Offline: no revocation lookups; a missing intermediate certificate gives no verdict, not a warning

**Measured (v1.6 release build, not elevated):** the largest process (416 modules) takes about 1 s the first
time and 3 ms after that; all 1,355 files loaded on the PC take 2.2 s. All got a verdict: 94 unsigned, mostly
.NET native images, and no false alarms.

## v1.7 — Threads and stacks
- [x] Threads tab: every thread from the process snapshot (state and wait reason in words, priority, start
      time), its start function (`ThreadQuerySetWin32StartAddress`) and description, CPU per thread from
      the time used between reads every 2 s
- [x] Call stack of one thread on request: paused with `SuspendThread`, context read (64-bit, or the
      32-bit context of a WOW64 app), walked with DbgHelp `StackWalk64`, resumed whatever happens
- [x] Addresses named from each DLL's export table on disk; on x64 the file's function table decides
      whether an address is inside the exported function, so an unexported function is never named after
      the export before it. No symbol files, nothing downloaded
- [x] A walk through code generated at run time (.NET, JavaScript) stops where it goes astray instead of
      listing values that can't be code
- [x] Refused, with the reason: kernel threads, Tasq Studio's own threads

**Measured (release build, not elevated):** the thread lists of all 265 processes (3,895 threads) take
1.7 s in all, 6 ms a process on average. Reading the stacks of a process busy on the CPU 520 times took
at most 23 ms a stack, and the process kept running.

## Later
- [ ] Remote machine monitoring
