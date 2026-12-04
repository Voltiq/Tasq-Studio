//! Who signed a file, as Windows itself verifies it (Authenticode). A file's
//! version info can claim any company; a valid signature can't be faked.
//!
//! Most of Windows' own files carry no signature inside: their hashes are
//! listed in signed catalogs instead, so both places are checked. Nothing is
//! fetched from the network, so a certificate revoked since is not noticed.

use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Valid,
    Unsigned,
    /// Signed, but Windows doesn't accept the signature; `problem` says why.
    Invalid,
    /// The file couldn't be read, or a certificate needed to check it isn't on this PC.
    Unknown,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub status: Status,
    /// The name on the certificate; only for a valid signature.
    pub publisher: String,
    /// Microsoft's own certificate: it signs under several names ("Microsoft Windows", "Windows Phone"…).
    pub microsoft: bool,
    pub problem: String,
}

impl Signature {
    fn new(status: Status) -> Self {
        Signature { status, publisher: String::new(), microsoft: false, problem: String::new() }
    }
}

/// The signatures of `paths`, in the same order, a few files at a time.
pub fn check_all(paths: &[String]) -> Vec<Signature> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let next = AtomicUsize::new(0);
    let out = parking_lot::Mutex::new(vec![Signature::new(Status::Unknown); paths.len()]);
    std::thread::scope(|s| {
        for _ in 0..paths.len().min(4) {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(path) = paths.get(i) else { break };
                let sig = check(path);
                out.lock()[i] = sig;
            });
        }
    });
    out.into_inner()
}

#[cfg(not(windows))]
pub fn check(_path: &str) -> Signature {
    Signature::new(Status::Unknown)
}

#[cfg(windows)]
pub use win::check;

#[cfg(windows)]
mod win {
    use super::*;
    use crate::procs::wide;
    use parking_lot::Mutex;
    use std::collections::HashMap;
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    use std::time::SystemTime;
    use windows_sys::core::GUID;
    use windows_sys::Win32::Foundation::{
        CERT_E_CHAINING, CERT_E_EXPIRED, CERT_E_REVOKED, HANDLE, INVALID_HANDLE_VALUE, TRUST_E_BAD_DIGEST, TRUST_E_EXPLICIT_DISTRUST, TRUST_E_NOSIGNATURE,
        TRUST_E_PROVIDER_UNKNOWN, TRUST_E_SUBJECT_FORM_UNKNOWN,
    };
    use windows_sys::Win32::Security::Cryptography::Catalog::{
        CryptCATAdminAcquireContext2, CryptCATAdminCalcHashFromFileHandle2, CryptCATAdminEnumCatalogFromHash, CryptCATAdminReleaseCatalogContext,
        CryptCATAdminReleaseContext, CryptCATCatalogInfoFromContext, CATALOG_INFO,
    };
    use windows_sys::Win32::Security::Cryptography::{szOID_ORGANIZATION_NAME, CertGetNameStringW, CERT_NAME_ATTR_TYPE, CERT_NAME_SIMPLE_DISPLAY_TYPE};
    use windows_sys::Win32::Security::WinTrust::*;

    /// Where Windows keeps the catalogs of its own files and of drivers.
    const DRIVER_ACTION_VERIFY: GUID = GUID::from_u128(0xf750e6c3_38ee_11d1_85e5_00c04fc295ee);

    /// Checked files by path, good for as long as the file's size and time stay the same.
    type Cache = Mutex<HashMap<String, (SystemTime, u64, Signature)>>;

    /// The certificate's name and the organization it was issued to.
    type Signer = (String, String);

    fn cache() -> &'static Cache {
        static C: OnceLock<Cache> = OnceLock::new();
        C.get_or_init(Default::default)
    }

    pub fn check(path: &str) -> Signature {
        // Windows names a few modules by device instead of drive letter.
        let open = if path.starts_with(r"\Device\") { format!(r"\\?\GLOBALROOT{path}") } else { path.to_string() };
        let Ok(file) = std::fs::File::open(&open) else { return Signature::new(Status::Unknown) };
        let Some((time, size)) = file.metadata().ok().and_then(|m| Some((m.modified().ok()?, m.len()))) else {
            return Signature::new(Status::Unknown);
        };
        let key = path.to_lowercase();
        if let Some((t, s, sig)) = cache().lock().get(&key) {
            if (*t, *s) == (time, size) {
                return sig.clone();
            }
        }
        let h = file.as_raw_handle() as HANDLE;
        let name = wide(&open);
        let mut result = embedded(h, &name);
        if result.0 != 0 {
            // A catalog lists the file's exact contents, so a valid one settles it whatever is wrong inside the file.
            if let Some(r) = catalog(h, &name, "SHA256").or_else(|| catalog(h, &name, "SHA1")) {
                if r.0 == 0 || unsigned(result.0) {
                    result = r;
                }
            }
        }
        let sig = describe(result.0, result.1);
        if sig.status != Status::Unknown {
            cache().lock().insert(key, (time, size, sig.clone()));
        }
        sig
    }

    fn unsigned(code: i32) -> bool {
        matches!(code, TRUST_E_NOSIGNATURE | TRUST_E_SUBJECT_FORM_UNKNOWN | TRUST_E_PROVIDER_UNKNOWN)
    }

    fn describe(code: i32, (publisher, organization): Signer) -> Signature {
        let problem = match code {
            0 => return Signature { status: Status::Valid, publisher, microsoft: organization == "Microsoft Corporation", problem: String::new() },
            c if unsigned(c) => return Signature::new(Status::Unsigned),
            // A certificate in between isn't on this PC, and nothing is downloaded: no verdict either way.
            CERT_E_CHAINING => return Signature::new(Status::Unknown),
            TRUST_E_BAD_DIGEST => "The file was changed after it was signed.",
            CERT_E_EXPIRED => "The signature has expired.",
            CERT_E_REVOKED | TRUST_E_EXPLICIT_DISTRUST => "The certificate it was signed with is blocked.",
            _ => "Windows doesn't trust the certificate it was signed with.",
        };
        Signature { problem: problem.into(), ..Signature::new(Status::Invalid) }
    }

    /// Asks Windows about one signature: its verdict, and who signed.
    fn verify(choice: u32, subject: WINTRUST_DATA_0) -> (i32, Signer) {
        let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        unsafe {
            let mut data: WINTRUST_DATA = std::mem::zeroed();
            data.cbStruct = size_of::<WINTRUST_DATA>() as u32;
            data.dwUIChoice = WTD_UI_NONE;
            data.fdwRevocationChecks = WTD_REVOKE_NONE;
            data.dwUnionChoice = choice;
            data.Anonymous = subject;
            data.dwStateAction = WTD_STATEACTION_VERIFY;
            data.dwProvFlags = WTD_REVOCATION_CHECK_NONE | WTD_CACHE_ONLY_URL_RETRIEVAL;
            let code = WinVerifyTrust(INVALID_HANDLE_VALUE, &mut action, &mut data as *mut _ as *mut _);
            let publisher = if code == 0 { signer(data.hWVTStateData) } else { Signer::default() };
            data.dwStateAction = WTD_STATEACTION_CLOSE;
            WinVerifyTrust(INVALID_HANDLE_VALUE, &mut action, &mut data as *mut _ as *mut _);
            (code, publisher)
        }
    }

    /// The name on the certificate that signed, from a verification still open.
    unsafe fn signer(state: HANDLE) -> Signer {
        let prov = WTHelperProvDataFromStateData(state);
        if prov.is_null() {
            return Signer::default();
        }
        let s = WTHelperGetProvSignerFromChain(prov, 0, 0, 0);
        if s.is_null() {
            return Signer::default();
        }
        let cert = WTHelperGetProvCertFromChain(s, 0);
        if cert.is_null() {
            return Signer::default();
        }
        let name = |kind, oid: *const u8| {
            let mut buf = [0u16; 256];
            let n = CertGetNameStringW((*cert).pCert, kind, 0, oid as *const _, buf.as_mut_ptr(), buf.len() as u32);
            String::from_utf16_lossy(&buf[..(n as usize).saturating_sub(1)])
        };
        (name(CERT_NAME_SIMPLE_DISPLAY_TYPE, std::ptr::null()), name(CERT_NAME_ATTR_TYPE, szOID_ORGANIZATION_NAME))
    }

    /// The signature inside the file.
    fn embedded(file: HANDLE, path: &[u16]) -> (i32, Signer) {
        let mut info = WINTRUST_FILE_INFO {
            cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
            pcwszFilePath: path.as_ptr(),
            hFile: file,
            pgKnownSubject: std::ptr::null_mut(),
        };
        verify(WTD_CHOICE_FILE, WINTRUST_DATA_0 { pFile: &mut info })
    }

    /// The signature of a catalog that lists the file's hash, if one does; a valid one when there are several.
    fn catalog(file: HANDLE, path: &[u16], algorithm: &str) -> Option<(i32, Signer)> {
        let algorithm = wide(algorithm);
        unsafe {
            let mut admin = 0isize;
            if CryptCATAdminAcquireContext2(&mut admin, &DRIVER_ACTION_VERIFY, algorithm.as_ptr(), std::ptr::null(), 0) == 0 {
                return None;
            }
            let mut hash = [0u8; 64];
            let mut len = hash.len() as u32;
            let mut found = None;
            if CryptCATAdminCalcHashFromFileHandle2(admin, file, &mut len, hash.as_mut_ptr(), 0) != 0 {
                // Files are listed in a catalog by their hash in hex.
                let tag = wide(&hash[..len as usize].iter().map(|b| format!("{b:02X}")).collect::<String>());
                // Each call releases the catalog before it and returns the next one.
                let mut cat = CryptCATAdminEnumCatalogFromHash(admin, hash.as_ptr(), len, 0, std::ptr::null_mut());
                while cat != 0 {
                    let mut info = CATALOG_INFO { cbStruct: size_of::<CATALOG_INFO>() as u32, wszCatalogFile: [0; 260] };
                    if CryptCATCatalogInfoFromContext(cat, &mut info, 0) != 0 {
                        let mut member: WINTRUST_CATALOG_INFO = std::mem::zeroed();
                        member.cbStruct = size_of::<WINTRUST_CATALOG_INFO>() as u32;
                        member.pcwszCatalogFilePath = info.wszCatalogFile.as_ptr();
                        member.pcwszMemberTag = tag.as_ptr();
                        member.pcwszMemberFilePath = path.as_ptr();
                        member.hMemberFile = file;
                        member.pbCalculatedFileHash = hash.as_mut_ptr();
                        member.cbCalculatedFileHash = len;
                        member.hCatAdmin = admin;
                        let r = verify(WTD_CHOICE_CATALOG, WINTRUST_DATA_0 { pCatalog: &mut member });
                        let valid = r.0 == 0;
                        found = Some(r);
                        if valid {
                            CryptCATAdminReleaseCatalogContext(admin, cat, 0);
                            break;
                        }
                    }
                    let mut previous = cat;
                    cat = CryptCATAdminEnumCatalogFromHash(admin, hash.as_ptr(), len, 0, &mut previous);
                }
            }
            CryptCATAdminReleaseContext(admin, 0);
            found
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn system32(name: &str) -> String {
        format!(r"{}\System32\{name}", std::env::var("SystemRoot").unwrap())
    }

    #[test]
    fn windows_files_are_signed_by_microsoft() {
        // ntdll.dll carries its signature; cmd.exe is listed in a catalog.
        for name in ["ntdll.dll", "cmd.exe"] {
            let s = check(&system32(name));
            assert_eq!(s.status, Status::Valid, "{name}: {s:?}");
            assert!(s.microsoft && s.publisher.starts_with("Microsoft"), "{name}: {s:?}");
        }
    }

    #[test]
    fn unsigned_changed_and_missing_files() {
        let me = std::env::current_exe().unwrap();
        assert_eq!(check(&me.to_string_lossy()).status, Status::Unsigned);
        assert_eq!(check(r"C:\no\such\file.dll").status, Status::Unknown);

        let copy = std::env::temp_dir().join(format!("tasq-signature-{}.dll", std::process::id()));
        let mut bytes = std::fs::read(system32("ntdll.dll")).unwrap();
        std::fs::write(&copy, &bytes).unwrap();
        let path = copy.to_string_lossy().to_string();
        assert_eq!(check(&path).status, Status::Valid);
        // One changed byte and a newer time: the remembered answer must not be used.
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0xff;
        std::fs::write(&copy, &bytes).unwrap();
        let f = std::fs::File::options().write(true).open(&copy).unwrap();
        f.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(5)).unwrap();
        drop(f);
        let changed = check(&path);
        let _ = std::fs::remove_file(&copy);
        assert_eq!(changed.status, Status::Invalid, "{changed:?}");
        assert_eq!(changed.problem, "The file was changed after it was signed.");
        assert!(changed.publisher.is_empty());
    }

    /// Every module of every readable process. `cargo test --release signature_survey -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn signature_survey() {
        let mut paths = std::collections::BTreeSet::new();
        let mut biggest = (0, Vec::new());
        for p in crate::procs::Snapshotter::default().take().unwrap() {
            let mods: Vec<String> = crate::inspect::modules_of(p.pid, false).unwrap_or_default().into_iter().map(|m| m.path).collect();
            if mods.len() > biggest.0 {
                biggest = (mods.len(), mods.clone());
            }
            paths.extend(mods);
        }
        let t = std::time::Instant::now();
        check_all(&biggest.1);
        println!("largest process: {} modules in {} ms", biggest.0, t.elapsed().as_millis());
        let t = std::time::Instant::now();
        check_all(&biggest.1);
        println!("again, remembered: {} ms", t.elapsed().as_millis());
        let paths: Vec<String> = paths.into_iter().collect();
        let t = std::time::Instant::now();
        let sigs = check_all(&paths);
        println!("{} files in {} ms", paths.len(), t.elapsed().as_millis());
        let mut counts = std::collections::BTreeMap::<String, usize>::new();
        for (p, s) in paths.iter().zip(&sigs) {
            *counts.entry(format!("{:?} {}{}", s.status, s.publisher, s.problem)).or_default() += 1;
            if matches!(s.status, Status::Invalid | Status::Unknown) {
                println!("  {:?} {} {p}", s.status, s.problem);
            }
        }
        println!("{counts:#?}");
    }
}
