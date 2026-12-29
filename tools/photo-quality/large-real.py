"""Large actual-photo evidence; only writes NEW runs under work/photo-quality/large-real.
No uploads/rebuilds/baseline updates. Windows WIC + existing Pillow/NumPy/lcms environment.
"""
import sys
sys.dont_write_bytecode = True
import argparse
import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import hashlib
import io
import json
import platform
from pathlib import Path
import re
import shutil
import struct
import subprocess
import time
import urllib.request
import zlib
import numpy as np
import PIL
from PIL import Image, ImageCms, ImageDraw, ImageOps
import run as reference

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / 'work/photo-quality/large-real'
SOURCE = WORK / 'nasa-iss058-e-1605-original.jpg'
SOURCE_SHA = '18a4e4cd1ed09d1c73aa342b720584a61aac0d6e1c0a4064963538efe173b8db'
WASM_SHA = 'e73cc11912788e533cfb7672cdc72118d8c1cb3faaed554e89b02f0934150063'
URL = 'https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144648/ISS058-E-1605_lrg.jpg'
PAGE = 'https://science.nasa.gov/earth/earth-observatory/grand-canyon-under-snow-144648/'
CREDIT = 'Image courtesy of the Earth Science and Remote Sensing Unit, NASA Johnson Space Center'
CROPS = {'snow': (1000, 200, 1512, 712), 'canyon': (2700, 1300, 3212, 1812),
         'shadow': (4250, 500, 4762, 1012), 'boundary4096': (3840, 750, 4352, 1262)}
CONDITIONS = {'neutral': {}, 'ev-minus1': {'light.exposure': -1}, 'ev-plus1': {'light.exposure': 1},
              'sharpen': {'detail.sharpenAmount': 60}, 'nr': {'detail.nrLuminance': 30},
              'clarity': {'effects.clarity': 40}, 'dehaze': {'effects.dehaze': 20},
              'spatial': {'detail.sharpenAmount': 60, 'detail.nrLuminance': 30,
                          'effects.texture': 35, 'effects.clarity': 40, 'effects.dehaze': 20}}
sha = reference.digest
save = reference.save_json


def png_info(path):
    """CRC/chunk/header validation in C; never unfilter a large PNG in Python loops."""
    chunks, profile, header = [], None, None
    with path.open('rb') as f:
        assert f.read(8) == b'\x89PNG\r\n\x1a\n'
        while True:
            block = f.read(8)
            assert len(block) == 8, 'Missing IEND'
            n, kind = struct.unpack('>I4s', block)
            assert n <= path.stat().st_size
            data, crc = f.read(n), f.read(4)
            assert len(data) == n and len(crc) == 4
            assert zlib.crc32(kind + data) == struct.unpack('>I', crc)[0], 'PNG CRC'
            chunks.append(kind.decode('ascii'))
            if kind == b'IHDR':
                assert header is None and len(chunks) == 1
                header = list(struct.unpack('>IIBBBBB', data))
            if kind == b'iCCP':
                _, compressed = data.split(b'\0', 1)
                assert compressed[0] == 0
                profile = zlib.decompress(compressed[1:])
            if kind == b'IEND':
                assert n == 0 and not f.read(1)
                break
    return header, profile, chunks


def self_test():
    reference.self_test()
    assert reference.quantize(reference.exposure(128 / 255, 1), 255) == 176
    # Check metric sensitivity on a small crop, including descriptors and CRC failures.
    a = np.full((16, 16, 3), 128, np.uint8)
    assert reference.texture(a)['highpassRmsCode'] == 0
    a[8, 8] = 255
    assert reference.texture(a)['highpassRmsCode'] > 0
    h = 12_000_000 // 5568
    assert h == 2155 and 5568 * h <= 12_000_000
    assert all(0 <= b[0] < b[2] <= 5568 and 0 <= b[1] < b[3] <= h for b in CROPS.values())
    assert all(b[2] - b[0] == b[3] - b[1] == 512 for b in CROPS.values())
    print('LARGE SELF-TEST PASS: exposure code, descriptor sensitivity, 12MP/crop bounds')


def download():
    if SOURCE.exists():
        assert sha(SOURCE) == SOURCE_SHA, 'Cached original SHA differs; never overwrite it'
        return
    # One GET only; failed/partial files remain for diagnosis, no automatic retries.
    started = time.monotonic()
    with urllib.request.urlopen(urllib.request.Request(URL, headers={'User-Agent': 'PhotoFrameStudio-quality-research/0.1'}), timeout=30) as r:
        assert int(r.headers.get('Content-Length', 0)) <= 32 * 1024 * 1024
        count = 0
        with SOURCE.open('xb') as f:
            while True:
                block = r.read(1024 * 1024)
                if not block:
                    break
                count += len(block)
                assert count <= 32 * 1024 * 1024 and time.monotonic() - started <= 60
                f.write(block)
        receipt = {'url': URL, 'finalUrl': r.url, 'headers': dict(r.headers), 'bytes': count,
                   'sha256': sha(SOURCE), 'createdUtc': datetime.now(timezone.utc).isoformat()}
        save(WORK / 'download-original-receipt.json', receipt)
    assert sha(SOURCE) == SOURCE_SHA, 'Published bytes changed; review source, do not accept silently'


def prepare(run):
    assert sha(SOURCE) == SOURCE_SHA
    with Image.open(SOURCE) as im:
        icc = im.info.get('icc_profile')
        metadata = {'size': list(im.size), 'mode': im.mode, 'format': im.format,
                    'exif': {str(k): str(v) for k, v in im.getexif().items()},
                    'iccBytes': len(icc or b''), 'iccSha256': hashlib.sha256(icc).hexdigest() if icc else None}
        rgb = ImageOps.exif_transpose(im).convert('RGB')
        if icc:
            rgb = ImageCms.profileToProfile(rgb, ImageCms.ImageCmsProfile(io.BytesIO(icc)),
                                           ImageCms.createProfile('sRGB'), renderingIntent=1, outputMode='RGB')
        width, height = rgb.size
        assert (width, height) == (5568, 3712)
        crop_h = 12_000_000 // width
        top = (height - crop_h) // 2
        box = (0, top, width, top + crop_h)
        rgb = rgb.crop(box)
        with (run / 'input-srgb.png').open('xb') as f:
            rgb.save(f, format='PNG', compress_level=6)
    assert (run / 'input-srgb.png').stat().st_size <= 20 * 1024 * 1024, 'Lossless input exceeds contract; no silent resize'
    source = {'id': 'ISS058-E-1605', 'path': SOURCE.relative_to(ROOT).as_posix(),
              'url': URL, 'page': PAGE, 'sha256': SOURCE_SHA, 'bytes': SOURCE.stat().st_size,
              'metadata': metadata, 'credit': CREDIT,
              'usageEvidence': ['https://www.nasa.gov/nasa-brand-center/images-and-media/', 'https://eol.jsc.nasa.gov/FAQ/'],
              'usageReviewedDate': '2026-11-05',
              'usage': 'NASA factual/informational use with source credit; no endorsement; third-party/person/logo restrictions still apply. Not a CC license.',
              'publishedProcessing': 'NASA page declares crop, contrast enhancement and lens-artifact removal; not a camera-original/RAW.',
              'normalization': 'Pillow decode, EXIF transpose, embedded ICC -> lcms relative sRGB if present; absent ICC explicitly assumed sRGB',
              'derivative': {'path': (run / 'input-srgb.png').relative_to(ROOT).as_posix(), 'sha256': sha(run / 'input-srgb.png'),
                             'bytes': (run / 'input-srgb.png').stat().st_size, 'size': list(rgb.size),
                             'cropBoxExclusive': list(box), 'resize': False, 'upscale': False,
                             'metadata': 'RGB8 lossless PNG; EXIF removed; no embedded ICC, assumed sRGB'},
              'crops': CROPS}
    save(run / 'source.json', source)
    overview = rgb.copy()
    overview.thumbnail((1114, 743))
    draw = ImageDraw.Draw(overview)
    scale = overview.width / rgb.width
    for name, bounds in CROPS.items():
        b = tuple(round(v * scale) for v in bounds)
        draw.rectangle(b, outline='red', width=2)
        draw.text((b[0], b[1]), name, fill='red')
    with (run / 'crop-locations.png').open('xb') as f:
        overview.save(f, format='PNG')
    return rgb, source


class Counters(ctypes.Structure):
    _fields_ = [('cb', wintypes.DWORD), ('PageFaultCount', wintypes.DWORD)] + [
        (n, ctypes.c_size_t) for n in ('PeakWorkingSetSize', 'WorkingSetSize', 'QuotaPeakPagedPoolUsage',
        'QuotaPagedPoolUsage', 'QuotaPeakNonPagedPoolUsage', 'QuotaNonPagedPoolUsage',
        'PagefileUsage', 'PeakPagefileUsage', 'PrivateUsage')]


def measure(command, logpath):
    """Poll the isolated child; Python analysis RSS is deliberately outside this metric."""
    kernel, psapi = ctypes.WinDLL('kernel32', use_last_error=True), ctypes.WinDLL('psapi', use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    peak, os_peak, private_peak, samples = 0, 0, 0, 0
    started, reason = time.monotonic(), None
    with logpath.open('x', encoding='utf-8') as log:
        process = subprocess.Popen(command, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
        handle = kernel.OpenProcess(0x410, False, process.pid)
        try:
            assert handle, 'Cannot monitor child memory'
            while True:
                c = Counters()
                c.cb = ctypes.sizeof(c)
                if psapi.GetProcessMemoryInfo(handle, ctypes.byref(c), c.cb):
                    samples += 1
                    peak = max(peak, c.WorkingSetSize)
                    os_peak = max(os_peak, c.PeakWorkingSetSize)
                    private_peak = max(private_peak, c.PrivateUsage)
                if peak > 1536 * 1024 * 1024 or time.monotonic() - started > 90:
                    reason = 'sampled child working set >1.5GiB or wall time >90s'
                    process.kill()
                if process.poll() is not None:
                    break
                time.sleep(.025)
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()
            if handle:
                kernel.CloseHandle(handle)
    result = {'childWorkingSetSampledMaxBytes': peak, 'childOsPeakWorkingSetObservedBytes': os_peak,
              'childPrivateUsageSampledMaxBytes': private_peak, 'samples': samples,
              'elapsedMs': (time.monotonic() - started) * 1000, 'exitCode': process.returncode,
              'canceled': reason, 'samplingMs': 25,
              'scope': 'Single Node process Windows working set (RSS equivalent), OS peak working set, and private committed bytes. Excludes Python/app/WebView. Observed, not a hard memory cap.'}
    save(logpath.with_suffix('.memory.json'), result)
    assert process.returncode == 0 and samples and reason is None, f'Child failed; inspect {logpath}'
    return result


def compare8(actual, expected, mask=None):
    error = actual.astype(np.int16) - expected.astype(np.int16)
    if mask is not None:
        error = error[mask]
    if not error.size:
        return {'samples': 0, 'max': None, 'mae': None}
    absolute = np.abs(error)
    return {'samples': error.size, 'max': int(absolute.max()), 'mae': float(absolute.mean()),
            'fractionOverOne': float((absolute > 1).mean())}


def sheets(run, rgb, results):
    arrays = {r['id']: np.memmap(run / 'output' / (r['id'] + '.rgba'), dtype=np.uint8,
              mode='r', shape=(rgb.height, rgb.width, 4)) for r in results}
    for name, box in CROPS.items():
        x0, y0, x1, y1 = box
        ref = np.asarray(rgb.crop(box))
        panels = [('reference', ref)] + [(k, a[y0:y1, x0:x1, :3]) for k, a in arrays.items()]
        sheet = Image.new('RGB', (512 * 3, 542 * 3 + 52), 'white')
        draw = ImageDraw.Draw(sheet)
        for i, (label, data) in enumerate(panels):
            x, y = i % 3 * 512, i // 3 * 542
            draw.text((x + 5, y + 5), label + ' | ' + name + ' | 1:1', fill='black')
            sheet.paste(Image.fromarray(np.array(data)), (x, y + 30))
        draw.text((4, 1630), 'ISS058-E-1605 | NASA/JSC | crops + adjustments; no resizing of panels', fill='black')
        draw.text((4, 1648), CREDIT, fill='black')
        with (run / (name + '-1to1.png')).open('xb') as f:
            sheet.save(f, format='PNG')
        # Independent +EV reference beside product; keeps out-of-gamut differences visible.
        evref = reference.quantize(reference.exposure(ref / 255, 1), 255)
        evsheet = np.concatenate([evref, arrays['ev-plus1'][y0:y1, x0:x1, :3]], axis=1)
        with (run / (name + '-ev1-reference-left.png')).open('xb') as f:
            Image.fromarray(evsheet).save(f, format='PNG')


def analyze(run, rgb, engine_rows):
    ref = np.asarray(rgb)
    output, rows, checks = run / 'output', [], []
    lut_input = np.arange(256) / 255
    for engine in engine_rows:
        name, ev = engine['id'], engine['settings']['controls'].get('light.exposure', 0)
        rgba = np.memmap(output / (name + '.rgba'), dtype=np.uint8, mode='r', shape=(rgb.height, rgb.width, 4))
        path = output / (name + '-u16.png')
        header, icc, chunks = png_info(path)
        assert header == [rgb.width, rgb.height, 16, 2, 0, 0, 0] and icc
        profile = ImageCms.ImageCmsProfile(io.BytesIO(icc))
        wicpath = output / (name + '-u16.wic-rgb16le')
        assert wicpath.stat().st_size == rgb.width * rgb.height * 6
        u16 = np.memmap(wicpath, dtype='<u2', mode='r', shape=(rgb.height, rgb.width, 3))
        with Image.open(path) as im:
            assert im.size == rgb.size
            # Pillow's RGB16 PNG decode exposes high bytes; WIC retains all 16 bits.
            pillow8 = np.asarray(im)
        lut = reference.quantize(reference.exposure(lut_input, ev), 255)
        expected = lut[ref]
        linear = reference.srgb_decode(lut_input) * 2 ** ev
        valid_codes = (linear >= .0001) & (linear <= .9999)
        ingamut = valid_codes[ref].all(axis=2)
        error = compare8(rgba[..., :3], expected)
        gamut_error = compare8(rgba[..., :3], expected, ingamut)
        quant_max, high_max, neutral16_max = 0, 0, 0
        for y in range(0, rgb.height, 128):
            strip = u16[y:y + 128].astype(np.int32)
            quant = ((strip * 255 + 32767) // 65535).astype(np.uint8)
            quant_max = max(quant_max, int(np.abs(quant.astype(np.int16) - rgba[y:y + 128, :, :3]).max()))
            high_max = max(high_max, int(np.abs((strip >> 8) - pillow8[y:y + 128]).max()))
            if name == 'neutral':
                neutral16_max = max(neutral16_max, int(np.abs(strip - ref[y:y + 128].astype(np.int32) * 257).max()))
        assert high_max == 0, 'WIC vs Pillow high-byte mismatch'
        assert quant_max <= 1, 'Original U16 vs render8192 quantization differs'
        # lcms parses the actual output ICC and checks a compact known-neutral/color cube.
        cube = np.array(np.meshgrid(*([np.arange(0, 256, 17)] * 3), indexing='ij')).reshape(3, -1).T.reshape(64, 64, 3).astype(np.uint8)
        cms = np.asarray(ImageCms.profileToProfile(Image.fromarray(cube), profile,
                         ImageCms.createProfile('sRGB'), renderingIntent=1, outputMode='RGB'))
        icc_error = compare8(cms, cube)
        assert icc_error['max'] <= 1
        cropstats = {}
        for crop, (x0, y0, x1, y1) in CROPS.items():
            a, b = rgba[y0:y1, x0:x1, :3], ref[y0:y1, x0:x1]
            cropstats[crop] = {'vsNeutral': compare8(a, b), 'texture': reference.texture(a),
                               'vsReference': reference.difference(a, expected[y0:y1, x0:x1], 255)}
        photo_check = {'id': name, 'pass': quant_max <= 1 and high_max == 0 and engine['rgbaSha256'] == engine['repeatSha256'],
                       'criterion': '8192 native size; uncached repeat SHA; U16 original/WIC/Pillow high byte; U16->U8 max<=1; ICC cube<=1; export cache0'}
        if name == 'neutral':
            photo_check['pass'] &= error['max'] <= 1 and neutral16_max <= 32
            photo_check['neutralCriterion'] = 'Independent lossless Pillow/lcms input: full U8 max<=1, U16 max<=32'
        if name.startswith('ev-'):
            photo_check['pass'] &= gamut_error['samples'] > 0 and gamut_error['max'] <= 1
            photo_check['exposureCriterion'] = 'Independent linear exposure: all-channel in-gamut U8 max<=1; outside gamut observation only'
        if name in ('sharpen', 'nr', 'clarity', 'dehaze', 'spatial'):
            changed = float(np.any(rgba[..., :3] != ref, axis=2).mean())
            photo_check['pass'] &= changed > .001
        else:
            changed = None
        checks.append(photo_check)
        rows.append({**engine, 'independentReference8': error, 'inGamutReference8': gamut_error,
                     'inGamutPixelFraction': float(ingamut.mean()), 'neutralMax16': neutral16_max if name == 'neutral' else None,
                     'u16ToRenderMax8': quant_max, 'wicVsPillowHighByteMax': high_max,
                     'iccSha256': hashlib.sha256(icc).hexdigest(), 'iccName': ImageCms.getProfileName(profile).strip(),
                     'iccCubeError8': icc_error, 'pngChunks': chunks,
                     'changedVsNeutralPixelFraction': changed, 'crops': cropstats,
                     'finiteScope': 'All exposed samples are bounded uint8/uint16; internal float NaN/Inf cannot be independently inspected. No internal-finite claim.'})
    sheets(run, rgb, rows)
    return rows, checks


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--download', action='store_true', help='Single GET of pinned original only when absent')
    p.add_argument('--run', help='New run name; never overwrite')
    p.add_argument('--pkg', default='work/photo-quality/large-real/snapshot-20261105/pkg')
    p.add_argument('--compare', type=Path, help='Existing report: compare only deterministic fingerprints')
    args = p.parse_args()
    self_test()
    if args.self_test:
        return
    assert sys.platform == 'win32', 'Windows WIC and child process memory monitor required'
    assert args.run and re.fullmatch(r'[a-zA-Z0-9_-]+', args.run)
    WORK.mkdir(exist_ok=True, parents=True)
    run = WORK / args.run
    run.mkdir()
    # Freeze before reading photos; primary pkg may be rebuilt concurrently elsewhere.
    pkg_source = (ROOT / args.pkg).resolve()
    shutil.copytree(pkg_source, run / 'pkg')
    pkg_hashes = {f.name: sha(f) for f in (run / 'pkg').iterdir() if f.is_file()}
    assert pkg_hashes['lightcraft_bridge_bg.wasm'] == WASM_SHA, 'Expected Windows0.1.2 snapshot; do not measure a concurrent rebuild'
    schema_source = pkg_source.parent / 'control-schema.json'
    if not schema_source.exists():
        schema_source = ROOT / 'packages/lightcraft-bridge/control-schema.json'
    shutil.copyfile(schema_source, run / 'control-schema.json')
    schema = json.loads((run / 'control-schema.json').read_text(encoding='utf-8'))
    save(run / 'snapshot.json', {'pkgSource': str(pkg_source), 'pkgSha256': pkg_hashes,
         'schemaSha256': sha(run / 'control-schema.json'), 'baselineCommit': 'b5f0e062c260e31154e287e77d7ce0b558ab9074'})
    if args.download:
        download()
    rgb, source = prepare(run)
    output = run / 'output'
    output.mkdir()
    rows = []
    for name, controls in CONDITIONS.items():
        settings = {'format': 'photoframe-lightcraft', 'version': 1, 'revision': schema['revision'], 'process': 2, 'controls': controls}
        assert all(next(c for c in schema['controls'] if c['id'] == k)['min'] <= v <= next(c for c in schema['controls'] if c['id'] == k)['max'] for k, v in controls.items())
        job = {'id': name, 'input': str(run / 'input-srgb.png'), 'inputSha256': source['derivative']['sha256'],
               'pkg': str(run / 'pkg'), 'wasmSha256': WASM_SHA, 'size': list(rgb.size),
               'settings': settings, 'prefix': str(output / name)}
        save(run / (name + '-job.json'), job)
        memory = measure(['node', str(ROOT / 'tools/photo-quality/large-real.mjs'), str(run / (name + '-job.json'))], run / (name + '.log'))
        row = json.loads((output / (name + '-engine.json')).read_text(encoding='utf-8'))
        row['memory'] = memory
        rows.append(row)
        print(name, 'renderMs=', round(row['renderMs']), 'exportMs=', round(row['exportMs']), 'RSS MiB=', round(memory['childWorkingSetSampledMaxBytes'] / 2**20), flush=True)
    with (run / 'wic.log').open('x', encoding='utf-8') as log:
        subprocess.run(['pwsh', '-NoProfile', '-File', str(ROOT / 'tools/photo-quality/verify-wic.ps1'), '-OutputDirectory', str(output)],
                       cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=90)
    results, checks = analyze(run, rgb, rows)
    assert sha(SOURCE) == SOURCE_SHA and sha(run / 'input-srgb.png') == source['derivative']['sha256']
    assert {f.name: sha(f) for f in (run / 'pkg').iterdir() if f.is_file()} == pkg_hashes
    checks.append({'id': 'source-input-frozen-pkg-sha-unchanged', 'pass': True})
    fingerprints = {r['id']: {k: r[k] for k in ('inputSha256', 'settings', 'rgbaSha256', 'repeatSha256', 'png16Sha256')} for r in results}
    if args.compare:
        previous = json.loads(args.compare.read_text(encoding='utf-8'))
        checks.append({'id': 'reviewed-fingerprints-match', 'pass': previous['fingerprints'] == fingerprints})
    report = {'createdUtc': datetime.now(timezone.utc).isoformat(), 'source': source,
              'wasmSha256': WASM_SHA, 'pkgSha256': pkg_hashes,
              'environment': {'python': platform.python_version(), 'pillow': PIL.__version__, 'numpy': np.__version__,
                 'lcms': ImageCms.core.littlecms_version, 'node': subprocess.check_output(['node', '--version'], text=True).strip(),
                 'platform': platform.platform()},
              'conditions': len(results), 'checks': checks, 'results': results, 'fingerprints': fingerprints,
              'limits': ['One NASA processed landscape, no original EXIF/ICC; sRGB assumption',
                         'No RAW, actual RGB16 camera/scanner original, skin, verified high-ISO or clean ground truth',
                         'No Lightroom equivalence, optical resolution/MTF, sensor-noise performance, or calibrated monitor claim',
                         'WIC all full U16 samples compared to Pillow high bytes and product U8 quantization; no independent Python full 16-bit PNG unfilter loop',
                         'No UI/install/frame/JPEG/TIFF export validation; integer sample finiteness does not prove internal float finiteness']}
    save(run / 'report.json', report)
    assert all(c['pass'] for c in checks), 'Failed checks preserved in report; never change engine/baseline to pass'
    print('COMPLETE', run, f'checks={len(checks)}/{len(checks)}; original SHA unchanged')


if __name__ == '__main__':
    main()
