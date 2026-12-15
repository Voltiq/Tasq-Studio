//! Tasq Studio: the Tauri commands the interface calls, and start-up.

mod actions;
mod alerts;
mod conns;
mod etw;
mod gpu;
mod history;
mod i18n;
mod icons;
mod inspect;
mod net;
mod nt;
mod pdh;
mod perf;
mod procs;
mod sampler;
mod services;
mod signature;
mod startup;
mod system;
mod threads;
mod tray;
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
    history: Arc<parking_lot::Mutex<history::History>>,
    alerts: Arc<parking_lot::Mutex<alerts::Alerts>>,
    /// The window is on screen: alerts show in it rather than as Windows notifications.
    visible: Arc<std::sync::atomic::AtomicBool>,
    /// Closing the window hides it in the notification area instead.
    close_to_tray: std::sync::atomic::AtomicBool,
    tray: parking_lot::Mutex<Option<tauri::tray::TrayIcon>>,
}

/// The interface's language, for the tray menu and notifications.
#[tauri::command]
fn set_language(app: tauri::AppHandle, state: State<App>, language: String) {
    i18n::set(&language);
    if let Some(icon) = state.tray.lock().as_ref() {
        if let Ok(menu) = tray::menu(&app, &tray_labels()) {
            let _ = icon.set_menu(Some(menu));
        }
    }
}

fn tray_labels() -> tray::Labels {
    tray::Labels { show: i18n::tr("Show Tasq Studio", &[]), mini: i18n::tr("Mini mode", &[]), quit: i18n::tr("Quit", &[]) }
}

#[tauri::command]
fn set_close_to_tray(app: State<App>, on: bool) {
    app.close_to_tray.store(on, Ordering::Relaxed);
}

#[tauri::command]
fn get_autostart() -> bool {
    tray::autostart()
}

#[tauri::command]
fn set_autostart(on: bool) -> Result<(), String> {
    tray::set_autostart(on)
}

/// Writes an export the person chose a place for in the save dialog.
#[tauri::command]
async fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| e.to_string())
}

/// The window went out of sight (closed to the tray): only totals are sampled, alerts become notifications.
fn went_hidden(app: &tauri::AppHandle) {
    use tauri::Emitter;
    let state = app.state::<App>();
    state.visible.store(false, Ordering::Relaxed);
    state.shared.control.want_procs.store(false, Ordering::Relaxed);
    let _ = app.emit("window-visible", false);
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[tauri::command]
fn usage_history(app: State<App>) -> history::Usage {
    app.history.lock().usage()
}

#[tauri::command]
fn reset_usage_history(app: State<App>) {
    let mut h = app.history.lock();
    h.reset(now_ms());
    let _ = h.save();
}

fn rules_file() -> std::path::PathBuf {
    history::data_dir().join("alerts.json")
}

fn load_rules() -> Vec<alerts::Rule> {
    std::fs::read_to_string(rules_file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(alerts::default_rules)
}

#[tauri::command]
fn alert_rules(app: State<App>) -> Vec<alerts::Rule> {
    app.alerts.lock().rules.clone()
}

#[tauri::command]
fn set_alert_rules(app: State<App>, rules: Vec<alerts::Rule>) -> Result<(), String> {
    let _ = std::fs::create_dir_all(history::data_dir());
    std::fs::write(rules_file(), serde_json::to_vec_pretty(&rules).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    app.alerts.lock().rules = rules;
    Ok(())
}

#[tauri::command]
fn alert_log(app: State<App>) -> Vec<alerts::Event> {
    app.alerts.lock().log.clone()
}

#[tauri::command]
fn set_window_visible(app: State<App>, visible: bool) {
    app.visible.store(visible, Ordering::Relaxed);
}

/// A Windows notification, shown under the app's name (the installer registers its app ID).
fn notify(title: &str, body: &str) {
    #[cfg(windows)]
    {
        let _ = tauri_winrt_notification::Toast::new(history::APP_ID).title(title).text1(body).show();
    }
    #[cfg(not(windows))]
    let _ = (title, body);
}

fn alert_text(e: &alerts::Event) -> (String, String) {
    let pid = e.pid.to_string();
    let tr = i18n::tr;
    match e.kind.as_str() {
        "processCpu" => (tr("{0} is using a lot of CPU", &[&e.name]), tr("{0}% of all processors (PID {1})", &[&format!("{:.0}", e.value), &pid])),
        "processMemory" => (tr("{0} is using a lot of memory", &[&e.name]), tr("{0} GB (PID {1})", &[&format!("{:.1}", e.value), &pid])),
        "systemCpu" => (tr("The processor is very busy", &[]), tr("{0}% in use", &[&format!("{:.0}", e.value)])),
        _ => (tr("Memory is running low", &[]), tr("{0}% in use", &[&format!("{:.0}", e.value)])),
    }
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

/// Programs in the Start menu, to offer when adding a startup app.
#[tauri::command]
async fn startup_candidates() -> Vec<startup::Candidate> {
    startup::candidates()
}

/// A program or shortcut the user picked or dropped.
#[tauri::command]
async fn startup_program(path: String) -> Result<startup::Candidate, String> {
    startup::describe(&path)
}

#[tauri::command]
async fn add_startup(name: String, path: String, args: String, everyone: bool) -> Result<String, String> {
    startup::add(&name, &path, &args, everyone)
}

#[tauri::command]
async fn remove_startup(id: String) -> Result<(), String> {
    startup::remove(&id)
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

/// The modules (DLLs) a process has loaded. Off the main thread.
#[tauri::command]
async fn process_modules(pid: u32) -> Result<Vec<inspect::Module>, String> {
    inspect::modules(pid)
}

/// The threads of a process, with where each started. Off the main thread.
#[tauri::command]
async fn process_threads(pid: u32) -> Result<threads::Threads, String> {
    threads::threads(pid)
}

/// One thread's call stack, read while it is paused for a moment. Off the main thread.
#[tauri::command]
async fn thread_stack(pid: u32, tid: u32) -> Result<Vec<threads::Frame>, String> {
    threads::stack(pid, tid)
}

/// Who signed each of these files, as Windows verifies it. Off the main thread.
#[tauri::command]
async fn file_signatures(paths: Vec<String>) -> Result<Vec<signature::Signature>, String> {
    tauri::async_runtime::spawn_blocking(move || signature::check_all(&paths)).await.map_err(|e| e.to_string())
}

/// The handles a process holds, with what each points to. Off the main thread.
#[tauri::command]
async fn process_handles(pid: u32) -> Result<inspect::Handles, String> {
    inspect::handles(pid)
}

/// Closes one handle inside a process, once it has checked the handle still points where the list said.
#[tauri::command]
async fn close_handle(pid: u32, started: u64, value: u64, kind: String, name: String) -> Result<(), String> {
    inspect::close_handle(pid, started, value, &kind, &name)
}

/// Bumped by each search and by Stop; a search runs while the number is still its own.
static FIND_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Searches every process for a file, folder, key or DLL, streaming what it finds.
#[tauri::command]
async fn find_in_processes(query: String, on_event: Channel<inspect::FindEvent>) -> Result<(), String> {
    if inspect::find_needle(&query).chars().count() < 2 {
        return Err("Type at least two characters.".into());
    }
    let generation = FIND_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        inspect::find(
            &query,
            || FIND_GENERATION.load(Ordering::SeqCst) == generation,
            |e| {
                let _ = on_event.send(e);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_find() {
    FIND_GENERATION.fetch_add(1, Ordering::SeqCst);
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
    use tauri::Emitter;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    app.state::<App>().visible.store(true, Ordering::Relaxed);
    let _ = app.emit("window-visible", true);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    wait_for_previous();
    let shared = sampler::start();
    let history = Arc::new(parking_lot::Mutex::new(history::History::load(shared.machine.logical, now_ms())));
    let alerts = Arc::new(parking_lot::Mutex::new(alerts::Alerts::new(load_rules())));
    let visible = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let saved = history.clone();
    {
        let h = history.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(300));
            let mut h = h.lock();
            if h.dirty {
                let _ = h.save();
            }
        });
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| bring_to_front(app)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup({
            let (shared, history, alerts, visible) = (shared.clone(), history.clone(), alerts.clone(), visible.clone());
            move |app| {
                use tauri::Emitter;
                let handle = app.handle().clone();
                let icon = tray::build(app.handle(), &tray_labels(), bring_to_front).ok();
                *app.state::<App>().tray.lock() = icon.clone();
                let mut tick = 0u64;
                if std::env::args().any(|a| a == tray::HIDDEN_FLAG) {
                    // Started with Windows: wait in the notification area.
                    tray::hide_window(app.handle());
                    visible.store(false, Ordering::Relaxed);
                    shared.control.want_procs.store(false, Ordering::Relaxed);
                }
                // Usage history, alerts and the tray tooltip see every tick, shown or not.
                shared.observers.lock().push(Box::new(move |o: &sampler::Observation| {
                    tick += 1;
                    if tick % 2 == 0 {
                        if let Some(icon) = &icon {
                            let m = &o.system.memory;
                            let mem = if m.total > 0 { (m.total - m.available) as f64 / m.total as f64 * 100.0 } else { 0.0 };
                            let line = i18n::tr("CPU {0}% · Memory {1}%", &[&format!("{:.0}", o.system.cpu), &format!("{mem:.0}")]);
                            let _ = icon.set_tooltip(Some(format!("Tasq Studio\n{line}")));
                        }
                    }
                    history.lock().observe(o);
                    for e in alerts.lock().check(o) {
                        if visible.load(Ordering::Relaxed) {
                            let _ = handle.emit("alert", &e);
                        } else {
                            let (title, body) = alert_text(&e);
                            notify(&title, &body);
                        }
                    }
                }));
                Ok(())
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if app.state::<App>().close_to_tray.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                    went_hidden(app);
                }
            }
        })
        .manage(App { shared, icons: Default::default(), history: history.clone(), alerts, visible, close_to_tray: Default::default(), tray: Default::default() })
        .invoke_handler(tauri::generate_handler![
            subscribe,
            set_interval,
            set_view,
            sample_now,
            process_extra,
            process_modules,
            file_signatures,
            process_threads,
            thread_stack,
            process_handles,
            close_handle,
            find_in_processes,
            cancel_find,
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
            startup_candidates,
            startup_program,
            add_startup,
            remove_startup,
            services,
            service_action,
            user_sessions,
            usage_history,
            reset_usage_history,
            alert_rules,
            set_alert_rules,
            alert_log,
            set_window_visible,
            set_close_to_tray,
            get_autostart,
            set_autostart,
            write_text_file,
            set_language,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_, event| {
            if let tauri::RunEvent::Exit = event {
                // Windows keeps an event session running after its owner exits; stop it.
                etw::stop();
                let _ = saved.lock().save();
            }
        });
}
