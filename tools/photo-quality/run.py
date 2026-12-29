"""Offline photo quality baseline. Pillow/lcms and analytical sRGB are independent of WASM."""
import argparse
import hashlib
import io
import json
import math
import platform
import shutil
import struct
import subprocess
import sys
import zlib
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import PIL
from PIL import Image, ImageCms, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / 'work/photo-quality'
PINNED_WASM = 'b45d8824aa0ddc2fa25d25e3f65b6fd80034bf30b8d72a234209b56e707e743c'
SAMPLES = {
    'astronaut': {'url': 'https://raw.githubusercontent.com/scikit-image/scikit-image/v0.25.2/skimage/data/astronaut.png',
                  'sha256': '88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5',
                  'author': 'NASA', 'license': 'Public domain; no known copyright restrictions',
                  'evidence': 'https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut'},
    'coffee': {'url': 'https://raw.githubusercontent.com/scikit-image/scikit-image/v0.25.2/skimage/data/coffee.png',
               'sha256': 'cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7',
               'author': 'Rachel Michetti / Pikolo Espresso Bar', 'license': 'CC0',
               'evidence': 'https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee'},
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save_json(path, value):
    with path.open('x', encoding='utf-8') as f:
        json.dump(value, f, indent=2, ensure_ascii=False, allow_nan=False)


def srgb_decode(x):
    x = np.asarray(x, dtype=np.float64)
    return np.where(x <= .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4)


def srgb_encode(x):
    x = np.maximum(np.asarray(x, dtype=np.float64), 0)
    return np.where(x <= .0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - .055)


def exposure(x, ev):
    # Independent reference: multiply scene-linear RGB, then clip in output sRGB.
    return np.clip(srgb_encode(srgb_decode(x) * 2 ** ev), 0, 1)


def quantize(x, maximum):
    return np.floor(np.clip(x, 0, 1) * maximum + .5).astype(np.uint16 if maximum == 65535 else np.uint8)


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


def png_rgb16(data):
    h, w, channels = data.shape
    assert channels == 3 and data.dtype == np.uint16
    scan = b''.join(b'\0' + row.astype('>u2').tobytes() for row in data)
    header = struct.pack('>IIBBBBB', w, h, 16, 2, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(scan)) + chunk(b'IEND', b'')


def decode_png(blob):
    """Strict RGB/RGBA U8/U16 noninterlaced decoder; never use Pillow's RGB16 downconversion."""
    assert blob[:8] == b'\x89PNG\r\n\x1a\n', 'PNG signature'
    pos, chunks, idat, profile = 8, [], bytearray(), None
    while pos < len(blob):
        assert pos + 12 <= len(blob), 'Truncated chunk'
        n = struct.unpack_from('>I', blob, pos)[0]
        kind, data = blob[pos + 4:pos + 8], blob[pos + 8:pos + 8 + n]
        assert pos + n + 12 <= len(blob), 'Truncated payload'
        assert zlib.crc32(kind + data) == struct.unpack_from('>I', blob, pos + 8 + n)[0], 'PNG CRC'
        chunks.append(kind.decode('ascii'))
        if kind == b'IHDR':
            w, h, depth, color, compression, filtering, interlace = struct.unpack('>IIBBBBB', data)
            assert depth in (8, 16) and color in (2, 6) and (compression, filtering, interlace) == (0, 0, 0)
            channels = 3 if color == 2 else 4
        elif kind == b'IDAT':
            idat.extend(data)
        elif kind == b'iCCP':
            name, compressed = data.split(b'\0', 1)
            assert name and compressed[0] == 0
            profile = zlib.decompress(compressed[1:])
        elif kind == b'IEND':
            assert n == 0 and pos + n + 12 == len(blob)
            break
        pos += n + 12
    assert chunks[0] == 'IHDR' and chunks[-1] == 'IEND'
    bpp, stride = channels * depth // 8, w * channels * depth // 8
    raw = zlib.decompress(idat)
    assert len(raw) == h * (stride + 1)
    rows = np.zeros((h, stride), dtype=np.uint8)
    for y in range(h):
        offset = y * (stride + 1)
        mode = raw[offset]
        assert mode <= 4
        row = bytearray(raw[offset + 1:offset + 1 + stride])
        for x in range(stride):
            a = row[x - bpp] if x >= bpp else 0
            b = int(rows[y - 1, x]) if y else 0
            c = int(rows[y - 1, x - bpp]) if y and x >= bpp else 0
            if mode == 0:
                predictor = 0
            elif mode == 1:
                predictor = a
            elif mode == 2:
                predictor = b
            elif mode == 3:
                predictor = (a + b) // 2
            else:
                p = a + b - c
                distances = (abs(p - a), abs(p - b), abs(p - c))
                predictor = (a, b, c)[distances.index(min(distances))]
            row[x] = (row[x] + predictor) & 255
        rows[y] = np.frombuffer(row, np.uint8)
    samples = np.frombuffer(rows.tobytes(), '>u2' if depth == 16 else np.uint8).reshape(h, w, channels)
    return samples.astype(np.uint16 if depth == 16 else np.uint8), profile, chunks


def tiff_rgb16(data):
    # Classic LE TIFF, one RGB unsigned16 chunky uncompressed strip; no invented camera metadata.
    h, w, _ = data.shape
    count = 10
    bits_offset = 8 + 2 + count * 12 + 4
    pixel_offset = bits_offset + 6
    fields = [(256, 4, 1, w), (257, 4, 1, h), (258, 3, 3, bits_offset),
              (259, 3, 1, 1), (262, 3, 1, 2), (273, 4, 1, pixel_offset),
              (277, 3, 1, 3), (278, 4, 1, h), (279, 4, 1, data.nbytes), (284, 3, 1, 1)]
    return (b'II*\0' + struct.pack('<IH', 8, count) +
            b''.join(struct.pack('<HHII', *field) for field in fields) + struct.pack('<IHHH', 0, 16, 16, 16) +
            data.astype('<u2').tobytes())


def lab(rgb):
    xyz = srgb_decode(rgb) @ np.array([[.4124564, .3575761, .1804375],
                                      [.2126729, .7151522, .0721750],
                                      [.0193339, .1191920, .9503041]]).T
    xyz /= [.95047, 1, 1.08883]
    delta = 6 / 29
    f = np.where(xyz > delta ** 3, np.cbrt(xyz), xyz / (3 * delta ** 2) + 4 / 29)
    return np.stack((116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])), -1)


def difference(actual, expected, maximum):
    a, b = actual.astype(np.float64), expected.astype(np.float64)
    error = a - b
    absolute = np.abs(error)
    rmse = float(np.sqrt(np.mean(error ** 2)))
    de = np.linalg.norm(lab(a / maximum) - lab(b / maximum), axis=-1)
    return {'max': int(absolute.max()), 'mae': float(absolute.mean()),
            'p99': float(np.quantile(absolute, .99)), 'rmse': rmse,
            'psnrDb': float(20 * math.log10(maximum / rmse)) if rmse else None,
            'signedMeanRGB': error.mean(axis=(0, 1)).tolist(),
            'fractionOverOneCode': float((absolute > 1).mean()),
            'deltaE76Mean': float(de.mean()), 'deltaE76P99': float(np.quantile(de, .99))}


def texture(data):
    # Descriptive only: real photos have no clean/noiseless or optically calibrated ground truth.
    y = data.astype(np.float64) @ np.array([.2126, .7152, .0722])
    center = y[1:-1, 1:-1]
    highpass = center - (y[:-2, 1:-1] + y[2:, 1:-1] + y[1:-1, :-2] + y[1:-1, 2:]) / 4
    return {'highpassRmsCode': float(np.sqrt(np.mean(highpass ** 2))),
            'horizontalGradientMeanCode': float(np.abs(np.diff(y, axis=1)).mean())}


def histogram(data, maximum):
    return {'blackFractionRGB': (data == 0).mean(axis=(0, 1)).tolist(),
            'whiteFractionRGB': (data == maximum).mean(axis=(0, 1)).tolist(),
            'uniqueCodesRGB': [int(np.unique(data[..., c]).size) for c in range(3)],
            'histogram256RGB': [np.histogram(data[..., c], bins=256, range=(0, maximum + 1))[0].tolist() for c in range(3)]}


def self_test():
    assert abs(float(exposure(128 / 255, 1)) * 255 - 175.55563) < .001
    assert abs(float(exposure(.5, 1)) - 1) > .3  # catches multiplication in encoded sRGB
    assert np.max(np.abs(srgb_encode(srgb_decode(np.linspace(0, 1, 1024))) - np.linspace(0, 1, 1024))) < 1e-12
    assert np.allclose(lab(np.array([1., 0, 0])), [53.2408, 80.0925, 67.2032], atol=.001)
    rgb = np.random.default_rng(123).integers(0, 65536, (9, 17, 3), dtype=np.uint16)
    blob = png_rgb16(rgb)
    decoded, _, _ = decode_png(blob)
    assert np.array_equal(rgb, decoded)
    # An independent decoder checks the PNG layout and high byte; Pillow discards RGB low bytes.
    assert np.array_equal(np.asarray(Image.open(io.BytesIO(blob))), (rgb >> 8).astype(np.uint8))
    assert np.array_equal(np.asarray(Image.open(io.BytesIO(tiff_rgb16(rgb)))), (rgb >> 8).astype(np.uint8))
    memory = io.BytesIO()
    Image.fromarray((rgb >> 8).astype(np.uint8)).save(memory, format='PNG')
    assert np.array_equal(decode_png(memory.getvalue())[0], rgb >> 8)
    broken = bytearray(blob)
    broken[-5] ^= 1
    try:
        decode_png(broken)
    except AssertionError:
        pass
    else:
        raise AssertionError('Decoder accepted corrupt CRC')
    assert difference(rgb, rgb, 65535)['max'] == 0
    assert difference(rgb.astype(np.int32) + 2, rgb, 65535)['mae'] == 2
    print('SELF-TEST PASS: sRGB exposure/roundtrip, D65 Lab, RGB16 PNG/TIFF, Pillow PNG, corrupt CRC, metric sensitivity')


def prepare(run, downloads):
    fixtures = run / 'fixtures'
    fixtures.mkdir()
    jobs, references, sources = [], {}, []

    def add(identifier, path, reference, kind):
        jobs.append({'id': identifier, 'path': path.relative_to(ROOT).as_posix(), 'kind': kind})
        refs = fixtures / (identifier + '-reference.npy')
        np.save(refs, reference)
        references[identifier] = refs.name

    ramp = np.tile(np.linspace(0, 65535, 1024).round().astype(np.uint16)[None, :, None], (16, 1, 3))
    ramp_path = fixtures / 'ramp16.png'
    ramp_path.write_bytes(png_rgb16(ramp))
    add('ramp16', ramp_path, ramp / 65535, 'synthetic-gray')
    grid = np.stack(np.meshgrid(np.arange(0, 256, 17), np.arange(0, 256, 17), np.arange(0, 256, 17), indexing='ij'), -1).reshape(64, 64, 3).astype(np.uint8)
    grid_path = fixtures / 'color-grid.png'
    Image.fromarray(grid).save(grid_path)
    add('color-grid', grid_path, grid / 255, 'synthetic-color')
    noise = np.random.default_rng(20261105).normal(0, 3, (128, 256, 1))
    edge = np.repeat(np.where(np.arange(256)[None, :, None] < 128, 64, 192) + noise, 3, axis=2)
    edge = np.clip(np.floor(edge + .5), 0, 255).astype(np.uint8)
    edge_path = fixtures / 'noise-edge.png'
    Image.fromarray(edge).save(edge_path)
    add('noise-edge', edge_path, edge / 255, 'synthetic-noise-edge')

    local = ROOT / 'work/assets/fronalpstock.jpg'
    if not local.exists():
        raise FileNotFoundError('Restore reviewed local work/assets/fronalpstock.jpg; never substitute silently')
    assert digest(local) == '5aa4bb3f5c51bc2f13ad3e7bb7f951884f355d2edc3f647295fd538476512156', 'Reviewed landscape source SHA changed'
    photos = [('fronalp', local, {'author': 'Hannes R筌ｌ윹t', 'license': 'CC BY-SA 3.0',
               'evidence': 'https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg',
               'note': 'Existing 1280x575 derivative of stitched panorama; not camera-original or 45MP test'})]
    cache = WORK / 'public-sources'
    for name, info in SAMPLES.items():
        path = cache / (name + '.png')
        if not path.exists():
            if not downloads:
                raise FileNotFoundError(f'{path}: use --download once after reviewing sources')
            from urllib.request import urlopen, Request
            cache.mkdir(exist_ok=True, parents=True)
            with urlopen(Request(info['url'], headers={'User-Agent': 'PhotoFrame-local-quality-research/1.0'}), timeout=30) as response:
                body = response.read(5 * 1024 * 1024 + 1)
            assert len(body) <= 5 * 1024 * 1024
            Image.open(io.BytesIO(body)).verify()
            with path.open('xb') as f:
                f.write(body)
        assert digest(path) == info['sha256'], f'Public source SHA changed: {name}'
        photos.append((name, path, info))
    for name, path, info in photos:
        im = ImageOps.exif_transpose(Image.open(path))
        icc = im.info.get('icc_profile')
        if icc:
            im = ImageCms.profileToProfile(im, ImageCms.ImageCmsProfile(io.BytesIO(icc)),
                                           ImageCms.createProfile('sRGB'), renderingIntent=1, outputMode='RGB')
        else:
            im = im.convert('RGB')
        rgb = np.asarray(im)
        assert max(im.size) <= 2048
        sources.append({'id': name, 'path': path.relative_to(ROOT).as_posix(), 'sha256': digest(path),
                        'size': list(im.size), 'hadIcc': bool(icc), **info})
        normalized = fixtures / (name + '-srgb.png')
        # No profile timestamp in fixture bytes; untagged RGB is explicitly sRGB in this test.
        Image.fromarray(rgb).save(normalized)
        add(name + '-srgb', normalized, rgb / 255, 'real-normalized')
        if name == 'fronalp':
            add(name + '-jpg', path, rgb / 255, 'real-jpeg-icc')
        if name == 'astronaut':
            tiff = fixtures / 'astronaut-derived16.tif'
            tiff.write_bytes(tiff_rgb16(rgb.astype(np.uint16) * 257))
            add('astronaut-derived16', tiff, rgb / 255, 'real-derived-tiff-not-native16')
    save_json(run / 'manifest.json', jobs)
    save_json(run / 'sources.json', sources)
    save_json(run / 'references.json', references)
    return jobs, sources


def contact_sheet(path, reference, neutral, ev1, reference_ev1):
    tiles = [('Pillow/lcms sRGB', reference), ('WASM neutral', neutral),
             ('Linear +1EV reference', reference_ev1), ('WASM +1EV', ev1)]
    w, h = 480, 290
    canvas = Image.new('RGB', (w * 2, (h + 30) * 2), '#222222')
    draw = ImageDraw.Draw(canvas)
    for i, (label, data) in enumerate(tiles):
        x, y = i % 2 * w, i // 2 * (h + 30)
        draw.text((x + 8, y + 8), label, fill='white')
        im = Image.fromarray(data)
        im.thumbnail((w, h), Image.Resampling.LANCZOS)
        canvas.paste(im, (x, y + 30))
    canvas.save(path)


def analyze(run, jobs, sources):
    output = run / 'output'
    engine = json.loads((output / 'engine.json').read_text(encoding='utf-8'))
    measured_wasm = engine['wasmSha256']
    references = json.loads((run / 'references.json').read_text())
    rows, checks, actuals = [], [], {}
    for result in engine['results']:
        name, ev = result['id'], result['ev']
        job = next(j for j in jobs if j['id'] == name)
        ref = np.load(run / 'fixtures' / references[name])
        expected = exposure(ref, ev)
        prefix = output / f'{name}-ev{ev}'
        rgba = np.fromfile(str(prefix) + '.rgba', np.uint8).reshape(result['height'], result['width'], 4)
        assert np.all(rgba[..., 3] == 255), name
        rgb8 = rgba[..., :3]
        png8 = Path(str(prefix) + '-u8.png')
        Image.fromarray(rgb8).save(png8)
        decoded8, _, _ = decode_png(png8.read_bytes())
        assert np.array_equal(decoded8, rgb8)
        assert np.array_equal(np.asarray(Image.open(png8)), rgb8)
        rgb16, icc, chunks = decode_png(Path(str(prefix) + '-u16.png').read_bytes())
        assert rgb16.shape == rgb8.shape and rgb16.dtype == np.uint16
        wic_path = Path(str(prefix) + '-u16.wic-rgb16le')
        if sys.platform == 'win32':
            wic = np.fromfile(wic_path, '<u2').reshape(rgb16.shape)
            assert np.array_equal(wic, rgb16), 'Independent WIC U16 samples differ'
        assert np.array_equal(np.asarray(Image.open(Path(str(prefix) + '-u16.png'))), (rgb16 >> 8).astype(np.uint8)), 'Pillow U16 high bytes differ'
        assert icc is not None, 'U16 output missing ICC'
        profile = ImageCms.ImageCmsProfile(io.BytesIO(icc))
        # Validate exported profile semantically through an independent CMM, not only its label.
        cms8 = ImageCms.profileToProfile(Image.fromarray(quantize(rgb16 / 65535, 255)), profile,
                                        ImageCms.createProfile('sRGB'), renderingIntent=1, outputMode='RGB')
        icc_error = int(np.abs(np.asarray(cms8).astype(int) - quantize(rgb16 / 65535, 255).astype(int)).max())
        assert icc_error <= 1, f'Export ICC is not sRGB-compatible: {icc_error}'
        assert digest(ROOT / result['source']) == result['inputSha256']
        err8 = difference(rgb8, quantize(expected, 255), 255)
        err16 = difference(rgb16, quantize(expected, 65535), 65535)
        row = {**result, 'kind': job['kind'], 'reference8': err8, 'reference16': err16,
               'u8SavedSha256': digest(png8), 'iccSrgbMax8': icc_error, 'pngChunks': chunks,
               'histogram8': histogram(rgb8, 255), 'histogram16': histogram(rgb16, 65535),
               'textureActual8': texture(rgb8), 'textureReference8': texture(quantize(expected, 255)),
               'u8VsQuantizedU16': difference(rgb8, quantize(rgb16 / 65535, 255), 255)}
        linear = srgb_decode(ref) * 2 ** ev
        in_gamut = np.all((linear >= 1e-4) & (linear <= 1 - 1e-4), axis=2)
        row['inGamutPixelFraction'] = float(in_gamut.mean())
        row['inGamutReferenceMax8'] = int(np.abs(rgb8.astype(int) - quantize(expected, 255).astype(int))[in_gamut].max()) if in_gamut.any() else None
        row['outOfGamutPixelFraction'] = float(np.any((linear < 0) | (linear > 1), axis=2).mean())
        expected8 = quantize(expected, 255)
        row['referenceClipping8'] = {'blackFractionRGB': (expected8 == 0).mean(axis=(0, 1)).tolist(),
                                      'whiteFractionRGB': (expected8 == 255).mean(axis=(0, 1)).tolist()}
        worst = np.abs(rgb8.astype(int) - expected8.astype(int)).max(axis=2)
        y, x = np.unravel_index(np.argmax(worst), worst.shape)
        row['largestDifferenceSample'] = {'x': int(x), 'y': int(y), 'sourceSrgb': ref[y, x].tolist(),
                                          'linearAfterExposure': linear[y, x].tolist(),
                                          'reference8': expected8[y, x].tolist(), 'actual8': rgb8[y, x].tolist()}
        if name == 'noise-edge':
            row['noiseEdge'] = {label: {'leftPatchStd8': float(array[8:-8, 8:120, 0].std()),
                                       'stepContrast8': float(array[8:-8, 136:-8, 0].mean() - array[8:-8, 8:120, 0].mean())}
                                for label, array in [('actual', rgb8), ('reference', expected8)]}
        if ev == 0 and job['kind'] != 'real-jpeg-icc':
            checks.append({'check': name + '-neutral8', 'pass': err8['max'] <= 1, 'criterion': 'Lossless neutral max8<=1'})
        if in_gamut.any() and job['kind'] != 'real-jpeg-icc':
            checks.append({'check': f'{name}-ev{ev}-in-gamut', 'pass': row['inGamutReferenceMax8'] <= 1,
                           'criterion': 'Linear RGB inside [0.0001,0.9999], max8<=1'})
        if name == 'ramp16':
            row['rampMonotonic'] = bool(np.all(np.diff(rgb16[0, :, :].astype(int), axis=0) >= 0))
            row['graySpreadMax16'] = int(np.ptp(rgb16.astype(int), axis=2).max())
            # Predeclared basic photometric checks; color gamut behavior remains an observation.
            passed = err8['max'] <= 1 and err16['max'] <= 16 and row['rampMonotonic'] and row['graySpreadMax16'] <= 16
            passed = passed and min(row['histogram16']['uniqueCodesRGB']) > 256
            checks.append({'check': f'gray-ramp-ev{ev}', 'pass': passed,
                           'criterion': 'max8<=1, max16<=16, monotonic, gray channel spread<=16, U16 unique levels>256'})
        rows.append(row)
        actuals[name, ev] = rgb8
    for source in sources:
        name = source['id'] + '-srgb'
        ref = np.load(run / 'fixtures' / references[name])
        contact_sheet(output / (source['id'] + '-sheet.png'), quantize(ref, 255), actuals[name, 0],
                      actuals[name, 1], quantize(exposure(ref, 1), 255))
        # Center 256x256 crops are kept at 1:1. They are not resized or AI generated.
        rgb = actuals[name, 1]
        y, x = max(0, (rgb.shape[0] - 256) // 2), max(0, (rgb.shape[1] - 256) // 2)
        crops = [quantize(ref, 255), actuals[name, 0], quantize(exposure(ref, 1), 255), rgb]
        Image.fromarray(np.concatenate([a[y:y + 256, x:x + 256] for a in crops], axis=1)).save(output / (source['id'] + '-crops.png'))
    for source in sources:
        assert digest(ROOT / source['path']) == source['sha256'], 'Original changed'
    for filename, expected_sha in engine['pkgSha256'].items():
        assert digest(ROOT / engine['pkgPath'] / filename) == expected_sha, 'Measured pkg changed'
    checks.append({'check': 'all-source-sha-unchanged', 'pass': True})
    checks.append({'check': 'all-u8-disk-roundtrip-and-u16-decode-icc', 'pass': True})
    checks.append({'check': 'independent-windows-wic-rgb48', 'pass': True, 'performed': sys.platform == 'win32'})
    # Preserve output hashes independently of timing and absolute paths for subsequent runs.
    fingerprints = {f"{r['id']}-ev{r['ev']}": {k: r[k] for k in
                    ('inputSha256', 'settings', 'rgbaSha256', 'png16Sha256', 'u8SavedSha256', 'reference8', 'reference16')} for r in rows}
    report = {'createdUtc': datetime.now(timezone.utc).isoformat(), 'wasmSha256': measured_wasm, 'isOriginalBaselineWasm': measured_wasm == PINNED_WASM,
              'pkgSha256': engine['pkgSha256'], 'pkgPath': engine['pkgPath'],
              'environment': {'python': platform.python_version(), 'pillow': PIL.__version__,
                              'numpy': np.__version__, 'lcms': ImageCms.core.littlecms_version,
                              'node': subprocess.check_output(['node', '--version'], text=True).strip(),
                              'externalEditors': {n: shutil.which(n) for n in ['darktable-cli', 'rawtherapee-cli', 'magick']}},
              'checks': checks, 'sources': sources, 'results': rows,
              'interpretation': 'Reference differences are observations, not Lightroom equivalence. Real-photo highpass/gradient are texture descriptors, not sensor noise or optical MTF.'}
    save_json(run / 'report.json', report)
    save_json(run / 'fingerprints.json', fingerprints)
    return report, fingerprints



def analyze_original_u16(run, sources):
    output = run / 'output'
    engine = json.loads((output / 'original-u16-engine.json').read_text(encoding='utf-8'))
    rows = []
    for result in engine['results']:
        prefix = output / f"original-{result['id']}-ev{result['ev']}"
        current_path, legacy_path = Path(str(prefix) + '-u16.png'), Path(str(prefix) + '-legacy-u16.png')
        current, icc, chunks = decode_png(current_path.read_bytes())
        legacy, legacy_icc, _ = decode_png(legacy_path.read_bytes())
        expected_shape = (result['height'], result['width'], 3)
        assert current.shape == legacy.shape == expected_shape and current.dtype == np.uint16
        wic = np.fromfile(Path(str(prefix) + '-u16.wic-rgb16le'), '<u2').reshape(expected_shape)
        legacy_wic = np.fromfile(Path(str(prefix) + '-legacy-u16.wic-rgb16le'), '<u2').reshape(expected_shape)
        assert np.array_equal(wic, current) and np.array_equal(legacy_wic, legacy), 'WIC RGB48 sample mismatch'
        assert icc and legacy_icc, 'Missing original/legacy ICC'
        profile = ImageCms.ImageCmsProfile(io.BytesIO(icc))
        quantized = quantize(current / 65535, 255)
        cms = ImageCms.profileToProfile(Image.fromarray(quantized), profile, ImageCms.createProfile('sRGB'),
                                        renderingIntent=1, outputMode='RGB')
        icc_max = int(np.abs(np.asarray(cms).astype(int) - quantized.astype(int)).max())
        assert icc_max <= 1, 'Original U16 profile differs from sRGB'
        rgba = np.fromfile(Path(str(prefix) + '.rgba'), np.uint8).reshape(result['height'], result['width'], 4)
        assert np.all(rgba[..., 3] == 255)
        render_error = difference(quantized, rgba[..., :3], 255)
        old_error = difference(current, legacy, 65535)
        assert render_error['max'] <= 1, 'Original U16 vs render_settings8192 exceeds one quantized code'
        assert result['cacheAfterExport'] == 0, 'Original U16 cache remains after valid export'
        source = next(s for s in sources if s['id'] == result['id'])
        assert [result['width'], result['height']] == source['size'], 'Original dimensions changed'
        assert digest(ROOT / result['source']) == source['sha256'] == result['inputSha256']
        rows.append({**result, 'decodedDepth': 16, 'decodedSize': [current.shape[1], current.shape[0]],
                     'wicAllSamplesExact': True, 'iccSha256': hashlib.sha256(icc).hexdigest(),
                     'iccName': ImageCms.getProfileName(profile).strip(), 'iccSrgbMax8': icc_max,
                     'iccMatchesLegacy': icc == legacy_icc, 'pngChunks': chunks,
                     'vsRenderSettings8192Quantized8': render_error, 'vsLegacyExport16': old_error,
                     'pngBytesMatchLegacy': current_path.read_bytes() == legacy_path.read_bytes()})
    recovery = engine['recovery']
    assert recovery['rejected'] and recovery['cacheBeforeInvalid'] > 0 and recovery['cacheAfterInvalid'] == 0
    assert recovery['cacheAfterRecovery'] == 0 and recovery['expectedPng16Sha256'] == recovery['recoveredPng16Sha256']
    recovery_prefix = output / f"original-{recovery['id']}-ev{recovery['ev']}-recovered-u16"
    recovered, _, _ = decode_png(Path(str(recovery_prefix) + '.png').read_bytes())
    recovered_wic = np.fromfile(Path(str(recovery_prefix) + '.wic-rgb16le'), '<u2').reshape(recovered.shape)
    assert np.array_equal(recovered, recovered_wic), 'Recovery WIC samples differ'
    report = {'results': rows, 'recovery': {**recovery, 'wicAllSamplesExact': True},
              'conditions': len(rows), 'photos': len(sources),
              'realPhotoOver4096Available': any(max(s['size']) > 4096 for s in sources),
              'scope': 'Exact three reviewed source files, EV0/+1; no new downloads, no >4K real photo, no composition or frame'}
    save_json(run / 'original-u16-report.json', report)
    print(f"ORIGINAL U16: {len(rows)}/{len(rows)} WIC/size/ICC/source SHA/render8192 checks passed; invalid/cache0/recovery passed")
    return report

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('--download', action='store_true', help='GET only the two reviewed public sources, once')
    parser.add_argument('--run', help='New directory name under work/photo-quality; never overwrites')
    parser.add_argument('--pkg', default='packages/lightcraft-bridge/pkg', help='Measured pkg directory; current product or preserved baseline')
    parser.add_argument('--original-u16', action='store_true', help='Also test current original U16 API on the three actual source files (Windows WIC required)')
    parser.add_argument('--baseline', type=Path, help='Compare output SHA and reference metrics against a reviewed fingerprint file')
    args = parser.parse_args()
    self_test()
    if args.original_u16 and (sys.platform != 'win32' or args.download):
        parser.error('--original-u16 requires Windows WIC and existing sources; do not combine with --download')
    if args.self_test:
        return
    WORK.mkdir(exist_ok=True, parents=True)
    name = args.run or datetime.now().strftime('run-%Y%m%d-%H%M%S')
    assert name and all(c.isascii() and (c.isalnum() or c in '-_') for c in name)
    run = WORK / name
    run.mkdir()  # Existing results, including failed runs, remain intact.
    jobs, sources = prepare(run, args.download)
    command = ['node', str(ROOT / 'tools/photo-quality/render.mjs'), str(run / 'manifest.json'), str(run / 'output'), args.pkg]
    if args.original_u16:
        original_manifest = run / 'original-manifest.json'
        save_json(original_manifest, [{'id': s['id'], 'path': s['path'], 'sha256': s['sha256']} for s in sources])
        command.append(str(original_manifest))
    with (run / 'render.log').open('x', encoding='utf-8') as log:
        subprocess.run(command, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=180)
    if sys.platform == 'win32':
        with (run / 'wic.log').open('x', encoding='utf-8') as log:
            subprocess.run(['pwsh', '-NoProfile', '-File', str(ROOT / 'tools/photo-quality/verify-wic.ps1'),
                            '-OutputDirectory', str(run / 'output')], stdout=log, stderr=subprocess.STDOUT, check=True, timeout=90)
    report, fingerprints = analyze(run, jobs, sources)
    if args.baseline:
        previous = json.loads(args.baseline.read_text(encoding='utf-8-sig'))
        matches = fingerprints == previous
        save_json(run / 'baseline-comparison.json', {'baseline': str(args.baseline), 'exactShaAndMetrics': matches})
        if not matches:
            raise AssertionError('Baseline changed: inspect report/fingerprints; do not replace baseline automatically')
    if args.original_u16:
        analyze_original_u16(run, sources)
    for row in report['results']:
        print(f"{row['id']} EV{row['ev']}: max8={row['reference8']['max']} MAE8={row['reference8']['mae']:.6f} max16={row['reference16']['max']} DE76={row['reference8']['deltaE76Mean']:.4f}")
    print('REPORT', run.relative_to(ROOT).as_posix(),
          f"checks={sum(c['pass'] for c in report['checks'])}/{len(report['checks'])}",
          'baseline=exact' if args.baseline else 'baseline=not-compared')
    if not all(c['pass'] for c in report['checks']):
        raise SystemExit('QUALITY CHECK FAILED: report preserved; engine was not changed')


if __name__ == '__main__':
    main()
