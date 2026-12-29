"""Independent file/ICC/quality checks for actual WASM export proof artifacts."""
import hashlib
import io
import json
import subprocess
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageCms, JpegImagePlugin

root = Path(__file__).resolve().parents[2]
directory = Path(sys.argv[1]).resolve()
assert directory.is_relative_to(root / 'work/export-formats')
report_path = directory / 'independent.json'
assert not report_path.exists(), 'Use a new proof directory, preserve prior results'
manifest = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
subprocess.run(['pwsh', '-NoProfile', '-File', str(root / 'tools/photo-quality/verify-export-formats.ps1'), '-Directory', str(directory)], check=True)
wic = json.loads((directory / 'wic.json').read_text(encoding='utf-8-sig'))
rows = []
for row in manifest['results']:
    name, width, height = row['id'], row['width'], row['height']
    assert name and all(c.isalnum() or c == '-' for c in name)
    rgba = np.fromfile(directory / (name + '.rgba'), np.uint8).reshape(height, width, 4)
    assert np.all(rgba[..., 3] == 255)
    with Image.open(directory / (name + '-u16.png')) as png:
        profile_bytes = png.info['icc_profile']
    for extension in ('jpg', 'tif'):
        path = directory / (name + '.' + extension)
        assert hashlib.sha256(path.read_bytes()).hexdigest() == row['files'][extension]['sha256']
        with Image.open(path) as image:
            assert image.size == (width, height) and image.mode == 'RGB'
            assert image.info['icc_profile'] == profile_bytes
            profile = ImageCms.ImageCmsProfile(io.BytesIO(profile_bytes))
            assert ImageCms.getProfileName(profile).strip() == 'sRGB'
            pixels = np.asarray(image)
            converted = np.asarray(ImageCms.profileToProfile(image, profile, ImageCms.createProfile('sRGB'), outputMode='RGB', renderingIntent=1))
            assert np.max(np.abs(converted.astype(np.int16) - pixels.astype(np.int16))) <= 1
            if extension == 'tif':
                assert tuple(image.tag_v2[258]) == (16, 16, 16)
                assert image.tag_v2[259] in (8, 32946) and image.tag_v2[317] == 2
                assert image.n_frames == 1 and 34675 in image.tag_v2
                assert next(x for x in wic if x['id'] == name and x['extension'] == 'tif')['tiffSamplesMatchPng']
                metric = {'allU16SamplesMatchPng': True}
            else:
                assert JpegImagePlugin.get_sampling(image) == 0, 'Expected 4:4:4'
                assert image.getexif().get(274, 1) == 1, 'Already oriented output must not reapply orientation'
                delta = np.abs(pixels.astype(np.int16) - rgba[..., :3].astype(np.int16))
                metric = {'meanAbsolute8': float(delta.mean()), 'max8': int(delta.max()), 'p99_8': float(np.percentile(delta, 99))}
                # A bounded encoding regression on these known fixtures, not a perceptual quality score.
                assert metric['meanAbsolute8'] < 3, metric
            rows.append({'id': name, 'format': extension, 'width': width, 'height': height, 'icc': 'sRGB', **metric})
report_path.write_text(json.dumps({'status': 'PASS', 'wasmSha256': manifest['wasmSha256'], 'results': rows}, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'status': 'PASS', 'outputs': len(rows), 'report': str(report_path)}))
