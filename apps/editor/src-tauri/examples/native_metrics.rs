use serde_json::{Value, json};
use std::mem::size_of;
use windows_sys::Win32::{Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
    System::{Diagnostics::ToolHelp::*, ProcessStatus::*, Threading::*}};

pub fn memory(pid: u32) -> Option<Value> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid);
        if handle.is_null() { return None; }
        let mut counters = PROCESS_MEMORY_COUNTERS_EX::default(); counters.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
        let mut handles = 0;
        let valid = GetProcessMemoryInfo(handle, (&mut counters as *mut PROCESS_MEMORY_COUNTERS_EX).cast(), counters.cb) != 0;
        let handle_count = GetProcessHandleCount(handle, &mut handles) != 0;
        CloseHandle(handle);
        valid.then(|| json!({"pid":pid,"privateBytes":counters.PrivateUsage,"workingSet":counters.WorkingSetSize,
            "peakWorkingSet":counters.PeakWorkingSetSize,"handles":if handle_count { Some(handles) } else { None }}))
    }
}

pub fn tree(root: u32) -> Value {
    let mut rows = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE { return json!({"error":"process snapshot unavailable"}); }
        let mut entry = PROCESSENTRY32W::default(); entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut valid = Process32FirstW(snapshot, &mut entry);
        while valid != 0 {
            rows.push((entry.th32ProcessID, entry.th32ParentProcessID)); valid = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    let mut ids = vec![root];
    loop {
        let before = ids.len();
        for (pid, parent) in &rows { if ids.contains(parent) && !ids.contains(pid) { ids.push(*pid); } }
        if before == ids.len() { break; }
    }
    let children: Vec<_> = ids.into_iter().skip(1).filter_map(memory).collect();
    json!({"host":memory(root),"children":children})
}
