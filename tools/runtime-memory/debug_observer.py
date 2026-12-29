"""Windows x64 identity audit for a newly launched headless process tree.

Debug events suspend the target until ContinueDebugEvent. Use a separate audit
pass, never treat these timings as passive performance/memory measurements.
The caller owns run admission; all evidence files are created exclusively.
"""
from contextlib import ExitStack
import argparse
import ctypes as c
from ctypes import wintypes as w
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time

if os.name != "nt" or c.sizeof(c.c_void_p) != 8:
    raise RuntimeError("Windows x64 is required")

k = c.WinDLL("kernel32", use_last_error=True)


def bind(name, result, *args):
    fn = getattr(k, name)
    fn.restype, fn.argtypes = result, args
    return fn


class ExceptionRecord(c.Structure):
    _fields_ = [("code", w.DWORD), ("flags", w.DWORD), ("record", c.c_void_p),
                ("address", c.c_void_p), ("count", w.DWORD), ("info", c.c_size_t * 15)]


class ExceptionInfo(c.Structure):
    _fields_ = [("record", ExceptionRecord), ("first", w.DWORD)]


class CreateInfo(c.Structure):
    _fields_ = [("file", w.HANDLE), ("process", w.HANDLE), ("thread", w.HANDLE),
                ("base", c.c_void_p), ("offset", w.DWORD), ("size", w.DWORD),
                ("local", c.c_void_p), ("start", c.c_void_p), ("image", c.c_void_p),
                ("unicode", w.WORD)]


class EventUnion(c.Union):
    _fields_ = [("create", CreateInfo), ("exception", ExceptionInfo),
                ("exitCode", w.DWORD), ("file", w.HANDLE)]


class Event(c.Structure):
    _fields_ = [("code", w.DWORD), ("pid", w.DWORD), ("tid", w.DWORD), ("u", EventUnion)]


class ProcessEntry(c.Structure):
    _fields_ = [("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD),
                ("heap", c.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
                ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
                ("exe", w.WCHAR * 260)]


wait_event = bind("WaitForDebugEvent", w.BOOL, c.POINTER(Event), w.DWORD)
continue_event = bind("ContinueDebugEvent", w.BOOL, w.DWORD, w.DWORD, w.DWORD)
duplicate = bind("DuplicateHandle", w.BOOL, w.HANDLE, w.HANDLE, w.HANDLE,
                 c.POINTER(w.HANDLE), w.DWORD, w.BOOL, w.DWORD)
current = bind("GetCurrentProcess", w.HANDLE)
close = bind("CloseHandle", w.BOOL, w.HANDLE)
wait = bind("WaitForSingleObject", w.DWORD, w.HANDLE, w.DWORD)
get_times = bind("GetProcessTimes", w.BOOL, w.HANDLE, *([c.POINTER(w.FILETIME)] * 4))
get_code = bind("GetExitCodeProcess", w.BOOL, w.HANDLE, c.POINTER(w.DWORD))
get_path = bind("QueryFullProcessImageNameW", w.BOOL, w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD))
terminate = bind("TerminateProcess", w.BOOL, w.HANDLE, w.UINT)
snapshot = bind("CreateToolhelp32Snapshot", w.HANDLE, w.DWORD, w.DWORD)
first = bind("Process32FirstW", w.BOOL, w.HANDLE, c.POINTER(ProcessEntry))
next_process = bind("Process32NextW", w.BOOL, w.HANDLE, c.POINTER(ProcessEntry))


def check(ok):
    if not ok:
        raise c.WinError(c.get_last_error())
    return ok


def times(handle):
    values = [w.FILETIME() for _ in range(4)]
    check(get_times(handle, *(c.byref(v) for v in values)))
    return [(v.dwHighDateTime << 32) | v.dwLowDateTime for v in values[:2]]


def parent_pid(pid):
    handle = snapshot(2, 0)
    if handle == c.c_void_p(-1).value:
        raise c.WinError(c.get_last_error())
    try:
        entry = ProcessEntry(size=c.sizeof(ProcessEntry))
        found = first(handle, c.byref(entry))
        while found:
            if entry.pid == pid:
                return entry.parent
            found = next_process(handle, c.byref(entry))
        raise RuntimeError(f"created PID absent from snapshot: {pid}")
    finally:
        check(close(handle))


def request_termination(handle):
    state = wait(handle, 0)
    if state == 0:
        return
    if state != 258:
        raise c.WinError(c.get_last_error())
    if not terminate(handle, 1):
        error = c.WinError(c.get_last_error())
        # Natural exit can win after WAIT_TIMEOUT. Only the same held handle proves it.
        if wait(handle, 0) != 0:
            raise error


def observe(command, cwd, output, timeout=30):
    """Audit a small fixture, or an externally admitted heavy command, without a shell."""
    if (not command or not Path(command[0]).is_absolute() or Path(command[0]).suffix.lower() != ".exe"
            or not math.isfinite(timeout) or timeout <= 0):
        raise ValueError("absolute .exe command and positive finite timeout required")
    output = Path(output)
    # The enclosing Run validates/creates the directory; never create or reuse logs here.
    active, records, errors, spans = {}, [], [], []
    event_count, proc, expired = 0, None, False
    with ExitStack() as files:
        summary = files.enter_context((output / "processes.json").open("x", encoding="utf-8"))
        events = files.enter_context((output / "events.jsonl").open("x", encoding="utf-8"))
        stdout = files.enter_context((output / "stdout.log").open("xb"))
        stderr = files.enter_context((output / "stderr.log").open("xb"))
        start = time.perf_counter()
        deadline = start + timeout
        try:
            # DEBUG_PROCESS includes descendants. No existing app is attached.
            proc = subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=stdout,
                                    stderr=stderr, close_fds=True, shell=False,
                                    creationflags=0x1 | subprocess.CREATE_NO_WINDOW)
            while active or not records:
                if time.perf_counter() >= deadline:
                    if expired:
                        raise TimeoutError("debug tree did not settle after termination")
                    expired = True
                    errors.append("audit timeout; requesting termination of owned process tree")
                    for handle, _ in active.values():
                        request_termination(handle)
                    if not active:
                        request_termination(int(proc._handle))
                    deadline = time.perf_counter() + 5
                event = Event()
                if not wait_event(c.byref(event), 50):
                    if c.get_last_error() == 121:  # ERROR_SEM_TIMEOUT
                        continue
                    raise c.WinError(c.get_last_error())
                received = time.perf_counter_ns()
                event_count += 1
                status, exiting, detail, event_error = 0x00010002, None, {}, None
                try:
                    if event.code == 3:  # CREATE_PROCESS_DEBUG_EVENT
                        info = event.u.create
                        try:
                            held = w.HANDLE()
                            # Retain identity beyond EXIT_PROCESS/Continue; never reopen a PID.
                            check(duplicate(current(), info.process, current(), c.byref(held),
                                            0x00101001, False, 0))  # sync/query-limited/terminate
                            record = {"pid": event.pid, "handleClosed": False, "waitSignaled": False}
                            active[event.pid] = (held.value, record)
                            records.append(record)
                            path, size = c.create_unicode_buffer(32768), w.DWORD(32768)
                            check(get_path(held.value, 0, path, c.byref(size)))
                            created, _ = times(held.value)
                            parent = parent_pid(event.pid)
                            record.update(parentPid=parent, imagePath=path.value,
                                          creationFileTime100ns=created,
                                          parentCreationFileTime100ns=active[parent][1].get("creationFileTime100ns") if parent in active else None,
                                          handleSource="CREATE_PROCESS_DEBUG_EVENT/DuplicateHandle")
                            detail = {"identity": dict(record)}
                            if expired:
                                request_termination(held.value)
                        finally:
                            if info.file:
                                try:
                                    check(close(info.file))
                                except OSError as error:
                                    errors.append(f"image-handle-close: {error}")
                    elif event.code == 5:  # EXIT_PROCESS_DEBUG_EVENT
                        exiting = active[event.pid]
                        exiting[1]["debugExitCode"] = event.u.exitCode
                    elif event.code == 6:  # LOAD_DLL_DEBUG_EVENT
                        if event.u.file:
                            check(close(event.u.file))
                    elif event.code == 1:
                        info = event.u.exception
                        record = active[event.pid][1]
                        initial = info.first and info.record.code == 0x80000003 and not record.get("initialBreakpointHandled")
                        if initial:
                            record["initialBreakpointHandled"] = True
                        else:
                            status = 0x80010001  # Let target handlers / normal crash handling run.
                        detail = {"exceptionCode": info.record.code, "firstChance": bool(info.first),
                                  "initialBreakpoint": bool(initial)}
                except BaseException as error:
                    errors.append(f"event-{event.code}: {type(error).__name__}: {error}")
                    event_error = error
                finally:
                    try:
                        check(continue_event(event.pid, event.tid, status))
                    except OSError as error:
                        errors.append(f"continue-event: {error}")
                        if event_error is None:
                            event_error = error
                spans.append(time.perf_counter_ns() - received)
                events.write(json.dumps({"eventCode": event.code, "pid": event.pid, "tid": event.tid,
                                         "handlingNs": spans[-1], **detail}) + "\n")
                if event_error is not None:
                    raise event_error
                if exiting:
                    handle, record = exiting
                    # A debug exit precedes final kernel shutdown. Wait only after continuing it.
                    if wait(handle, 3000) != 0:
                        raise RuntimeError("exit event without signaled held handle")
                    created, exited = times(handle)
                    code = w.DWORD()
                    check(get_code(handle, c.byref(code)))
                    if created != record["creationFileTime100ns"] or exited < created or not exited:
                        raise RuntimeError("held process identity changed or exit time missing")
                    record.update(waitSignaled=True, exitFileTime100ns=exited, exitCode=code.value)
                    check(close(handle))
                    record["handleClosed"] = True
                    del active[event.pid]
            proc.wait(timeout=3)
        except BaseException as error:
            errors.append(f"{type(error).__name__}: {error}")
            # Keep failures explicit. The dedicated debugger process must exit after a
            # fatal API failure; Windows' default kill-on-debugger-exit owns final cleanup.
            for handle, record in active.values():
                try:
                    request_termination(handle)
                except OSError as cleanup:
                    errors.append(f"cleanup-terminate: {cleanup}")
                finally:
                    try:
                        check(close(handle))
                        record["handleClosed"] = True
                    except OSError as cleanup:
                        errors.append(f"cleanup-handle-close: {cleanup}")
        finally:
            if proc is not None:
                try:
                    proc._handle.Close()
                except OSError as error:
                    errors.append(f"popen-handle-close: {error}")
            report = {"schema": 1, "status": "failed" if errors else "ok", "errors": errors,
                      "rootPid": proc.pid if proc else None, "rootExitCode": proc.returncode if proc else None,
                      "processes": records, "eventCount": event_count,
                      "eventHandlingNs": {"total": sum(spans), "max": max(spans, default=0)},
                      "elapsedMs": (time.perf_counter() - start) * 1000,
                      "mode": "debug-event-identity-audit", "passivePerformanceComparable": False,
                      "forcedSleep": False, "memoryMeasured": False}
            json.dump(report, summary, indent=2)
            summary.write("\n")
    return report


def _run_fixture(repo, run_id, fixture, timeout):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", run_id):
        raise ValueError("plain new run ID required")
    if fixture not in ("helper", "host", "crash", "timeout") or not 0 < timeout <= 30:
        raise ValueError("only fixed small fixtures with a timeout up to 30 seconds are allowed")
    if fixture == "host" and timeout < 15:
        raise ValueError("host audit needs at least 15 seconds for its I/O and cleanup deadlines")
    from run_guard import Run
    parent = repo / "work/features-20261108/runtime-memory/features-01/runs"
    run = Run(repo, "runtime-memory", parent / run_id, round_name="features-01")
    run.directory("artifacts")
    output = run.directory("artifacts/observer")
    command = [sys.executable, "-I", "-B", "-c"]
    if fixture in ("helper", "host"):
        fixture_output = run.directory("artifacts/fixture")
        command += [f"import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); "
                    f"from {fixture}_fixture import run; run(Path(sys.argv[2]), Path(sys.argv[3]))",
                    str(Path(__file__).resolve().parent), str(repo), str(fixture_output)]
    elif fixture == "crash":
        command += ["import ctypes; ctypes.windll.kernel32.SetErrorMode(3); ctypes.windll.kernel32.RaiseException(0xE0000042,0,0,None)"]
    else:
        command += ["import threading; threading.Event().wait()"]
    run.json("config.json", {"fixture": fixture, "timeout": timeout})
    return observe(command, repo, output, timeout)


def main(argv=None):
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("fixture", choices=("helper", "host", "crash", "timeout"))
    parser.add_argument("run_id", help="unused ID under runtime-memory/features-01/runs")
    parser.add_argument("--timeout", type=float, default=15)
    args = parser.parse_args(argv)
    repo = next(p for p in Path(__file__).resolve().parents if (p / "AGENTS.md").is_file()
                and (p / "tools/validation/run_guard.py").is_file())
    sys.path.insert(0, str(repo / "tools/validation"))
    result = _run_fixture(repo, args.run_id, args.fixture, args.timeout)
    code = result["rootExitCode"]
    print(json.dumps({"status": result["status"], "rootExitCode": code,
                      "processes": len(result["processes"])}))
    if result["status"] != "ok":
        return 1
    return int(code != 0 if args.fixture in ("helper", "host") else code in (None, 0))


if __name__ == "__main__":
    raise SystemExit(main())
