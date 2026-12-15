# Changelog

## 1.7.0 — 2026-12-15

See what each thread of an app is doing.

### Added
- **Threads** tab in a process's properties: every thread, with the name the app gave it, the function it
  started in, what it is doing (running, waiting for work, sleeping, waiting for another process…) and its
  CPU, read every two seconds. The busiest come first.
- Click a thread to see its **call stack**: the functions it is in right now, innermost first. Tasq Studio
  pauses the thread for the moment it takes to read the stack (a few milliseconds at most), then lets it
  go on. **Read again** reads it anew; **Copy stack** copies it as text. While a stack is open, the list
  keeps its order so the stack doesn't move.
- Functions are named from what each DLL exports, and only when the address really is in that function.
  Anything else shows as an offset into its DLL, such as `ntdll.dll+0x24D0E`. Nothing is downloaded.

## 1.6.0 — 2026-12-04

See who really made a module.

### Added
- **Signatures in the Modules tab**: each module shows whether Windows accepts its digital signature, and the
  name of whoever signed it. Until now the publisher was only what the file says about itself, which anyone
  can write.
- **Unverified** filter: the modules that aren't signed, were changed after signing, or are signed with a
  certificate Windows doesn't trust. Hover over a module to see which. Modules that .NET builds on your PC
  (`*.ni.dll`) are never signed, so they are listed there too.
- "Not by Microsoft" also lists modules that claim to be by Microsoft but are signed by someone else.

Nothing is sent or downloaded for these checks, so a certificate that was revoked recently isn't noticed.

## 1.5.0 — 2026-12-01

Free a locked file without ending the app.

### Added
- **Close handle**: on the Handles tab, or next to a file or key in Find in processes, close the one handle
  that keeps a file locked. A warning comes first, with Cancel as the default, because the app isn't told
  and may show an error, lose unsaved work or stop working.
- Before closing, Tasq Studio checks that the process is still the same one and that the handle still
  points to the same file or key; if not, it closes nothing and says why. Windows' own processes, unnamed
  handles and handles the app protected against closing are never closed.

### Fixed
- A dialog opened from another dialog is drawn on top of it, not inside it, and Escape closes only that one.

## 1.4.0 — 2026-12-01

Find out which app is holding a file.

### Added
- **Find in processes** (`Ctrl+Shift+F`, or the button on the Processes page): type part of a path or
  name, such as a document, a folder, a registry key or a DLL, and Tasq Studio searches the open files,
  keys and loaded modules of every process. Results appear as each process is read, grouped by app, with
  the matching part highlighted. **Show** takes you to the process; **End task** ends it, for when Windows
  says a file is open in another program. Close the dialog and open it again: your last search is still there.
- Without administrator rights the search says how many processes Windows kept closed to it, and offers a
  restart as administrator.

### Changed
- In a narrow window, the Processes page's Columns, Export, Find and Run buttons show just their icons.

## 1.3.0 — 2026-12-01

See what a process has loaded and what it holds open.

### Added
- **Modules** tab in a process's properties: every DLL it has loaded, with its description, publisher and
  size, the program itself first. **Not by Microsoft** narrows the list to add-ins from other companies
  (graphics drivers, hooks, antivirus); open a module's folder or copy its path.
- **Handles** tab: the files, folders, registry keys, events, pipes, other processes and threads it holds
  open, with paths as you know them (`C:\…`, `HKCU\…`, `\\.\pipe\…`). Filter by type with one click,
  search, and jump to a process it holds. Unnamed handles are hidden unless you ask for them.
- Without administrator rights, Windows keeps some processes closed; the tabs say so and offer a restart
  as administrator. Processes that Windows protects even from administrators say that instead.

### Changed
- The properties panel widens for the Modules and Handles lists, and narrows again for the Overview.

## 1.2.1 — 2026-12-01

Up-to-date building blocks under the hood; nothing changes in how you use Tasq Studio.

### Changed
- Updated the components Tasq Studio is built with: the Tauri framework, the icon set, the interface
  toolchain (Vite 8, TypeScript 7) and the parts behind notifications and background sampling.
- Icons come from the new major version of the icon set, so a few may look slightly different.
- Releases are now published with the current version of Tauri's release tooling. Updates install the
  same way as before.

## 1.2.0 — 2026-12-01

Tasq Studio now tells you when a new version is out, and moves a little more smoothly.

### Added
- **Update popup**, like the other Studio apps: when a new version is out, a dialog shows what's new and
  installs it with one click, with its download progress. Choose **Later**, or **Skip this version**.
  Tasq Studio checks a few seconds after it starts and every 6 hours while it runs, so it also finds updates
  while it waits in the notification area.
- Settings › Updates › **Ask when a new version is out**: turn it off for a quiet notice instead.

### Changed
- Subtle animations: pages fade in when you switch; icons respond on hover (the refresh arrow turns, the
  plus rotates); rows, cards and switches answer clicks; a status you just changed pops once; dropping a
  program on Startup apps shows a gently pulsing target. With "reduce motion" on in Windows, they stay still.

## 1.1.0 — 2026-12-01

Adding a program to startup now takes a click.

### Added
- **Add app** on the Startup apps page: pick from the apps installed in your Start menu (search as you
  type), or browse for any program or shortcut. Check its name, add options such as `--minimized` if you
  like, and choose whether it starts just for you or for everyone on the PC (as administrator).
- **Drop a program or shortcut** on the Startup apps page to add it.
- **Remove from startup** in an entry's menu: the program stays installed; a shortcut in a Startup folder goes
  to the Recycle Bin. Disabling an entry instead keeps it, as before.

### Changed
- More room between a program's icon and its name, in every list.

## 1.0.0 — 2026-11-30

Tasq Studio is open source under the MIT license, with a Windows installer and updates.

### Added
- **Updates**: Tasq Studio checks for a new version once a day and offers to install it; it installs on
  its own and starts again. Settings › Updates checks on demand. Updates are signed and checked before
  installing.
- **About** in Settings: the version, the project's page, and how long one sample of every process took.
- An installer for your account only (no administrator rights needed), with the Graphiq artwork.

Everything from 0.1 to 0.9 is in this first public release: a live, grouped and searchable process list
with tree view, actions and properties; performance graphs for CPU, memory, disks, network and GPU; GPU
and network per process; startup apps, services and users; app history and alerts; the notification area,
mini mode, export and keyboard shortcuts; English, German, Spanish and French.

## 0.9.0 — 2026-11-30

### Added
- **German, Spanish and French**: Tasq Studio follows Windows' language, or pick one in Settings ›
  Appearance › Language ("Restart now" applies it straight away). The words are the ones Windows' own Task
  Manager uses in each language (Task beenden, Finalizar tarea, Fin de tâche…); numbers, dates and units
  follow the language, French writes sizes in octets. The tray menu and tooltip, alert notifications and
  messages from Windows are translated too.
- `npm test` fails when an interface string has no translation, or a translation loses a placeholder.

## 0.8.0 — 2026-11-30

### Added
- **Notification area**: Tasq Studio's icon shows CPU and memory in its tooltip; click it to bring the
  window back, or use its menu for mini mode or to quit. **Close to the notification area** (Settings ›
  Window) keeps it running, with alerts and app history, when the window is closed.
- **Start with Windows**: starts hidden in the notification area when you sign in.
- **Mini mode** (`Ctrl+Shift+M`, or from the title bar or tray): a small always-on-top window with CPU,
  memory, disk, network and GPU graphs. `Esc` or a double-click goes back.
- **Always on top** for the full window.
- **Export** the process list as CSV for Excel or JSON (`Ctrl+E`), and the last hour of every performance
  graph as CSV.
- **Keyboard shortcuts** sheet (`F1` or `?`).

### Changed
- While the window is hidden, only the totals are sampled for the interface: the process list isn't sent
  at all until it's back.

## 0.7.0 — 2026-11-30

### Added
- **Columns**: choose which of 25 columns the process list shows and in what order (PID, image name,
  user, description, publisher, path, window title, threads, handles, priority, working set, commit size,
  CPU time, start time, architecture, elevation, session, GPU engine and memory…). Widths are remembered;
  double-click a column's edge to reset it.
- **App history**: CPU time, disk read and written, network and GPU time per program, added up from every
  sample while Tasq Studio runs (in the background too) and kept across runs, with the date counting began
  and a way to start again.
- **Alerts**: Tasq Studio says when a process uses more than a set share of CPU or amount of memory for a
  number of seconds, or when the whole processor or memory is under pressure. In the window it's a message
  with a button to the process; with the window hidden it's a Windows notification. Each alert fires once,
  and again only after the value has dropped back. Settings › Alerts sets the limits and lists recent alerts.

## 0.6.0 — 2026-11-30

### Added
- **Startup apps**: everything Windows starts at sign-in from the registry's Run keys (yours and every
  user's, 64- and 32-bit) and the Startup folders, with its publisher, where it's started from and its
  command. Enable or disable it as Settings and Task Manager do: the entry stays, only its switch changes.
  Shortcuts in the Startup folders are followed to their program.
- **Services**: every Windows service with its status, start type, PID, group and account; filter by
  running or stopped, search, start, stop and restart, go to its process, or open Windows' Services tool.
  The list refreshes while the page is open.
- **Users**: each signed-in user with what their processes use; open a user to see the processes, and
  double-click one to find it on the Processes page.

## 0.5.0 — 2026-11-30

### Added
- **Network per process**: data sent and received per second, from the kernel's network events (the
  `Microsoft-Windows-Kernel-Network` provider, as Task Manager and Resource Monitor use). Windows only allows
  this as administrator; otherwise the column shows a dash and its tooltip says why. The event session is
  stopped when Tasq Studio closes.
- **Connections** in a process's properties: its TCP and UDP connections and listening ports, IPv4 and
  IPv6, refreshed every few seconds (no administrator rights needed).

### Changed
- The Disk column says what it counts: reads and writes of files and devices, including reads served
  from the cache.

## 0.4.0 — 2026-11-30

### Added
- **GPU**: each process's use of its busiest GPU engine, which engine that is ("GPU 0 - 3D",
  "GPU 0 - Video Decode") and its dedicated GPU memory, from the same counters Task Manager reads.
- **GPU page** in Performance: the four busiest engine types with their own graphs, dedicated and shared
  memory in use, the adapter's name, memory sizes and driver version (from DXGI). Software renderers are
  left out.

## 0.3.0 — 2026-11-30

### Added
- **Performance page** with live graphs for every device, a sparkline for each in the list, and a 1 min,
  5 min or 1 h window (history is kept from the start, whatever page is open):
  - **CPU**: utilisation with kernel time, or one graph per logical processor; speed, processes, threads,
    handles, up time; base speed, sockets, cores, logical processors, caches, virtualisation.
  - **Memory**: usage graph and composition (in use, modified, standby, free); committed, cached, paged and
    non-paged pool; speed, slots and form factor from SMBIOS, hardware reserved.
  - **Disks**: active time and read/write rates per physical disk, response time, model, SSD/HDD/NVMe,
    capacity, system disk and page file.
  - **Network**: send and receive per connected adapter, link speed, IPv4/IPv6 and MAC addresses.
- Performance counters are read by their English names, so they work in every Windows language.

## 0.2.0 — 2026-11-30

### Added
- **Tree view**: every process under the one that started it. A child only counts if it started after its
  parent, so an orphan whose parent PID was reused isn't adopted. Collapsed branches show their totals.
- **App groups** open into all of their processes at one level, as Task Manager lists them.
- **Program icons**, read from each executable once and cached.
- **Properties** (`Enter` or double-click): the process's own CPU and memory graphs, file, command line,
  parent (click to go to it), the processes it started, user, session, start time, priority, threads,
  handles, memory breakdown, bytes read and written, architecture and elevation.
- **More actions** in the right-click menu: suspend and resume, efficiency mode (EcoQoS and low priority,
  as Task Manager does it), priority, processor affinity, open file location, copy details, search online.
- **Restart as administrator** from the title bar, to see and manage every process.

## 0.1.0 — 2026-11-30

The first build: a fast process list.

### Added
- **Every process, cheaply**: one background thread reads all processes with a single
  `NtQuerySystemInformation` call per tick (2.6 ms for about 300 processes, release build) and sends the
  interface only what changed: new processes in full, ended ones by PID, and the numbers that moved.
- **Processes page**: CPU (share of all processors), memory (private working set, as Task Manager shows),
  status (suspended, not responding, efficiency mode), grouped into Apps, Background processes and Windows
  processes; app groups sum their helper processes.
- **Fast with any number of processes**: the list only draws the rows on screen.
- **Search** by name, description, PID, path, user or window title (`Ctrl+F`); `-word` leaves out matches.
- **Sort** by any column (click again to reverse); busy cells are shaded.
- **End task** (`Del`) and **end process tree** (`Shift+Del`), with a confirmation that warns before
  ending a part of Windows. Each process is named by PID and start time, so a PID Windows reused is never hit.
- **Run new task** (`Ctrl+N`), optionally as administrator.
- **Refresh speed**: 0.5 s to 5 s, or paused (`Ctrl+P`); `F5` refreshes at once.
- Own title bar, Graphite (dark) and Porcelain (light) themes, four accent colours.
