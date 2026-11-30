//! The few native (ntdll) calls Tasq Studio makes, with the record layouts
//! they return. `NtQuerySystemInformation(SystemProcessInformation)` is how
//! Task Manager and Process Explorer read every process in one call: name,
//! parent, times, memory, I/O counters and each thread's state, without
//! opening a single process.
#![allow(non_snake_case, non_camel_case_types, clippy::upper_case_acronyms)]

use std::ffi::c_void;

pub type NTSTATUS = i32;
pub const STATUS_INFO_LENGTH_MISMATCH: NTSTATUS = 0xC000_0004_u32 as i32;
pub const STATUS_BUFFER_TOO_SMALL: NTSTATUS = 0xC000_0023_u32 as i32;

pub const SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION_CLASS: u32 = 8;
pub const SYSTEM_PROCESS_INFORMATION_CLASS: u32 = 5;
pub const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct UNICODE_STRING {
    pub Length: u16,
    pub MaximumLength: u16,
    pub Buffer: *const u16,
}

/// One process, as `SystemProcessInformation` returns it. Followed in memory
/// by `NumberOfThreads` [`SYSTEM_THREAD_INFORMATION`] records.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct SYSTEM_PROCESS_INFORMATION {
    pub NextEntryOffset: u32,
    pub NumberOfThreads: u32,
    pub WorkingSetPrivateSize: i64,
    pub HardFaultCount: u32,
    pub NumberOfThreadsHighWatermark: u32,
    pub CycleTime: u64,
    pub CreateTime: i64,
    pub UserTime: i64,
    pub KernelTime: i64,
    pub ImageName: UNICODE_STRING,
    pub BasePriority: i32,
    pub UniqueProcessId: usize,
    pub InheritedFromUniqueProcessId: usize,
    pub HandleCount: u32,
    pub SessionId: u32,
    pub UniqueProcessKey: usize,
    pub PeakVirtualSize: usize,
    pub VirtualSize: usize,
    pub PageFaultCount: u32,
    pub PeakWorkingSetSize: usize,
    pub WorkingSetSize: usize,
    pub QuotaPeakPagedPoolUsage: usize,
    pub QuotaPagedPoolUsage: usize,
    pub QuotaPeakNonPagedPoolUsage: usize,
    pub QuotaNonPagedPoolUsage: usize,
    pub PagefileUsage: usize,
    pub PeakPagefileUsage: usize,
    pub PrivatePageCount: usize,
    pub ReadOperationCount: i64,
    pub WriteOperationCount: i64,
    pub OtherOperationCount: i64,
    pub ReadTransferCount: i64,
    pub WriteTransferCount: i64,
    pub OtherTransferCount: i64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct CLIENT_ID {
    pub UniqueProcess: usize,
    pub UniqueThread: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct SYSTEM_THREAD_INFORMATION {
    pub KernelTime: i64,
    pub UserTime: i64,
    pub CreateTime: i64,
    pub WaitTime: u32,
    pub StartAddress: *const c_void,
    pub ClientId: CLIENT_ID,
    pub Priority: i32,
    pub BasePriority: i32,
    pub ContextSwitches: u32,
    pub ThreadState: u32,
    pub WaitReason: u32,
}

/// Thread state "Waiting", and the wait reason "Suspended".
pub const THREAD_STATE_WAITING: u32 = 5;
pub const WAIT_REASON_SUSPENDED: u32 = 5;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION {
    pub IdleTime: i64,
    pub KernelTime: i64,
    pub UserTime: i64,
    pub DpcTime: i64,
    pub InterruptTime: i64,
    pub InterruptCount: u32,
}

#[cfg(windows)]
#[link(name = "ntdll")]
extern "system" {
    pub fn NtQuerySystemInformation(class: u32, info: *mut c_void, len: u32, ret_len: *mut u32) -> NTSTATUS;
    pub fn NtQueryInformationProcess(
        process: isize,
        class: u32,
        info: *mut c_void,
        len: u32,
        ret_len: *mut u32,
    ) -> NTSTATUS;
    pub fn NtSuspendProcess(process: isize) -> NTSTATUS;
    pub fn NtResumeProcess(process: isize) -> NTSTATUS;
    pub fn RtlNtStatusToDosError(status: NTSTATUS) -> u32;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{offset_of, size_of};

    /// The layouts must match Windows' exactly (64-bit), or every number read is wrong.
    #[test]
    fn layouts_match_windows() {
        assert_eq!(offset_of!(SYSTEM_PROCESS_INFORMATION, ImageName), 56);
        assert_eq!(offset_of!(SYSTEM_PROCESS_INFORMATION, BasePriority), 72);
        assert_eq!(offset_of!(SYSTEM_PROCESS_INFORMATION, UniqueProcessId), 80);
        assert_eq!(offset_of!(SYSTEM_PROCESS_INFORMATION, HandleCount), 96);
        assert_eq!(offset_of!(SYSTEM_PROCESS_INFORMATION, WorkingSetSize), 144);
        assert_eq!(offset_of!(SYSTEM_PROCESS_INFORMATION, PagefileUsage), 184);
        assert_eq!(offset_of!(SYSTEM_PROCESS_INFORMATION, ReadTransferCount), 232);
        assert_eq!(size_of::<SYSTEM_PROCESS_INFORMATION>(), 256);
        assert_eq!(size_of::<SYSTEM_THREAD_INFORMATION>(), 80);
        assert_eq!(offset_of!(SYSTEM_THREAD_INFORMATION, ThreadState), 68);
        assert_eq!(size_of::<SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION>(), 48);
    }
}
