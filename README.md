# Tasq Studio

**See what your PC is doing, and take charge of it.** A fast task manager and system monitor for Windows,
built with Tauri 2, Rust and React.

[![CI](https://github.com/Voltiq/Tasq-Studio/actions/workflows/ci.yml/badge.svg)](https://github.com/Voltiq/Tasq-Studio/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Voltiq/Tasq-Studio)](https://github.com/Voltiq/Tasq-Studio/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

## Download

Get **`Tasq.Studio_<version>_x64-setup.exe`** from the [latest release](https://github.com/Voltiq/Tasq-Studio/releases/latest)
and double-click it. It installs for your account only (no administrator rights) and keeps itself up to
date.

Windows 10 or 11, 64-bit. The installer isn't code-signed yet, so the first time SmartScreen says "Windows
protected your PC": choose **More info › Run anyway**.

## What it does

- **Every process, live**: CPU, memory (private working set, as Task Manager counts it), disk, network and
  GPU per process, grouped into apps, background and Windows processes, as a full parent–child tree, or as a
  flat list. Busy cells are shaded; 25 columns to choose from; search with `Ctrl+F`.
- **Take charge**: end a task or a whole process tree, suspend and resume, efficiency mode, priority,
  processor affinity, open the file's location, run a new task (as administrator if you like). Each
  action checks the process's start time, so a reused PID is never hit; Windows' own processes ask twice.
- **Properties** of a process: its own CPU and memory graphs, command line, parent and children, user,
  threads, handles, memory breakdown, bytes read and written, and its network connections. Its
  **Modules** (every loaded DLL, with its verified publisher) and **Handles** (the files, keys, pipes and processes it
  holds open) are a tab away; a handle that keeps a file locked can be closed from there, after a warning.
  **Threads** shows what each thread is doing and its CPU; click one for its call stack.
- **Find in processes** (`Ctrl+Shift+F`): which app holds this file, folder, registry key or DLL? For when
  Windows says a file is open in another program.
- **Performance graphs** for CPU (overall or per logical processor), memory (with its composition), every
  physical disk, every network adapter and every GPU engine, over 1 minute, 5 minutes or an hour.
- **Startup apps**: add one from your installed apps or by dropping a program on the page, enable or
  disable it as Windows does, or remove it. **Services** (start, stop, restart),
  **users** and **app history** (CPU time, disk, network and GPU per program, kept across runs).
- **Alerts** when a process hogs the CPU or memory, or the system runs short: in the window, or as a Windows
  notification while Tasq Studio waits in the notification area.
- **Mini mode**, always on top, start with Windows, export to CSV or JSON, keyboard shortcuts for
  everything (`F1` lists them).
- **Speaks English, German, Spanish and French**, following Windows or your choice in Settings.

**Light on your PC.** One background thread reads every process with a single
`NtQuerySystemInformation` call per tick (about 2.6 ms for 300 processes), keeps what never changes after
the first look, and sends the window only what changed. The list draws only the rows on screen. With the
window hidden, only totals are sampled.

Nothing leaves your PC: Tasq Studio sends no process names or usage anywhere. The only network request is
the update check against this repository's releases.

### Network per process

Windows keeps no per-process network counters. Tasq Studio reads them from the kernel's network events, as
Task Manager does, and Windows only allows that **as administrator**: use the shield in the title bar to
restart elevated. Without it the Network column shows a dash; everything else works as a normal user.

## Build it yourself

You need [Node.js](https://nodejs.org) 20 or later, [Rust](https://rustup.rs) (stable, MSVC) and the
[Tauri prerequisites for Windows](https://v2.tauri.app/start/prerequisites/) (WebView2 and the C++ build tools).

```bash
npm install
npm run tauri dev
```

To work on the interface without the Rust side, run `npm run dev` and open http://localhost:1420: a mock
backend with an invented machine and moving process list loads when the page isn't running inside Tauri.

```bash
npm run installer
```

Builds a per-user NSIS installer at `release\Tasq Studio Setup <version>.exe` and prints its SHA-256.
Update files are signed with `%USERPROFILE%\.tauri\tasq-studio.key` when it exists; otherwise they're left
out.

Tests:

```bash
npm test                    # interface: tree building, the store, every string translated
cd src-tauri && cargo test  # Rust: record layouts, sampling, diffing, actions, parsers
```

A few checks run only when asked, for example how long one sample takes
(`cargo test --release sample_cost -- --ignored --nocapture`) or, as administrator, that network events
are counted (`cargo test --lib etw::tests::counts_traffic -- --ignored --nocapture`).

## Releasing

1. `node scripts/bump.mjs 1.2.3` sets the version in `package.json`, `src-tauri/Cargo.toml` and
   `src-tauri/tauri.conf.json` and refreshes `package-lock.json`. Add a section to [CHANGELOG.md](CHANGELOG.md):
   it becomes the release notes.
2. Commit, push `main`, then tag and push: `git tag v1.2.3 && git push origin v1.2.3`.
3. [The release workflow](.github/workflows/release.yml) builds the installer, signs the update files with the
   `TAURI_SIGNING_PRIVATE_KEY` secret, and publishes a GitHub release with `latest.json`, which installed
   copies check for updates.

## How it's put together

- `src-tauri/src/sampler.rs`: the sampler thread, CPU and rate maths, and the diffed ticks
- `src-tauri/src/nt.rs`, `procs.rs`: `NtQuerySystemInformation` records; path, user, description per process
- `src-tauri/src/system.rs`, `perf.rs`, `pdh.rs`: processors, memory, SMBIOS, disks and performance counters
- `src-tauri/src/gpu.rs`: GPU engines per process and adapter (PDH), adapter names (DXGI)
- `src-tauri/src/net.rs`, `etw.rs`, `conns.rs`: adapters, network per process (ETW), connections
- `src-tauri/src/actions.rs`: end, suspend, priority, affinity, efficiency mode, run
- `src-tauri/src/threads.rs`: a process's threads, and one thread's call stack
- `src-tauri/src/signature.rs`: who signed a file, as Windows verifies it
- `src-tauri/src/inspect.rs`: a process's modules and handles, with handle names read off the main thread
- `src-tauri/src/startup.rs`, `services.rs`, `users.rs`: the other pages
- `src-tauri/src/history.rs`, `alerts.rs`, `tray.rs`: app history, alerts, notification area
- `src/lib/store.ts`: applies each tick; `src/lib/processes.ts`: grouping, tree, search and sort
- `src/components/ProcessTable.tsx`, `DataTable.tsx`: the virtualized lists; `Graph.tsx`: canvas graphs
- `src/lib/i18n.ts`, `de.ts`, `es.ts`, `fr.ts`: translation; the English text is the key, and `npm test`
  checks that every string has one in each language (`node scripts/i18n-wrap.mjs --keys` lists them)

[ROADMAP.md](ROADMAP.md) has the details and measurements behind each milestone.

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
