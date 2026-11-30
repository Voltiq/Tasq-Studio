//! Tasq Studio: the Tauri commands the interface calls, and start-up.

mod actions;
mod conns;
mod etw;
mod gpu;
mod icons;
mod net;
mod nt;
mod pdh;
mod perf;
mod procs;
mod sampler;
mod services;
mod startup;
mod system;
mod users;
mod wins;

use sampler::{Shared, Tick};
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{Manager, State};

struct App {
    shared: Arc<Shared>,
    icons: parking_lot::Mutex<icons::IconCache>,
}

/// Icons of program files, as PNG data URLs (None where a file has none). Off the main thread.
#[tauri::command]
async fn program_icons(app: State<'_, App>, paths: Vec<String>, size: i32) -> Result<Vec<Option<String>>, ()> {
    let mut cache = app.icons.lock();
    Ok(paths.iter().map(|p| cache.get(p, size.clamp(16, 64))).collect())
}

/// Starts sending ticks to `on_tick` (replacing any earlier page), beginning with a full list.
#[tauri::command]
fn subscribe(app: State<App>, on_tick: Channel<Tick>) -> system::Machine {
    let shared = &app.shared;
    *shared.sink.lock() = Some(Box::new(move |t: Tick| on_tick.send(t).is_ok()));
    shared.control.force_full.store(true, Ordering::Relaxed);
    shared.control.sample_now();
    let mut m = shared.machine.clone();
    m.net_per_process = shared.net_per_process.load(Ordering::Relaxed);
    m
}

#[tauri::command]
async fn startup_items() -> Vec<startup::StartupItem> {
    startup::list(system::is_elevated())
}

#[tauri::command]
async fn set_startup_enabled(id: String, enabled: bool) -> Result<(), String> {
    startup::set_enabled(&id, enabled)
}

#[tauri::command]
async fn services() -> Result<Vec<services::Service>, String> {
    services::list()
}

/// "start", "stop" or "restart". Off the main thread: stopping can take seconds.
#[tauri::command]
async fn service_action(app: State<'_, App>, name: String, action: String) -> Result<(), String> {
    let r = match action.as_str() {
        "start" => services::start(&name),
        "stop" => services::stop(&name, false),
        "restart" => services::restart(&name),
        _ => Err("Unknown action".into()),
    };
    app.shared.control.sample_now();
    r
}

#[tauri::command]
async fn user_sessions() -> Vec<users::UserSession> {
    users::list()
}

/// Network connections and listening ports, of one process or all. Off the main thread.
#[tauri::command]
async fn connections(pid: Option<u32>) -> Vec<conns::Connection> {
    conns::list(pid)
}

/// Milliseconds between samples; 0 pauses.
#[tauri::command]
fn set_interval(app: State<App>, ms: u64) {
    let ms = if ms == 0 { 0 } else { ms.clamp(250, 60_000) };
    app.shared.control.interval_ms.store(ms, Ordering::Relaxed);
    app.shared.control.sample_now();
}

/// Whether the interface needs the process list (false while hidden, or on a page without processes).
#[tauri::command]
fn set_view(app: State<App>, processes: bool) {
    let c = &app.shared.control;
    let was = c.want_procs.swap(processes, Ordering::Relaxed);
    if processes && !was {
        c.force_full.store(true, Ordering::Relaxed);
        c.sample_now();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Hardware {
    disks: Vec<perf::DiskInfo>,
    nets: Vec<net::NetInfo>,
    gpus: Vec<gpu::GpuInfo>,
}

/// Disks, network adapters and GPUs as they are now (adapters come and go). Off the main thread.
#[tauri::command]
async fn hardware() -> Hardware {
    Hardware { disks: perf::disks(), nets: net::adapters(), gpus: gpu::adapters() }
}

#[tauri::command]
fn sample_now(app: State<App>) {
    app.shared.control.sample_now();
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Extra {
    command_line: Option<String>,
}

#[tauri::command]
fn process_extra(pid: u32) -> Extra {
    Extra { command_line: procs::command_line(pid) }
}

#[tauri::command]
fn end_process(app: State<App>, pid: u32, started: u64) -> Result<(), String> {
    #[cfg(windows)]
    {
        let r = actions::end(pid, started);
        app.shared.control.sample_now();
        r
    }
    #[cfg(not(windows))]
    {
        let _ = (app, pid, started);
        Err("Only on Windows".into())
    }
}

#[derive(Serialize)]
struct TreeResult {
    ended: usize,
    error: Option<String>,
}

#[tauri::command]
fn end_tree(app: State<App>, pid: u32, started: u64) -> TreeResult {
    // A fresh snapshot, so children started since the last tick are found too.
    let procs = procs::Snapshotter::default().take().unwrap_or_else(|_| app.shared.latest.lock().clone());
    #[cfg(windows)]
    let (ended, error) = actions::end_tree(&procs, pid, started);
    #[cfg(not(windows))]
    let (ended, error) = {
        let _ = (procs, pid, started);
        (0, None)
    };
    app.shared.control.sample_now();
    TreeResult { ended, error }
}

#[tauri::command]
fn tree_size(app: State<App>, pid: u32) -> usize {
    actions::tree(&app.shared.latest.lock(), pid).len()
}

#[tauri::command]
fn suspend_process(app: State<App>, pid: u32, started: u64, resume: bool) -> Result<(), String> {
    let r = actions::suspend(pid, started, resume);
    app.shared.control.sample_now();
    r
}

#[tauri::command]
fn set_priority(app: State<App>, pid: u32, started: u64, class: String) -> Result<(), String> {
    let r = actions::set_priority(pid, started, &class);
    app.shared.control.sample_now();
    r
}

#[tauri::command]
fn get_affinity(pid: u32, started: u64) -> Result<(u64, u64), String> {
    actions::affinity(pid, started)
}

#[tauri::command]
fn set_affinity(pid: u32, started: u64, mask: u64) -> Result<(), String> {
    actions::set_affinity(pid, started, mask)
}

#[tauri::command]
fn set_efficiency(app: State<App>, pid: u32, started: u64, on: bool) -> Result<(), String> {
    let r = actions::set_efficiency(pid, started, on);
    app.shared.control.sample_now();
    r
}

#[tauri::command]
fn run_task(command: String, admin: bool) -> Result<(), String> {
    actions::run(&command, admin)
}

/// Starts an elevated copy of Tasq Studio and closes this one once Windows agreed.
#[tauri::command]
fn relaunch_as_admin(app: tauri::AppHandle) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let line = format!("\"{}\" --after {}", exe.display(), std::process::id());
    actions::run(&line, true)?;
    app.exit(0);
    Ok(())
}

/// Started by `relaunch_as_admin`: waits for the old copy to close, so the single-instance
/// check doesn't hand this launch over to it.
fn wait_for_previous() {
    let args: Vec<String> = std::env::args().collect();
    let Some(pid) = args.iter().position(|a| a == "--after").and_then(|i| args.get(i + 1)).and_then(|p| p.parse::<u32>().ok()) else {
        return;
    };
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Threading::{WaitForSingleObject, PROCESS_SYNCHRONIZE};
        if let Some(h) = procs::open(pid, PROCESS_SYNCHRONIZE) {
            WaitForSingleObject(h.0, 10_000);
        }
    }
    #[cfg(not(windows))]
    let _ = pid;
}

fn bring_to_front(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    wait_for_previous();
    let shared = sampler::start();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| bring_to_front(app)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(App { shared, icons: Default::default() })
        .invoke_handler(tauri::generate_handler![
            subscribe,
            set_interval,
            set_view,
            sample_now,
            process_extra,
            end_process,
            end_tree,
            tree_size,
            suspend_process,
            set_priority,
            get_affinity,
            set_affinity,
            set_efficiency,
            run_task,
            relaunch_as_admin,
            program_icons,
            hardware,
            connections,
            startup_items,
            set_startup_enabled,
            services,
            service_action,
            user_sessions,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                // Windows keeps an event session running after its owner exits; stop it.
                etw::stop();
            }
        });
}
