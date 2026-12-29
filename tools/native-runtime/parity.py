"""Windows-only, headless LightCraftPhoto comparison against the checked-in WASM."""
import argparse
import ctypes as ct
from ctypes import wintypes as wt
from hashlib import sha256
import io
import json
import platform
from pathlib import Path
import subprocess
import sys
from time import perf_counter

import numpy as np
from PIL import Image, ImageCms, JpegImagePlugin, __version__ as pillow_version

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BRIDGE = ROOT / 'packages/lightcraft-bridge'
PKG = BRIDGE / 'pkg'
RECIPE = HERE / 'settings.json'
MAX_INPUT_BYTES = 20 * 1024 * 1024
FORMATS = {'rgba': 'rgba', 'jpeg': 'jpg', 'png16': 'png', 'tiff16': 'tif'}

# Reuse the existing offline fixture generator and hash/exclusive-JSON helpers.
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'tools/photo-quality'))
from run import digest, png_rgb16, save_json  # noqa: E402


def check(condition, message):
    if not condition:
        raise ValueError(message)


class Counters(ct.Structure):
    _fields_ = [('cb', wt.DWORD), ('pageFaults', wt.DWORD)] + [
        (name, ct.c_size_t) for name in (
            'peakWorkingSet', 'workingSet', 'peakPagedPool', 'pagedPool',
            'peakNonPagedPool', 'nonPagedPool', 'pagefile', 'peakPagefile', 'privateBytes')
    ]


def measure(command, log):
    """Windows process counters, using the same API as photo-quality/large-real.py."""
    kernel, psapi = ct.WinDLL('kernel32', use_last_error=True), ct.WinDLL('psapi', use_last_error=True)
    kernel.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
    kernel.OpenProcess.restype = wt.HANDLE
    kernel.CloseHandle.argtypes = [wt.HANDLE]
    psapi.GetProcessMemoryInfo.argtypes = [wt.HANDLE, ct.POINTER(Counters), wt.DWORD]
    psapi.GetProcessMemoryInfo.restype = wt.BOOL
    report = dict(samples=0, pollMs=5, peakWorkingSetBytes=None,
                  sampledWorkingSetMaxBytes=None, sampledPrivateBytesMax=None)
    start = perf_counter()
    with log.open('x', encoding='utf-8') as stdout, log.with_suffix('.err').open('x', encoding='utf-8') as stderr:
        with subprocess.Popen(command, cwd=ROOT, stdout=stdout, stderr=stderr) as child:
            handle = kernel.OpenProcess(0x410, False, child.pid)  # QUERY_INFORMATION | VM_READ
            try:
                while True:
                    counters = Counters()
                    counters.cb = ct.sizeof(counters)
                    if handle and psapi.GetProcessMemoryInfo(handle, ct.byref(counters), counters.cb):
                        report['samples'] += 1
                        for key, value in (
                            ('peakWorkingSetBytes', counters.peakWorkingSet),
                            ('sampledWorkingSetMaxBytes', counters.workingSet),
                            ('sampledPrivateBytesMax', counters.privateBytes),
                        ):
                            report[key] = max(report[key] or 0, value)
                    try:
                        code = child.wait(timeout=.005 if handle else 120)
                        break
                    except subprocess.TimeoutExpired:
                        if perf_counter() - start >= 120:
                            child.kill()
                            code = child.wait()
                            report['timedOut'] = True
                            break
            finally:
                if handle:
                    kernel.CloseHandle(handle)
    report.update(wallMs=(perf_counter() - start) * 1000, exitCode=code)
    save_json(log.with_suffix('.memory.json'), report)
    check(code == 0, f'process exited {code}; see {log.with_suffix(".err")}')
    return json.loads(log.read_text(encoding='utf-8')), report


def package_hashes():
    hashes = {}
    for line in (PKG / 'SHA256SUMS').read_text(encoding='utf-8').splitlines():
        expected, name = line.split()
        actual = digest(PKG / name)
        check(expected == actual, f'fixed WASM package checksum mismatch: {name}')
        hashes[name] = actual
    check(len(hashes) == 4 and 'lightcraft_bridge_bg.wasm' in hashes, 'incomplete pkg checksums')
    hashes['SHA256SUMS'] = digest(PKG / 'SHA256SUMS')
    return hashes


def pixels(path, extension, width, height):
    if extension == 'rgba':
        data = np.fromfile(path, dtype=np.uint8).reshape(height, width, 4)
        check(np.all(data[..., 3] == 255), f'{path}: preview must be opaque')
        return data, None
    with Image.open(path) as image:
        check(image.size == (width, height) and image.mode == 'RGB' and getattr(image, 'n_frames', 1) == 1,
              f'{path}: unexpected size, color mode, or frame count')
        expected_format = {'jpg': 'JPEG', 'png': 'PNG', 'tif': 'TIFF'}[extension]
        check(image.format == expected_format, f'{path}: expected {expected_format}')
        icc = image.info.get('icc_profile')
        check(icc and ImageCms.getProfileName(ImageCms.ImageCmsProfile(io.BytesIO(icc))).strip() == 'sRGB',
              f'{path}: expected embedded sRGB ICC')
        if extension == 'jpg':
            check(JpegImagePlugin.get_sampling(image) == 0, f'{path}: expected 4:4:4 JPEG')
            data = np.asarray(image)
        else:
            # Pillow silently reduces RGB16 to RGB8; use the WIC RGB48 dump.
            data = np.fromfile(path.with_suffix(path.suffix + '.rgb16le'), dtype='<u2').reshape(height, width, 3)
        return data, sha256(icc).hexdigest()


def diff(native, wasm):
    delta = native.astype(np.int32) - wasm.astype(np.int32)
    absolute = np.abs(delta)
    index = np.unravel_index(absolute.argmax(), absolute.shape)
    return dict(totalPixels=native.shape[0] * native.shape[1], totalSamples=native.size,
                changedPixels=int(np.count_nonzero(np.any(delta, axis=-1))),
                changedSamples=int(np.count_nonzero(delta)),
                minNativeMinusWasm=int(delta.min()), maxNativeMinusWasm=int(delta.max()),
                maxAbsolute=int(absolute[index]), meanAbsolute=float(absolute.mean()),
                rmse=float(np.sqrt(np.mean(np.square(delta, dtype=np.float64)))),
                firstMax=dict(y=int(index[0]), x=int(index[1]), channel=int(index[2]),
                              native=int(native[index]), wasm=int(wasm[index])))


def compare(exe, source, recipe, edge, repeat, directory):
    for path, limit in ((source, MAX_INPUT_BYTES), (recipe, 100_000)):
        check(path.is_file() and 0 < path.stat().st_size <= limit,
              f'expected a regular, nonempty file of at most {limit} bytes: {path}')
    wasm_hashes = package_hashes()
    directory.mkdir()
    binary_hash, before_input, before_recipe = map(digest, (exe, source, recipe))
    recipe_data = recipe.read_bytes()
    snapshot = directory / 'recipe.json'
    with snapshot.open('xb') as f:
        f.write(recipe_data)
    rows, iccs = {}, {}
    for operation, extension in FORMATS.items():
        rows[operation] = row = {}
        for runtime, command in (
            ('native', [str(exe)]), ('wasm', ['node', str(HERE / 'wasm.mjs')]),
        ):
            output = directory / f'{runtime}.{extension}'
            timing, memory = measure(
                [*command, str(source), str(snapshot), operation, str(edge), str(repeat), str(output)],
                directory / f'{runtime}-{operation}.json')
            iterations = timing['iterations']
            check((timing['runtime'], timing['operation'], timing['maxEdge'], timing['repeat'])
                  == (runtime, operation, edge, repeat), f'{runtime}: request metadata differs')
            check(len(iterations) == repeat, f'{runtime}: repeat count differs')
            w, h, size = (iterations[-1][key] for key in ('width', 'height', 'bytes'))
            check(0 < w <= edge and 0 < h <= edge and size > 0 and size == output.stat().st_size,
                  f'{output}: dimensions or byte count differ')
            check(all((i['width'], i['height'], i['bytes']) == (w, h, size) for i in iterations),
                  f'{output}: output shape or size changed during repeated runs')
            row[runtime] = dict(timing=timing, memory=memory, bytes=size, sha256=digest(output))
        n, w = row['native']['timing'], row['wasm']['timing']
        check(n['source'] == w['source'], f'{operation}: native and WASM input metadata differ')
        row['width'], row['height'] = n['iterations'][-1]['width'], n['iterations'][-1]['height']
        check((row['width'], row['height']) == (w['iterations'][-1]['width'], w['iterations'][-1]['height']),
              f'{operation}: native and WASM dimensions differ')

    subprocess.run(['pwsh', '-NoProfile', '-File', str(HERE / 'Decode-Rgb16.ps1'),
                    '-Directory', str(directory)], check=True, cwd=ROOT)
    deep = {}
    for operation, extension in FORMATS.items():
        row = rows[operation]
        native, n_icc = pixels(directory / f'native.{extension}', extension, row['width'], row['height'])
        wasm, w_icc = pixels(directory / f'wasm.{extension}', extension, row['width'], row['height'])
        check(native.dtype == wasm.dtype and native.shape == wasm.shape, f'{operation}: sample layouts differ')
        row.update(fileBytesEqual=row['native']['sha256'] == row['wasm']['sha256'],
                   dtype=str(native.dtype), diff=diff(native, wasm))
        if n_icc:
            row.update(nativeIccSha256=n_icc, wasmIccSha256=w_icc, iccBytesEqual=n_icc == w_icc)
            iccs[operation] = (n_icc, w_icc)
        if operation == 'png16':
            deep = {'native': native, 'wasm': wasm}
        if operation == 'tiff16':
            check(np.array_equal(native, deep['native']) and np.array_equal(wasm, deep['wasm']),
                  'within-runtime PNG16 and TIFF16 samples differ')
    check(len(set(iccs.values())) == 1, 'within-runtime ICC differs between encoders')
    check((binary_hash, before_input, before_recipe) == tuple(map(digest, (exe, source, recipe)))
          and before_recipe == digest(snapshot) and wasm_hashes == package_hashes(),
          'executable, input, recipe, or fixed WASM package changed')
    save_json(directory / 'report.json', dict(
        input=str(source), inputSha256=before_input, recipeSource=str(recipe), recipeSha256=before_recipe,
        maxEdge=edge, repeat=repeat, nativeExeSha256=binary_hash, pkgSha256=wasm_hashes,
        environment=dict(windows=platform.platform(), python=platform.python_version(),
                         numpy=np.__version__, pillow=pillow_version,
                         node=subprocess.check_output(['node', '--version'], text=True).strip()),
        png16Tiff16SamplesEqualWithinEachRuntime=True, inputRecipeAndPkgUnchanged=True, results=rows))
    print(f'Wrote {directory / "report.json"}')


def smoke(exe, directory):
    directory.mkdir()
    y, x = np.indices((61, 97), dtype=np.uint32)
    fixture = directory / '합성 RGB16.png'
    with fixture.open('xb') as f:
        f.write(png_rgb16(np.stack((x * 65535 // 96, y * 65535 // 60,
                                    (x * 1237 + y * 413 + (x // 12 % 2) * 8000) % 65536),
                                   axis=-1).astype(np.uint16)))
    source = ROOT / 'work/photo-quality/representative-20261105/sources/boy-published.jpg'
    before = digest(source)
    check(before == '4ebfb709206db6b5113cf1f89974174de551f4c8601f88e7d2afa1d4de82503e',
          'unexpected existing BOY source; restore the documented photo locally')
    cropped = directory / '공연 crop.jpg'
    box = (1760, 840, 2080, 1064)
    with Image.open(source) as photo, cropped.open('xb') as f:
        photo.crop(box).save(f, 'JPEG', quality=95, subsampling=0, icc_profile=photo.info['icc_profile'])
    save_json(directory / 'crop.json', dict(source=str(source), sourceSha256=before, boxExclusive=box,
              cropSha256=digest(cropped), resized=False, jpegQuality=95, chroma='4:4:4', embeddedIccPreserved=True))
    compare(exe, fixture, RECIPE, 97, 3, directory / 'fixture')
    compare(exe, cropped, RECIPE, 192, 3, directory / 'photo-crop')

    invalid = directory / 'invalid-recipe.json'
    with invalid.open('xb') as f:
        f.write(b'{"format":"duplicate","format":"photoframe-lightcraft"}')
    oversized = directory / 'over-20mib.png'
    with oversized.open('xb') as f:
        f.truncate(MAX_INPUT_BYTES + 1)
    default = [str(fixture), str(RECIPE), 'rgba', '97', '1', str(directory / 'rejected.rgba')]
    existing = directory / 'fixture/native.rgba'
    checks = [
        ('unknown-operation', 2, 'bad', 'unsupported operation'),
        ('zero-edge', 3, '0', 'max-edge'),
        ('zero-repeat', 4, '0', 'repeat'),
        ('invalid-recipe', 1, invalid, 'duplicate field'),
        ('invalid-image', 0, invalid, 'decode'),
        ('over-20mib', 0, oversized, str(MAX_INPUT_BYTES)),
        ('missing-input', 0, directory / 'missing.png', 'input'),
        ('wrong-output-extension', 5, directory / 'wrong.png', 'extension'),
        ('alternate-data-stream', 5, directory / (fixture.name + ':bad.rgba'), 'extension'),
        ('missing-output-parent', 5, directory / 'missing/output.rgba', 'parent directory'),
        ('already-exists', 5, existing, 'already exists'),
    ]
    before_outputs = {p: digest(p) for p in (fixture, existing)}
    rejections = []
    for name, index, value, expected in checks + [('same-as-input', 5, fixture, 'already exists')]:
        args = default.copy()
        args[index] = str(value)
        if name == 'same-as-input':
            args[2] = 'png16'
        result = subprocess.run([str(exe), *args], capture_output=True, encoding='utf-8', cwd=ROOT)
        check(result.returncode == 1 and expected in result.stderr and not result.stdout,
              f'{name}: unexpected result {result}')
        if name not in ('already-exists', 'same-as-input'):
            check(not Path(args[5]).exists(), f'{name}: rejection left output')
        rejections.append(dict(case=name, exitCode=result.returncode, stderr=result.stderr.strip()))
    check(before_outputs == {p: digest(p) for p in before_outputs} and before == digest(source),
          'input, source photo, or pre-existing output changed')
    save_json(directory / 'rejections.json', dict(results=rejections, existingFilesUnchanged=True))
    print(f'Passed {len(rejections)} rejection cases; wrote {directory / "rejections.json"}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest='mode', required=True)
    for mode in ('smoke', 'compare'):
        p = modes.add_parser(mode)
        p.add_argument('exe', type=Path)
        if mode == 'compare':
            p.add_argument('input', type=Path)
            p.add_argument('recipe', type=Path)
            p.add_argument('edge', type=int)
            p.add_argument('repeat', type=int)
        p.add_argument('new_output_dir', type=Path)
    args = parser.parse_args()
    exe, out = args.exe.resolve(strict=True), args.new_output_dir.resolve()
    if args.mode == 'smoke':
        smoke(exe, out)
    else:
        check(1 <= args.edge <= 8192 and 1 <= args.repeat <= 100, 'edge: 1–8192; repeat: 1–100')
        compare(exe, args.input.resolve(strict=True), args.recipe.resolve(strict=True), args.edge, args.repeat, out)


if __name__ == '__main__':
    main()
