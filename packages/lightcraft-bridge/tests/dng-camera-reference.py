"""Independent LibRaw observations for SHA-verified public research files, not product admission."""
import argparse
import hashlib
import json
import platform
from pathlib import Path

import numpy as np
import rawpy
from PIL import Image


def sha(data):
    return hashlib.sha256(data).hexdigest()


def inspect(source, expected_sha, output, exposure_ev=0):
    before = source.read_bytes()
    if len(before) > 20 * 1024 * 1024 or sha(before) != expected_sha:
        raise ValueError("Public source size/checksum mismatch")
    output.mkdir(parents=True, exist_ok=True)
    with rawpy.imread(str(source)) as raw:
        # These reviewed small public fixtures are not an untrusted-file admission path.
        sensor = raw.raw_image.copy()
        if sensor.size > 4_000_000 or sensor.dtype != np.uint16 or sensor.ndim != 2:
            raise ValueError("Outside the small Bayer research corpus")
        packed = sensor.astype('<u2', copy=False).tobytes()
        (output / 'sensor.u16le').write_bytes(packed)
        facts = {
            'source': source.name, 'sourceSha256': sha(before), 'sourceBytes': len(before),
            'versions': {'python': platform.python_version(), 'rawpy': rawpy.__version__,
                         'libraw': rawpy.libraw_version, 'numpy': np.__version__},
            'sizes': raw.sizes._asdict(), 'sensorShape': list(sensor.shape),
            'sensorSha256': sha(packed), 'sensorMin': int(sensor.min()), 'sensorMax': int(sensor.max()),
            'rawPattern': None if raw.raw_pattern is None else raw.raw_pattern.tolist(),
            'colorDescription': raw.color_desc.decode('ascii'), 'blackLevel': raw.black_level_per_channel,
            'whiteLevel': raw.white_level, 'cameraWhiteLevel': raw.camera_white_level_per_channel,
            'cameraWb': raw.camera_whitebalance, 'daylightWb': raw.daylight_whitebalance,
            'rgbXyzMatrix': raw.rgb_xyz_matrix.tolist(),
        }
        rgb = raw.postprocess(demosaic_algorithm=rawpy.DemosaicAlgorithm.AHD,
                              use_camera_wb=True, use_auto_wb=False, no_auto_bright=True,
                              adjust_maximum_thr=0, output_color=rawpy.ColorSpace.sRGB,
                              output_bps=16, gamma=(2.4, 12.92), user_flip=0,
                              exp_shift=2 ** exposure_ev, exp_preserve_highlights=0)
        (output / 'srgb16.u16le').write_bytes(rgb.astype('<u2', copy=False).tobytes())
        preview = Image.fromarray((rgb >> 8).astype(np.uint8))
        preview.save(output / 'reference.png')
        facts['render'] = {
            'shape': list(rgb.shape), 'sha256': sha(rgb.astype('<u2', copy=False).tobytes()),
            'settings': 'AHD, camera WB, no auto bright, adjust maximum=0, sRGB gamma(2.4,12.92), U16, no rotation',
            'exposureEv': exposure_ev,
            'zeroFractionByChannel': (rgb == 0).mean(axis=(0, 1)).tolist(),
            'clippedFractionByChannel': (rgb == 65535).mean(axis=(0, 1)).tolist(),
            'scope': 'Independent renderer observation; different scaling/processing, not colorimetric ground truth or a pixel-equality oracle',
        }
    assert source.read_bytes() == before, 'Source changed'
    facts['sourceUnchanged'] = True
    (output / 'facts.json').write_text(json.dumps(facts, indent=2) + '\n', encoding='utf-8')
    return {'source': source.name, 'sensor': facts['sensorShape'], 'render': facts['render']['shape'],
            'sourceUnchanged': True, 'sensorSha256': facts['sensorSha256']}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('expected_sha256')
    parser.add_argument('output', type=Path)
    parser.add_argument('--exposure-ev', type=float, default=0,
                        help='Explicit comparison exposure; never inferred from image brightness')
    args = parser.parse_args()
    if not -2 <= args.exposure_ev <= 3:
        parser.error('LibRaw comparison exposure must be -2..3 EV')
    print(json.dumps(inspect(args.source, args.expected_sha256, args.output, args.exposure_ev)))
