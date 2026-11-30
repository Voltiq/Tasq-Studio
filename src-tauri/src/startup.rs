//! Startup apps: what Windows starts at sign-in from the registry's Run keys
//! and the Startup folders, and whether each is enabled. Enabling and
//! disabling works the way Task Manager and Settings do it: a flag under
//! `Explorer\StartupApproved`, so the entry itself is never deleted.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct StartupItem {
    /// "<source>|<value or file name>", to switch it later.
    pub id: String,
    pub name: String,
    pub command: String,
    pub path: String,
    pub publisher: String,
    pub location: String,
    pub scope: &'static str,
    pub enabled: bool,
    pub can_change: bool,
    /// When it was disabled (ms since 1970), if Windows recorded it.
    pub disabled_at: Option<u64>,
}

/// Where items come from, and where their on/off flag lives.
struct Source {
    id: &'static str,
    machine: bool,
    /// The Run key, or None for a Startup folder.
    run_key: Option<&'static str>,
    approved: &'static str,
    location: &'static str,
}

const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\";
const SOURCES: &[Source] = &[
    Source { id: "hkcu-run", machine: false, run_key: Some(r"Software\Microsoft\Windows\CurrentVersion\Run"), approved: "Run", location: r"HKCU\…\Run" },
    Source { id: "hklm-run", machine: true, run_key: Some(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run"), approved: "Run", location: r"HKLM\…\Run" },
    Source { id: "hklm-run32", machine: true, run_key: Some(r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run"), approved: "Run32", location: r"HKLM\…\Run (32-bit)" },
    Source { id: "user-folder", machine: false, run_key: None, approved: "StartupFolder", location: "Startup folder" },
    Source { id: "common-folder", machine: true, run_key: None, approved: "StartupFolder", location: "Startup folder (all users)" },
];

/// The program file in a command line: a quoted first part, or everything up to ".exe".
pub fn program_of(command: &str) -> String {
    let c = command.trim();
    if let Some(rest) = c.strip_prefix('"') {
        return rest.split('"').next().unwrap_or("").to_string();
    }
    let lower = c.to_lowercase();
    if let Some(i) = lower.find(".exe") {
        return c[..i + 4].to_string();
    }
    c.split_whitespace().next().unwrap_or("").to_string()
}

/// The StartupApproved flag: the first byte's low bit set means disabled; then the time it was disabled.
pub fn parse_approved(data: &[u8]) -> (bool, Option<u64>) {
    let Some(&first) = data.first() else { return (true, None) };
    let disabled = first & 1 == 1;
    let at = (disabled && data.len() >= 12)
        .then(|| i64::from_le_bytes(data[4..12].try_into().unwrap()))
        .filter(|&ft| ft > 0)
        .map(crate::procs::filetime_to_unix_ms);
    (!disabled, at)
}

/// Reads the target of a shell link (.lnk) from its LinkInfo's local base path, without COM.
pub fn lnk_target(data: &[u8]) -> Option<String> {
    let u32_at = |o: usize| data.get(o..o + 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()));
    let u16_at = |o: usize| data.get(o..o + 2).map(|b| u16::from_le_bytes(b.try_into().unwrap()));
    if u32_at(0)? != 0x4C {
        return None;
    }
    let flags = u32_at(0x14)?;
    let mut o = 0x4C;
    if flags & 0x01 != 0 {
        o += 2 + u16_at(o)? as usize; // HasLinkTargetIDList
    }
    if flags & 0x02 == 0 {
        return None; // No LinkInfo.
    }
    let info = o;
    let header = u32_at(info + 4)? as usize;
    let base = u32_at(info + 16)? as usize;
    if header >= 0x24 {
        // A Unicode local base path.
        let uoff = u32_at(info + 28)? as usize;
        if uoff > 0 {
            let mut s = Vec::new();
            let mut p = info + uoff;
            while let Some(c) = u16_at(p) {
                if c == 0 {
                    break;
                }
                s.push(c);
                p += 2;
            }
            return Some(String::from_utf16_lossy(&s));
        }
    }
    let start = info + base;
    let end = data[start..].iter().position(|&b| b == 0)? + start;
    Some(String::from_utf8_lossy(&data[start..end]).into_owned())
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::procs::wide;
    use windows_sys::Win32::System::Registry::*;

    pub struct Key(pub HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe { RegCloseKey(self.0) };
        }
    }

    pub fn open(root: HKEY, path: &str, access: u32) -> Option<Key> {
        let p = wide(path);
        let mut k: HKEY = std::ptr::null_mut();
        (unsafe { RegOpenKeyExW(root, p.as_ptr(), 0, access, &mut k) } == 0).then_some(Key(k))
    }

    /// Every value of a key: (name, type, data).
    pub fn values(k: &Key) -> Vec<(String, u32, Vec<u8>)> {
        let mut out = Vec::new();
        for i in 0.. {
            let mut name = vec![0u16; 16384];
            let mut nlen = name.len() as u32;
            let mut ty = 0u32;
            let mut data = vec![0u8; 8192];
            let mut dlen = data.len() as u32;
            let r = unsafe { RegEnumValueW(k.0, i, name.as_mut_ptr(), &mut nlen, std::ptr::null(), &mut ty, data.as_mut_ptr(), &mut dlen) };
            if r != 0 {
                break;
            }
            data.truncate(dlen as usize);
            out.push((String::from_utf16_lossy(&name[..nlen as usize]), ty, data));
        }
        out
    }

    pub fn string(data: &[u8]) -> String {
        let w: Vec<u16> = data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let end = w.iter().position(|&c| c == 0).unwrap_or(w.len());
        String::from_utf16_lossy(&w[..end])
    }

    pub fn expand(s: &str) -> String {
        use windows_sys::Win32::System::Environment::ExpandEnvironmentStringsW;
        let w = wide(s);
        let mut buf = vec![0u16; 4096];
        let n = unsafe { ExpandEnvironmentStringsW(w.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
        if n == 0 || n as usize > buf.len() {
            return s.to_string();
        }
        String::from_utf16_lossy(&buf[..n as usize - 1])
    }

    pub fn root(machine: bool) -> HKEY {
        if machine {
            HKEY_LOCAL_MACHINE
        } else {
            HKEY_CURRENT_USER
        }
    }

    pub fn approved(machine: bool, sub: &str, name: &str) -> (bool, Option<u64>) {
        let Some(k) = open(root(machine), &format!("{APPROVED}{sub}"), KEY_READ) else { return (true, None) };
        let n = wide(name);
        let mut data = vec![0u8; 64];
        let mut len = data.len() as u32;
        let mut ty = 0u32;
        if unsafe { RegQueryValueExW(k.0, n.as_ptr(), std::ptr::null(), &mut ty, data.as_mut_ptr(), &mut len) } != 0 {
            return (true, None);
        }
        parse_approved(&data[..len as usize])
    }

    pub fn set_approved(machine: bool, sub: &str, name: &str, enabled: bool) -> Result<(), String> {
        let p = wide(&format!("{APPROVED}{sub}"));
        let mut k: HKEY = std::ptr::null_mut();
        let r = unsafe {
            RegCreateKeyExW(root(machine), p.as_ptr(), 0, std::ptr::null(), REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, std::ptr::null(), &mut k, std::ptr::null_mut())
        };
        if r != 0 {
            return Err(if r == 5 { "Changing this one needs administrator rights.".into() } else { std::io::Error::from_raw_os_error(r as i32).to_string() });
        }
        let k = Key(k);
        let mut data = [0u8; 12];
        if enabled {
            data[0] = 2;
        } else {
            data[0] = 3;
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as i64 / 100).unwrap_or(0) + 116_444_736_000_000_000;
            data[4..12].copy_from_slice(&now.to_le_bytes());
        }
        let n = wide(name);
        let r = unsafe { RegSetValueExW(k.0, n.as_ptr(), 0, REG_BINARY, data.as_ptr(), data.len() as u32) };
        if r != 0 {
            return Err(std::io::Error::from_raw_os_error(r as i32).to_string());
        }
        Ok(())
    }
}

fn startup_folder(machine: bool) -> Option<std::path::PathBuf> {
    let base = std::env::var(if machine { "ProgramData" } else { "APPDATA" }).ok()?;
    Some(std::path::PathBuf::from(base).join(r"Microsoft\Windows\Start Menu\Programs\Startup"))
}

#[cfg(windows)]
pub fn list(elevated: bool) -> Vec<StartupItem> {
    use windows_sys::Win32::System::Registry::{KEY_READ, REG_EXPAND_SZ, REG_SZ};
    let mut versions = std::collections::HashMap::new();
    let mut publisher = |path: &str| -> String {
        if path.is_empty() {
            return String::new();
        }
        versions.entry(path.to_lowercase()).or_insert_with(|| crate::procs::version_strings(path).1).clone()
    };
    let mut out = Vec::new();
    for src in SOURCES {
        let can_change = !src.machine || elevated;
        if let Some(run) = src.run_key {
            let Some(k) = win::open(win::root(src.machine), run, KEY_READ) else { continue };
            for (name, ty, data) in win::values(&k) {
                if ty != REG_SZ && ty != REG_EXPAND_SZ {
                    continue;
                }
                let command = win::string(&data);
                let path = win::expand(&program_of(&command));
                let (enabled, disabled_at) = win::approved(src.machine, src.approved, &name);
                let (desc, _) = if path.is_empty() { Default::default() } else { crate::procs::version_strings(&path) };
                out.push(StartupItem {
                    id: format!("{}|{}", src.id, name),
                    name: if desc.is_empty() { name.clone() } else { desc },
                    publisher: publisher(&path),
                    command,
                    path,
                    location: src.location.into(),
                    scope: if src.machine { "machine" } else { "user" },
                    enabled,
                    can_change,
                    disabled_at,
                });
            }
        } else if let Some(dir) = startup_folder(src.machine) {
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            for e in entries.flatten() {
                let file = e.file_name().to_string_lossy().into_owned();
                if file.eq_ignore_ascii_case("desktop.ini") {
                    continue;
                }
                let full = e.path().to_string_lossy().into_owned();
                let target = if file.to_lowercase().ends_with(".lnk") {
                    std::fs::read(e.path()).ok().and_then(|d| lnk_target(&d)).unwrap_or_default()
                } else {
                    full.clone()
                };
                let (enabled, disabled_at) = win::approved(src.machine, src.approved, &file);
                let stem = std::path::Path::new(&file).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or(file.clone());
                out.push(StartupItem {
                    id: format!("{}|{}", src.id, file),
                    name: stem,
                    publisher: publisher(&target),
                    command: full,
                    path: target,
                    location: src.location.into(),
                    scope: if src.machine { "machine" } else { "user" },
                    enabled,
                    can_change,
                    disabled_at,
                });
            }
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

#[cfg(not(windows))]
pub fn list(_elevated: bool) -> Vec<StartupItem> {
    Vec::new()
}

#[cfg(windows)]
pub fn set_enabled(id: &str, enabled: bool) -> Result<(), String> {
    let (src_id, name) = id.split_once('|').ok_or("Unknown startup item")?;
    let src = SOURCES.iter().find(|s| s.id == src_id).ok_or("Unknown startup item")?;
    win::set_approved(src.machine, src.approved, name, enabled)
}

#[cfg(not(windows))]
pub fn set_enabled(_id: &str, _enabled: bool) -> Result<(), String> {
    Err("Only on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_in_commands() {
        assert_eq!(program_of(r#""C:\Program Files\App\app.exe" --min"#), r"C:\Program Files\App\app.exe");
        assert_eq!(program_of(r"C:\Program Files\App\app.exe /background"), r"C:\Program Files\App\app.exe");
        assert_eq!(program_of(r"%windir%\system32\SecurityHealthSystray.exe"), r"%windir%\system32\SecurityHealthSystray.exe");
        assert_eq!(program_of("rundll32 shell32.dll,Foo"), "rundll32");
    }

    #[test]
    fn approved_flags() {
        assert_eq!(parse_approved(&[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), (true, None));
        assert_eq!(parse_approved(&[6, 0, 0, 0]), (true, None));
        let mut d = vec![3, 0, 0, 0];
        d.extend_from_slice(&134_116_992_000_000_000i64.to_le_bytes());
        assert_eq!(parse_approved(&d), (false, Some(1_767_225_600_000)));
        assert_eq!(parse_approved(&[]), (true, None));
    }

    #[test]
    fn shortcut_targets() {
        // A minimal .lnk: header, no ID list, a LinkInfo with an ANSI local base path.
        let mut d = vec![0u8; 0x4C];
        d[0] = 0x4C;
        d[0x14] = 0x02;
        let path = b"C:\\Tools\\tool.exe\0";
        let mut info = vec![0u8; 0x1C];
        let size = 0x1C + path.len();
        info[0..4].copy_from_slice(&(size as u32).to_le_bytes());
        info[4..8].copy_from_slice(&0x1Cu32.to_le_bytes());
        info[16..20].copy_from_slice(&0x1Cu32.to_le_bytes());
        info.extend_from_slice(path);
        d.extend_from_slice(&info);
        assert_eq!(lnk_target(&d).as_deref(), Some(r"C:\Tools\tool.exe"));
        assert_eq!(lnk_target(b"nope"), None);
    }

    #[test]
    fn lists_without_failing() {
        let items = list(false);
        for i in &items {
            assert!(i.id.contains('|'));
            assert!(!i.name.is_empty());
        }
    }
}
