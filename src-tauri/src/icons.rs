//! Program icons as small PNG data URLs: the first icon in each executable,
//! drawn at the size asked for. A tiny PNG writer (stored deflate blocks)
//! keeps this free of image crates; a 32 × 32 icon is about 4 KB.

use std::collections::HashMap;

#[derive(Default)]
pub struct IconCache {
    found: HashMap<(String, i32), Option<String>>,
}

impl IconCache {
    pub fn get(&mut self, path: &str, size: i32) -> Option<String> {
        let key = (path.to_lowercase(), size);
        if let Some(v) = self.found.get(&key) {
            return v.clone();
        }
        let v = extract(path, size).map(|(w, h, rgba)| format!("data:image/png;base64,{}", base64(&png(w, h, &rgba))));
        self.found.insert(key, v.clone());
        v
    }
}

/// RGBA pixels of a file's first icon at `size` × `size`.
#[cfg(windows)]
fn extract(path: &str, size: i32) -> Option<(u32, u32, Vec<u8>)> {
    use windows_sys::Win32::Graphics::Gdi::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, PrivateExtractIconsW, HICON, ICONINFO};
    let w = crate::procs::wide(path);
    let mut icon: HICON = std::ptr::null_mut();
    let mut id = 0u32;
    let n = unsafe { PrivateExtractIconsW(w.as_ptr(), 0, size, size, &mut icon, &mut id, 1, 0) };
    if n == 0 || n == u32::MAX || icon.is_null() {
        return None;
    }
    let mut info: ICONINFO = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetIconInfo(icon, &mut info) } != 0;
    let result = (|| {
        if !ok || info.hbmColor.is_null() {
            return None;
        }
        let dc = unsafe { CreateCompatibleDC(std::ptr::null_mut()) };
        let read = |bmp: HBITMAP| -> Option<Vec<u8>> {
            let mut bi: BITMAPINFO = unsafe { std::mem::zeroed() };
            bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bi.bmiHeader.biWidth = size;
            bi.bmiHeader.biHeight = -size; // top-down
            bi.bmiHeader.biPlanes = 1;
            bi.bmiHeader.biBitCount = 32;
            bi.bmiHeader.biCompression = BI_RGB;
            let mut buf = vec![0u8; (size * size * 4) as usize];
            let lines = unsafe { GetDIBits(dc, bmp, 0, size as u32, buf.as_mut_ptr() as *mut _, &mut bi, DIB_RGB_COLORS) };
            (lines > 0).then_some(buf)
        };
        let color = read(info.hbmColor);
        let mask = if info.hbmMask.is_null() { None } else { read(info.hbmMask) };
        unsafe { DeleteDC(dc) };
        let mut px = color?;
        // BGRA → RGBA. Old icons have no alpha: take it from the mask.
        let has_alpha = px.chunks(4).any(|c| c[3] != 0);
        for (i, c) in px.chunks_mut(4).enumerate() {
            c.swap(0, 2);
            if !has_alpha {
                let transparent = mask.as_ref().map(|m| m[i * 4] != 0).unwrap_or(false);
                c[3] = if transparent { 0 } else { 255 };
            }
        }
        Some((size as u32, size as u32, px))
    })();
    unsafe {
        if !info.hbmColor.is_null() {
            DeleteObject(info.hbmColor as _);
        }
        if !info.hbmMask.is_null() {
            DeleteObject(info.hbmMask as _);
        }
        DestroyIcon(icon);
    }
    result
}

#[cfg(not(windows))]
fn extract(_path: &str, _size: i32) -> Option<(u32, u32, Vec<u8>)> {
    None
}

fn crc32(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (n, slot) in table.iter_mut().enumerate() {
        let mut c = n as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
        }
        *slot = c;
    }
    let mut c = 0xFFFF_FFFFu32;
    for &b in data {
        c = table[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    c ^ 0xFFFF_FFFF
}

fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &x in data {
        a = (a + x as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

/// An RGBA image as PNG, with the pixel data in uncompressed (stored) deflate blocks.
pub fn png(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    let mut raw = Vec::with_capacity((w * h * 4 + h) as usize);
    for row in rgba.chunks((w * 4) as usize) {
        raw.push(0); // filter: none
        raw.extend_from_slice(row);
    }
    let mut z = vec![0x78, 0x01];
    let mut chunks = raw.chunks(65535).peekable();
    while let Some(block) = chunks.next() {
        z.push(if chunks.peek().is_none() { 1 } else { 0 });
        let len = block.len() as u16;
        z.extend_from_slice(&len.to_le_bytes());
        z.extend_from_slice(&(!len).to_le_bytes());
        z.extend_from_slice(block);
    }
    z.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut chunk = |kind: &[u8; 4], data: &[u8]| {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let mut body = kind.to_vec();
        body.extend_from_slice(data);
        out.extend_from_slice(&body);
        out.extend_from_slice(&crc32(&body).to_be_bytes());
    };
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    chunk(b"IHDR", &ihdr);
    chunk(b"IDAT", &z);
    chunk(b"IEND", &[]);
    out
}

pub fn base64(data: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        s.push(A[(n >> 18) as usize & 63] as char);
        s.push(A[(n >> 12) as usize & 63] as char);
        s.push(if c.len() > 1 { A[(n >> 6) as usize & 63] as char } else { '=' });
        s.push(if c.len() > 2 { A[n as usize & 63] as char } else { '=' });
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksums_and_base64() {
        assert_eq!(crc32(b"IEND"), 0xAE42_6082);
        assert_eq!(adler32(b"Wikipedia"), 0x11E6_0398);
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
    }

    #[test]
    fn png_has_the_right_shape() {
        let p = png(2, 2, &[255u8; 16]);
        assert_eq!(&p[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(&p[12..16], b"IHDR");
        assert!(p.ends_with(&[0xAE, 0x42, 0x60, 0x82]));
    }

    #[cfg(windows)]
    #[test]
    fn notepad_has_an_icon() {
        let mut c = IconCache::default();
        let icon = c.get(r"C:\Windows\System32\notepad.exe", 32);
        // Notepad may be an app package on some installs; explorer always has an icon.
        let icon = icon.or_else(|| c.get(r"C:\Windows\explorer.exe", 32)).expect("an icon");
        assert!(icon.starts_with("data:image/png;base64,iVBORw0KGgo"));
        assert!(c.get(r"C:\no\such.exe", 16).is_none());
    }
}
