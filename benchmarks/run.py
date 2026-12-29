"""Run the headless Windows LUT comparison and preserve measurements as JSON."""

import argparse
import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import subprocess
import sys

from report import write_docs

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "benchmarks/fixtures"
MANIFEST = ROOT / "packages/lut-core/Cargo.toml"
TARGET = ROOT / "work/lut-spec/target"
RESULT = ROOT / "benchmarks/results.json"


def run(argv, **kwargs):
    result = subprocess.run(
        argv, cwd=ROOT, text=True, encoding="utf-8", errors="replace",
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **kwargs,
    )
    if result.returncode:
        sys.stderr.write(result.stdout)
        result.check_returncode()
    return result.stdout.strip()


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def peak_working_set(pid):
    # Windows retains the process's peak in the kernel, so short spikes are
    # counted without sampling, while the child is still alive.
    class Counters(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD), ("faults", wintypes.DWORD),
            ("peak_working_set", ctypes.c_size_t), ("working_set", ctypes.c_size_t),
            ("quota_peak_paged", ctypes.c_size_t), ("quota_paged", ctypes.c_size_t),
            ("quota_peak_nonpaged", ctypes.c_size_t), ("quota_nonpaged", ctypes.c_size_t),
            ("pagefile", ctypes.c_size_t), ("peak_pagefile", ctypes.c_size_t),
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    get = kernel.K32GetProcessMemoryInfo
    get.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    get.restype = wintypes.BOOL
    handle = kernel.OpenProcess(0x0400 | 0x0010, False, pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        counters = Counters()
        counters.cb = ctypes.sizeof(counters)
        if not get(handle, ctypes.byref(counters), counters.cb):
            raise ctypes.WinError(ctypes.get_last_error())
        return counters.peak_working_set
    finally:
        kernel.CloseHandle(handle)


def measure(command, runs):
    with subprocess.Popen(command, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        try:
            ready = child.stdout.readline()
            if not ready:
                raise RuntimeError(f"No benchmark result from {command[0]}")
            sample = json.loads(ready)
            width, height = sample["width"], sample["height"]
            times = sample["milliseconds"]
            if len(times) != runs or any(t <= 0 or not math.isfinite(t) for t in times):
                raise RuntimeError("Missing or invalid timing samples")
            sample["peak_working_set_bytes"] = peak_working_set(child.pid)
            if not sample["peak_working_set_bytes"]:
                raise RuntimeError("Windows returned an empty working set")
            child.stdin.write(b"pixels\n")
            child.stdin.flush()
            child.stdin.close()
            count = 0
            checksum = hashlib.sha256()
            for block in iter(lambda: child.stdout.read(256 * 1024), b""):
                count += len(block)
                checksum.update(block)
            if child.wait() or count != width * height * 3:
                raise RuntimeError(f"Incomplete RGB output from {command[0]}")
            sample["output_bytes"] = count
            sample["output_sha256"] = checksum.hexdigest()
            return sample
        finally:
            if child.poll() is None:
                child.kill()


def environment():
    import winreg
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                        r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
        processor = winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    return {
        "system": platform.platform(),
        "machine": platform.machine(),
        "processor": processor,
        "logical_cpus": os.cpu_count(),
        "python": platform.python_version(),
        "node": run(["node", "--version"]),
        "rustc": run(["rustc", "--version", "--verbose"]),
        "cargo": run(["cargo", "--version"]),
        "git_head": run(["git", "rev-parse", "HEAD"]),
        "git_status": run(["git", "--no-optional-locks", "status", "--porcelain=v1",
                           "--untracked-files=normal", "--", "apps/editor/src/filmLook.ts", "packages/lut-core", "benchmarks"]),
    }


def provenance():
    paths = [
        ROOT / "apps/editor/src/filmLook.ts",
        ROOT / "packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm",
        ROOT / "package-lock.json",
        MANIFEST.with_suffix(".lock"),
        *MANIFEST.parent.glob("src/*.rs"),
        *MANIFEST.parent.glob("tests/*.rs"),
        *MANIFEST.parent.glob("examples/*.rs"),
        *FIXTURES.glob("*.mjs"),
        *FIXTURES.glob("*.json"),
        ROOT / "benchmarks/measure-ts.mjs",
        Path(__file__).resolve(),
    ]
    optional_helper = ROOT / "apps/editor/src-tauri/resources/native/native_helper.exe"
    if optional_helper.is_file():
        paths.append(optional_helper)
    return {path.relative_to(ROOT).as_posix(): digest(path) for path in sorted(paths)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--warmup", type=int, default=2)
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--report-only", action="store_true", help="regenerate docs from saved actual logs")
    args = parser.parse_args()
    if args.report_only:
        write_docs(ROOT, json.loads(RESULT.read_text(encoding="utf-8")))
        return
    if os.name != "nt":
        parser.error("this runner uses the Windows peak working-set metric")
    if args.warmup < 0 or args.runs < 1:
        parser.error("warmup must be nonnegative and runs positive")

    started = datetime.now(timezone.utc)
    settings = environment()
    fixture_log = run(["node", "--experimental-strip-types", str(FIXTURES / "generate.mjs")])
    print(fixture_log, flush=True)
    cargo = ["cargo", "test", "--locked", "--manifest-path", str(MANIFEST),
             "--target-dir", str(TARGET), "--", "--nocapture"]
    test_log = run(cargo)
    print(test_log, flush=True)
    build_log = run(["cargo", "build", "--release", "--locked", "--manifest-path", str(MANIFEST),
                     "--target-dir", str(TARGET), "--example", "measure"])
    print(build_log, flush=True)
    binary = TARGET / "release/examples/measure.exe"

    cases = []
    inputs = FIXTURES / "generated"
    for image_name in ("gradient-12mp.ppm", "gradient-24mp.ppm"):
        for size in (33, 65):
            image, cube = inputs / image_name, inputs / f"look-{size}.cube"
            print(f"Measuring {image.name} / {cube.name}", flush=True)
            params = [str(args.warmup), str(args.runs)]
            jobs = {
                "ts": ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning",
                       str(ROOT / "benchmarks/measure-ts.mjs"), str(image), str(cube), str(size), *params],
                "rust": [str(binary), str(image), str(cube), *params],
            }
            order = list(jobs)
            # Alternate engine order by case to reduce systematic warm-cache bias.
            if len(cases) % 2:
                order.reverse()
            samples = {name: measure(jobs[name], args.runs) for name in order}
            if any(samples["ts"][key] != samples["rust"][key] for key in (
                    "width", "height", "output_bytes", "output_sha256")):
                raise RuntimeError(f"TS and Rust produced different pixels in {image.name} / {cube.name}")
            cases.append({
                "image": image.name, "image_sha256": digest(image),
                "cube": cube.name, "cube_sha256": digest(cube), "size": size,
                "engine_order": order, **samples,
            })
    report = {
        "started_utc": started.isoformat(timespec="seconds"),
        "environment": settings, "warmup": args.warmup, "runs": args.runs,
        "hashes": provenance(), "rust_executable_sha256": digest(binary),
        "fixture_log": fixture_log, "test_log": test_log, "build_log": build_log,
        "cases": cases,
    }
    RESULT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_docs(ROOT, report)
    print(f"Saved {RESULT.relative_to(ROOT)} and docs", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
