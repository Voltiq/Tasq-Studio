//! Signed-in users: one entry per Windows session that has a user.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UserSession {
    pub id: u32,
    pub user: String,
    pub domain: String,
    pub state: &'static str,
    pub station: String,
}

pub fn state_name(s: i32) -> &'static str {
    match s {
        0 => "Active",
        1 => "Connected",
        4 => "Disconnected",
        2 | 3 => "Connecting",
        _ => "Other",
    }
}

#[cfg(windows)]
pub fn list() -> Vec<UserSession> {
    use windows_sys::Win32::System::RemoteDesktop::*;
    let mut out = Vec::new();
    let mut info: *mut WTS_SESSION_INFOW = std::ptr::null_mut();
    let mut count = 0u32;
    unsafe {
        if WTSEnumerateSessionsW(std::ptr::null_mut(), 0, 1, &mut info, &mut count) == 0 {
            return out;
        }
        let text = |p: *const u16| {
            if p.is_null() {
                return String::new();
            }
            let mut n = 0;
            while *p.add(n) != 0 {
                n += 1;
            }
            String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
        };
        let query = |id: u32, class: WTS_INFO_CLASS| -> String {
            let mut buf: *mut u16 = std::ptr::null_mut();
            let mut len = 0u32;
            if WTSQuerySessionInformationW(std::ptr::null_mut(), id, class, &mut buf, &mut len) == 0 {
                return String::new();
            }
            let s = text(buf);
            WTSFreeMemory(buf as *mut _);
            s
        };
        for s in std::slice::from_raw_parts(info, count as usize) {
            let user = query(s.SessionId, WTSUserName);
            if user.is_empty() {
                continue;
            }
            out.push(UserSession {
                id: s.SessionId,
                domain: query(s.SessionId, WTSDomainName),
                user,
                state: state_name(s.State),
                station: text(s.pWinStationName),
            });
        }
        WTSFreeMemory(info as *mut _);
    }
    out
}

#[cfg(not(windows))]
pub fn list() -> Vec<UserSession> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    #[test]
    fn this_user_is_signed_in() {
        let me = std::env::var("USERNAME").unwrap_or_default();
        let list = super::list();
        assert!(list.iter().any(|s| s.user.eq_ignore_ascii_case(&me)), "{list:?}");
    }
}
