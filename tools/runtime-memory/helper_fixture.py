"""Tiny real-helper requests; no synthetic delays or product build."""
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import time
import zlib

HELPER_SHA = "6b59a8239dd717d662e877b58050fbcbc417eb347e6d6fd473d18de507b3ece3"
FREEZE_PATH = "work/parts-20261108/large-photo/round-03/accepted-freeze.json"
FREEZE_SHA = "fe6136e848b0b713fe2694ebc3ddd2f37eeda6d31dcdb6e7e4727d00839e602d"
HELPER_MANIFEST_SHA = "5c900c198412112d9c0327401026eb8ac545b815ec392f5730740e36efba9e2d"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def plain_path(repo, path):
    parts = path.relative_to(repo).parts
    if ".." in parts:
        raise ValueError(f"Parent traversal forbidden: {path}")
    cursor = repo
    for part in parts:
        cursor /= part
        if cursor.is_symlink() or cursor.is_junction():
            raise ValueError(f"Linked fixture input forbidden: {cursor}")
    return path


def require_sha(path, expected):
    raw = path.read_bytes()
    if sha(raw) != expected:
        raise ValueError(f"Frozen file SHA-256 mismatch: {path}")
    return raw


def archived_helper(repo):
    freeze = json.loads(require_sha(plain_path(repo, repo / FREEZE_PATH), FREEZE_SHA))
    directory = Path(freeze["resourceRoot"]) / "native"
    manifest_path = plain_path(repo, directory / "native-manifest.json")
    helper = plain_path(repo, directory / "native_helper.exe")
    manifest = json.loads(require_sha(manifest_path, HELPER_MANIFEST_SHA))
    if (manifest["exeSha256"] != HELPER_SHA or manifest["helperFile"] != helper.name
            or manifest["rendererFingerprint"] != freeze["rendererFingerprint"]):
        raise ValueError("Native manifest does not match the frozen helper identity")
    require_sha(helper, HELPER_SHA)
    return helper, manifest


def kill_and_wait(child):
    try:
        child.kill()
    except OSError as error:
        try:
            child.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired) as cleanup:
            error.add_note(f"wait after kill failure: {cleanup}")
        raise
    child.wait(timeout=2)


def communicate(child, wire):
    try:
        return child.communicate(wire, timeout=10)
    except BaseException as error:
        try:
            kill_and_wait(child)
            child.communicate(timeout=2)
        except (OSError, subprocess.TimeoutExpired) as cleanup:
            error.add_note(f"helper cleanup: {cleanup}")
        raise


def png():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(b"\0" + bytes(v for x in range(8) for v in (x * 29, y * 31, (x + y) * 13)) for y in range(8))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 8, 8, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def frames(data):
    offset, result = 0, []
    while offset < len(data):
        assert offset + 8 <= len(data)
        header, payload = struct.unpack_from("<II", data, offset)
        offset += 8
        assert offset + header + payload <= len(data)
        item = json.loads(data[offset:offset + header])
        content = data[offset + header:offset + header + payload]
        result.append((item, content))
        offset += header + payload
    return result


def run(repo, output):
    helper, manifest = archived_helper(repo)
    recipe = json.dumps({"format": "photoframe-lightcraft", "version": 1,
                         "revision": "ae7ac42a109e3a18481c916d55516ed60535e49f", "process": 2,
                         "controls": {}}, separators=(",", ":"))
    results = []
    # Normal JPEG output and two immediate expected decode rejections.
    for name, source in [("jpeg", png()), ("decode-header", b"\x89PNG\r\n\x1a\n"), ("decode-byte", b"\0")]:
        header = {"protocol": 1, "requestId": name, "sourceGeneration": 1,
                  "rendererFingerprint": manifest["rendererFingerprint"],
                  "source": {"byteLength": len(source), "sha256": sha(source)},
                  "recipe": recipe, "recipeSha256": sha(recipe.encode()),
                  "operation": {"kind": "encode", "format": "jpeg", "maxEdge": 8, "quality": 95}}
        encoded = json.dumps(header, separators=(",", ":")).encode()
        wire = struct.pack("<II", len(encoded), len(source)) + encoded + source
        start = time.time_ns()
        child = subprocess.Popen([str(helper)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
        stdout, stderr = communicate(child, wire)
        end = time.time_ns()
        with (output / f"{name}.stdout.bin").open("xb") as stream:
            stream.write(stdout)
        with (output / f"{name}.stderr.bin").open("xb") as stream:
            stream.write(stderr)
        replies = frames(stdout)
        ready, _ = replies[0]
        terminal, payload = replies[-1]
        assert ready["event"] == "ready" and ready["pid"] == child.pid
        assert ready["rendererFingerprint"] == manifest["rendererFingerprint"]
        assert terminal["requestId"] == name and terminal["sourceSha256"] == sha(source)
        assert terminal["recipeSha256"] == sha(recipe.encode())
        if name == "jpeg":
            assert terminal["event"] == "ok" and terminal["output"]["format"] == "jpeg"
            assert payload.startswith(b"\xff\xd8") and payload.endswith(b"\xff\xd9")
            assert terminal["output"]["sha256"] == sha(payload)
            assert child.returncode == 0
        else:
            assert terminal["event"] == "error" and terminal["error"]["code"] == "decode", terminal
            assert not payload
        results.append({"requestId": name, "pid": child.pid, "parentPid": os.getpid(),
                        "startUnixNs": start, "endUnixNs": end, "event": terminal["event"],
                        "error": terminal.get("error"), "outputSha256": sha(payload),
                        "exitCode": child.returncode, "sourceSha256": sha(source),
                        "recipeSha256": sha(recipe.encode())})
    require_sha(plain_path(repo, helper), HELPER_SHA)
    with (output / "requests.json").open("x", encoding="utf-8") as stream:
        json.dump({"helperSha256": manifest["exeSha256"], "requests": results}, stream, indent=2)
    print(json.dumps({"passed": len(results)}))
