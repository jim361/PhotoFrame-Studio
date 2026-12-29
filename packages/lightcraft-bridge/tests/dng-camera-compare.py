"""Compare reviewed public research files; renderer differences are observations, not a color oracle."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def rgb(path, shape):
    data = np.fromfile(path, dtype='<u2')
    assert data.size == int(np.prod(shape)), str(path)
    return data.reshape(shape)


def summary(data):
    return {
        'zeroFractionByChannel': (data == 0).mean(axis=(0, 1)).tolist(),
        'whiteFractionByChannel': (data == 65535).mean(axis=(0, 1)).tolist(),
        'meanByChannel': data.mean(axis=(0, 1)).tolist(),
        'p01ByChannel': np.quantile(data, .01, axis=(0, 1)).tolist(),
        'p99ByChannel': np.quantile(data, .99, axis=(0, 1)).tolist(),
    }


def difference(a, b):
    error = a.astype(np.float64) - b
    absolute = np.abs(error)
    return {'maxU16': int(absolute.max()), 'meanU16': float(absolute.mean()),
            'p99U16': float(np.quantile(absolute, .99)),
            'rmseU16': float(np.sqrt(np.mean(error ** 2))),
            'meanByChannel': absolute.mean(axis=(0, 1)).tolist(),
            'scope': 'Different renderers; no pass/fail threshold or color-accuracy claim'}


def sheet(path, items):
    # Diagnostic contact sheet only. Measurements always use the full U16 arrays.
    tile_w, tile_h, label_h = 768, 432, 40
    canvas = Image.new('RGB', (tile_w * 2, (tile_h + label_h) * 2), '#15171a')
    draw = ImageDraw.Draw(canvas)
    for i, (label, data) in enumerate(items):
        x, y = (i % 2) * tile_w, (i // 2) * (tile_h + label_h)
        draw.text((x + 12, y + 12), label, fill='white')
        preview = Image.fromarray((data >> 8).astype(np.uint8))
        preview.thumbnail((tile_w, tile_h), Image.Resampling.LANCZOS)
        canvas.paste(preview, (x, y + label_h))
    canvas.save(path)


def compare(root, output, sensor_only):
    manifest = read_json(Path(__file__).with_name('dng-camera-sources.json'))
    research = root / 'work/engine-research'
    output.mkdir(parents=True, exist_ok=True)
    observations = []
    for source in manifest['samples']:
        sample_id = source['id']
        native_dir = research / f'dng-camera-probe/output-{sample_id}'
        ref_dir = research / f'camera-dng/reference-{sample_id}'
        original = root / source['localPath']
        assert digest(original) == source['sha256'], f'{sample_id}: source SHA'
        if not (native_dir / 'raw-u16le.bin').exists():
            observations.append({'id': sample_id, 'status': 'native sensor dump unavailable'})
            continue
        native, reference = native_dir / 'raw-u16le.bin', ref_dir / 'sensor.u16le'
        a, b = np.fromfile(native, dtype='<u2'), np.fromfile(reference, dtype='<u2')
        assert a.shape == b.shape, f'{sample_id}: sensor shape'
        delta = np.abs(a.astype(np.int32) - b)
        item = {'id': sample_id, 'sourceSha256': source['sha256'], 'samples': int(a.size),
                'differentSamples': int(np.count_nonzero(delta)), 'maxU16': int(delta.max()),
                'nativeSha256': digest(native), 'librawSha256': digest(reference),
                'versions': read_json(ref_dir / 'facts.json')['versions'],
                'scope': 'Full sensor, post-LUT if present; before black subtraction and demosaic'}
        assert not item['differentSamples'], f'{sample_id}: sensor mismatch: {item}'
        observations.append(item)
    report = {'sensor': observations, 'scope': 'Reviewed corpus only; not general camera compatibility'}
    if not sensor_only:
        assert all('differentSamples' in item for item in observations), 'Incomplete native sensor corpus'
        # This first accepted camera's full-sensor LibRaw output needs the DNG DefaultCrop.
        native = read_json(research / 'dng-camera-probe/output-2433/facts.json')
        crop, active = native['probe']['crop'], native['probe']['active_area']
        x, y = active['x'] + crop['x'], active['y'] + crop['y']
        w, h = crop['width'], crop['height']
        shape = (h, w, 3)
        wasm_dir = research / 'camera-dng/wasm-2433'
        proof = read_json(wasm_dir / 'result.json')
        assert proof['originalPreserved'] and proof['asShotRestored'] and proof['invalidRequestRecovery']
        assert proof['facts']['baselineExposure'] == 2.1
        normal = rgb(wasm_dir / 'neutral-srgb16.u16le', shape)
        recovered = rgb(wasm_dir / 'without-baseline-srgb16.u16le', shape)

        def reference(directory, expected_ev):
            facts = read_json(directory / 'facts.json')
            assert facts['sizes']['top_margin'] == facts['sizes']['left_margin'] == 0
            assert facts['render'].get('exposureEv', 0) == expected_ev
            data = rgb(directory / 'srgb16.u16le', facts['render']['shape'])
            result = data[y:y+h, x:x+w]
            assert result.shape == shape
            return result

        libraw = reference(research / 'camera-dng/reference-2433', 0)
        libraw_baseline = reference(research / 'camera-dng/reference-2433-baseline', 2.1)
        clipped = normal == 65535
        recovered_count = int(np.count_nonzero(clipped & (recovered < 65535)))
        assert recovered_count > 0, 'Reviewed sample should recover display-clipped highlights'
        working = np.fromfile(research / 'dng-camera-probe/output-2433/working-rec2020-f32le.bin', dtype='<f4')
        assert np.isfinite(working).all()
        report['blackmagic'] = {
            'shape': list(shape), 'cropSensorOrigin': [x, y],
            'baselineExposureEv': 2.1, 'compensatedExposureEv': -2.1,
            'nativeWorkingLinearRec2020Range': [float(working.min()), float(working.max())],
            'nativeWorkingAboveOneChannels': int(np.count_nonzero(working > 1)),
            'recoveredDisplayClippedChannels': recovered_count,
            'normal': summary(normal), 'compensated': summary(recovered),
            'librawZeroEv': summary(libraw), 'librawPlus2Point1Ev': summary(libraw_baseline),
            'sameExposureZeroEvDifference': difference(recovered, libraw),
            'sameExposurePlus2Point1EvDifference': difference(normal, libraw_baseline),
            'nativeWasm': proof['nativeWasm'], 'wasmSha256': proof['wasmSha256'],
            'limitations': 'No calibrated scene/illumination reference; no DeltaE, MTF, or Android claim. '
                           'LibRaw and LightCraft use different color/demosaic processing. '
                           'BaselineExposure is explicit metadata, not auto brightness.'}
        sheet(output / 'blackmagic-exposure-comparison.png', [
            ('LightCraft WASM | DNG baseline +2.1 EV', normal),
            ('LibRaw | explicit +2.1 EV', libraw_baseline),
            ('LightCraft WASM | user exposure -2.1 EV', recovered),
            ('LibRaw | explicit 0 EV', libraw)])
        # Original pixels in three regions, without contrast or color enhancement.
        regions = [('Clouds', 600, 60), ('Grass', 700, 360), ('Rock', 900, 750)]
        for label, rx, ry in regions:
            a, b = recovered[ry:ry+216, rx:rx+384], libraw[ry:ry+216, rx:rx+384]
            sheet(output / f'detail-{label.lower()}.png', [
                (f'LightCraft {label} | 100%', a), (f'LibRaw {label} | 100%', b),
                ('LightCraft | nearest-neighbor 2x', np.repeat(np.repeat(a, 2, 0), 2, 1)),
                ('LibRaw | nearest-neighbor 2x', np.repeat(np.repeat(b, 2, 0), 2, 1))])
    (output / 'comparison.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--sensor-only', action='store_true')
    args = parser.parse_args()
    compare(args.root, args.output, args.sensor_only)
