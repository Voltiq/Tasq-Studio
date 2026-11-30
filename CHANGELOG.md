# Changelog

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
