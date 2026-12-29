"""Small real IPC/save/cancel audit using the pinned, already built MockRuntime host."""
import json
from pathlib import Path
import struct
import subprocess
from queue import Empty, Queue
from threading import Thread
import time
from helper_fixture import HELPER_SHA, frames, kill_and_wait, plain_path, png, require_sha, sha

HOST_SHA = "dd59d1e6690e50b93e377389fa624a9d62e912a6027cfeaf5826e8c4b9a63518"


def wire(header, data=b""):
    header = json.dumps(header, separators=(",", ":")).encode()
    return struct.pack("<II", len(header), len(data)) + header + data


def read_frame(stream):
    def exact(size):
        data = bytearray()
        while len(data) < size:
            part = stream.read(size - len(data))
            if not part:
                raise EOFError("host response truncated")
            data.extend(part)
        return bytes(data)
    prefix = exact(8)
    header, payload = struct.unpack("<II", prefix)
    if not 0 < header <= 262144 or payload > 100000:
        raise ValueError("host response frame exceeds fixture limits")
    return json.loads(exact(header)), exact(payload)


def bounded_exchange(host, action, timeout=8):
    completed = Queue(1)

    def exchange():
        try:
            completed.put((True, action()))
        except BaseException as error:
            completed.put((False, error))

    # The host owns the other pipe ends. Never wait on its reads from this thread.
    worker = Thread(target=exchange, daemon=True)
    failure = None
    try:
        worker.start()
        try:
            ok, result = completed.get(timeout=timeout)
        except Empty:
            raise TimeoutError("host IPC deadline exceeded") from None
        if not ok:
            raise result
        host.stdin.close()
        host.wait(timeout=2)
        return result
    except BaseException as error:
        failure = error
        try:
            kill_and_wait(host)
        except (OSError, subprocess.TimeoutExpired) as cleanup:
            error.add_note(f"host cleanup: {cleanup}")
        raise
    finally:
        if worker.ident is not None:
            worker.join(timeout=1)
        if worker.is_alive():
            # Do not close a pipe while its worker still has a pending operation.
            message = "host I/O thread did not settle after termination"
            if failure is None:
                raise RuntimeError(message)
            failure.add_note(message)
        else:
            for stream in (host.stdin, host.stdout):
                if not stream.closed:
                    try:
                        stream.close()
                    except OSError as cleanup:
                        if failure is None:
                            raise
                        failure.add_note(f"host pipe close: {cleanup}")


def exercise(host, freeze, output, records):
    seq, requests = 0, []
    recipe = json.dumps({"format": "photoframe-lightcraft", "version": 1,
                         "revision": "ae7ac42a109e3a18481c916d55516ed60535e49f", "process": 2,
                         "controls": {}}, separators=(",", ":"))
    ready, _ = read_frame(host.stdout)
    assert ready["event"] == "ready" and ready["windowCreated"] is False

    def call(cmd, args=None, payload=None, headers=None, ok=True):
        nonlocal seq
        seq += 1
        sent = time.time_ns()
        pending = memoryview(wire({"seq": seq, "cmd": cmd, "args": args or {},
                                   "raw": payload is not None, "headers": headers or {}}, payload or b""))
        while pending:
            written = host.stdin.write(pending)
            if not written:
                raise BrokenPipeError("host input accepted no data")
            pending = pending[written:]
        header, data = read_frame(host.stdout)
        records.append({"seq": seq, "command": cmd, "startUnixNs": sent, "endUnixNs": time.time_ns(),
                        "response": header, "payloadBytes": len(data), "payloadSha256": sha(data)})
        assert header["seq"] == seq and header["ok"] == ok, header
        return data if header.get("raw") else header.get("result") if ok else header["error"]

    def idle():
        stats = call("harness_stats")
        assert stats["native"]["jobs"] == 0 and not stats["native"]["running"]
        assert not stats["processes"]["children"]
        return stats

    jpeg = None
    for name, source in [("jpeg", png()), ("decode-header", b"\x89PNG\r\n\x1a\n"),
                         ("decode-byte", b"\0"), ("pre-cancel", png()), ("recovery", png())]:
        if name == "pre-cancel":
            cancelled = call("desktop_native_cancel", {"requestId": name, "sourceGeneration": 1})
            assert cancelled["status"] == "notRunning"
        header = {"protocol": 1, "requestId": name, "sourceGeneration": 1,
                  "rendererFingerprint": freeze["rendererFingerprint"],
                  "source": {"byteLength": len(source), "sha256": sha(source)},
                  "recipe": recipe, "recipeSha256": sha(recipe.encode()),
                  "operation": {"kind": "encode", "format": "jpeg", "maxEdge": 8, "quality": 95}}
        success = name in ("jpeg", "recovery")
        response = call("desktop_native_render", payload=wire(header, source), ok=success)
        request = {"requestId": name, "hostPid": host.pid,
                   "startUnixNs": records[-1]["startUnixNs"], "endUnixNs": records[-1]["endUnixNs"],
                   "expectedHelper": name != "pre-cancel"}
        if success:
            inner, image = frames(response)[0]
            assert inner["requestId"] == name
            if jpeg is None:
                jpeg = image
            assert image == jpeg and image.startswith(b"\xff\xd8") and image.endswith(b"\xff\xd9")
            request["outputSha256"] = sha(image)
        else:
            assert response["code"] == ("cancelled" if name == "pre-cancel" else "decode")
            assert response["fatal"] is False
            request["error"] = response
        requests.append(request)
        idle()

    batch = call("harness_prepare_batch", {"count": 2})
    for name, commit in [("kept.jpg", True), ("cancelled.jpg", False)]:
        ticket = call("desktop_begin_batch_item", {"batchId": batch["id"], "filename": name, "kind": "jpeg", "size": len(jpeg)})
        call("desktop_write_chunk", payload=jpeg if commit else jpeg[:16],
             headers={"x-save-id": ticket["id"], "x-save-offset": "0"})
        if commit:
            call("desktop_batch_commit_save", {"batchId": batch["id"], "id": ticket["id"]})
        else:
            call("desktop_abort_save", {"id": ticket["id"]})
    call("desktop_end_batch", {"id": batch["id"]})
    saved = output / "saved"
    assert sorted(p.name for p in saved.iterdir()) == ["kept.jpg"]
    assert (saved / "kept.jpg").read_bytes() == jpeg
    final = idle()
    call("harness_close")
    return jpeg, requests, final


def run(repo, output):
    freeze_path = plain_path(repo, repo / "work/parts-20261108/large-photo/round-03/accepted-freeze.json")
    freeze = json.loads(freeze_path.read_text(encoding="utf-8"))
    exe = plain_path(repo, Path(freeze["hostExe"]))
    resources = plain_path(repo, Path(freeze["resourceRoot"]))
    helper = plain_path(repo, resources / "native/native_helper.exe")
    require_sha(exe, HOST_SHA)
    require_sha(helper, HELPER_SHA)
    records = []
    with (output / "host.stderr.log").open("xb") as stderr:
        host = subprocess.Popen([str(exe), str(resources), str(output / "saved")],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr,
                                bufsize=0, creationflags=subprocess.DETACHED_PROCESS)
        try:
            jpeg, requests, final = bounded_exchange(host, lambda: exercise(host, freeze, output, records))
        finally:
            with (output / "ipc.json").open("x", encoding="utf-8") as stream:
                json.dump(list(records), stream, indent=2)
        if host.returncode != 0:
            raise RuntimeError(f"Frozen host exited with code {host.returncode}")
    require_sha(plain_path(repo, exe), HOST_SHA)
    require_sha(plain_path(repo, helper), HELPER_SHA)
    with (output / "requests.json").open("x", encoding="utf-8") as stream:
        json.dump({"hostSha256": HOST_SHA, "helperSha256": HELPER_SHA, "hostPid": host.pid,
                   "requests": requests, "finalIdle": final, "savedSha256": sha(jpeg),
                   "saveCommit": 1, "saveAbort": 1, "preCancelled": 1, "hostExitCode": host.returncode}, stream, indent=2)
    print(json.dumps({"passed": len(requests), "saveCommit": 1, "saveAbort": 1}))
