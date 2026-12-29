"""Prepare chart crops from the public 800t-emulation camera/scan pairs."""

import argparse
import hashlib
import json
import pickletools
from pathlib import Path
from struct import unpack

import numpy as np
import rawpy
from PIL import Image


PAIRS = {
    "te226": ("P1480487.RW2", "A002382raphael-R1-20-21.TIF", 2, "TE226_G81.ccr", "TE226_800t.ccr", 5, 9, 260, 47),
    "paper": ("P1480476.RW2", "A002382raphael-R1-31-32.TIF", 3, "bluelight_patches1_g81.ccr",
              "bluelight_patches1_800t.ccr", 3, 8, 180, 60),
    "paper-2": ("P1480470.RW2", "A002382raphael-R1-35-36.TIF", 3, "bluelight_patches2_g81.ccr",
                "bluelight_patches2_800t.ccr", 3, 8, 180, 60),
    "paper-3": ("P1480471.RW2", "A002382raphael-R1-33-34.TIF", 3, "bluelight_patches3_g81.ccr",
                "bluelight_patches3_800t.ccr", 3, 8, 180, 60),
    "paper-4": ("P1480475.RW2", "A002382raphael-R1-32-33.TIF", 3, "bluelight_patches4_g81.ccr",
                "bluelight_patches4_800t.ccr", 3, 8, 180, 60),
}


def read_corners(path):
    # Inspect the eight numeric literals without deserializing executable pickle objects.
    scalars = [unpack("<d", value)[0] for opcode, value, _ in pickletools.genops(path.read_bytes())
               if opcode.name == "SHORT_BINBYTES" and len(value) == 8]
    if len(scalars) != 8 or not np.isfinite(scalars).all():
        raise ValueError(f"Expected four finite x/y positions: {path}")
    return np.array(scalars).reshape(4, 2)


def patch_boxes(corners, rows, columns, side, gap):
    matrix, result = [], []
    for (u, v), (x, y) in zip(((0, 0), (1, 0), (0, 1), (1, 1)), corners):
        matrix.extend(([u, v, 1, 0, 0, 0, -u*x, -v*x], [0, 0, 0, u, v, 1, -u*y, -v*y]))
        result.extend((x, y))
    mapping = np.append(np.linalg.solve(matrix, result), 1).reshape(3, 3)
    pitch = side + gap
    boxes = []
    for row in range(rows):
        for column in range(columns):
            u = (column * pitch + side / 2) / (columns * pitch - gap)
            v = (row * pitch + side / 2) / (rows * pitch - gap)
            x, y, scale = mapping @ [u, v, 1]
            boxes.append([round(x / scale) - 20, round(y / scale) - 20, 40, 40])
    return boxes


def crop(image, corners, destination, icc=None):
    x, y = corners.T
    offset = np.array([max(0, int(min(x)) - 30), max(0, int(min(y)) - 30)])
    region = (*map(int, offset), min(image.width, int(max(x)) + 31), min(image.height, int(max(y)) + 31))
    image.crop(region).save(destination, icc_profile=icc)
    return corners - offset


def prepare(source, output, scene, white_balance_reference):
    raw_name, scan_name, exposure, raw_corners, scan_corners, rows, columns, side, gap = PAIRS[scene]
    raw_file, scan_file = source / raw_name, source / scan_name
    fixed_balance = None
    balance_sha256 = None
    if white_balance_reference:
        balance_sha256 = hashlib.sha256(white_balance_reference.read_bytes()).hexdigest()
        with rawpy.imread(str(white_balance_reference)) as reference_raw:
            r, g, b, g2 = reference_raw.camera_whitebalance
            fixed_balance = [r, g, b, g2 or g]
    output.mkdir(parents=True, exist_ok=False)
    with rawpy.imread(str(raw_file)) as raw:
        camera_balance = raw.camera_whitebalance
        balance = {"user_wb": fixed_balance} if fixed_balance else {"use_camera_wb": True}
        pixels = raw.postprocess(output_color=rawpy.ColorSpace.sRGB, output_bps=8, no_auto_bright=True,
                                 exp_shift=exposure, user_flip=0, gamma=(2.4, 12.92), **balance)
    digital = crop(Image.fromarray(pixels), read_corners(source / raw_corners), output / "digital.png")
    with Image.open(scan_file) as scan:
        if scan.mode != "RGB" or scan.tag_v2.get(258) != (8, 8, 8) or not scan.info.get("icc_profile"):
            raise ValueError(f"Expected an RGB8 scan with an ICC profile: {scan_file}")
        reference = crop(scan, read_corners(source / scan_corners), output / "reference.png", scan.info["icc_profile"])
    images = {
        "reference": {"file": "reference.png", "original": scan_name},
        "digital": {"file": "proof/neutral.png", "untaggedSpace": "srgb", "original": raw_name},
        "cinestill": {"file": "proof/cinestill-800t-v1.png", "untaggedSpace": "srgb"},
        "vision3": {"file": "proof/kodak-vision3-500t-v1.png", "untaggedSpace": "srgb"},
    }
    patches = []
    for index, (ref, before) in enumerate(zip(patch_boxes(reference, rows, columns, side, gap),
                                              patch_boxes(digital, rows, columns, side, gap))):
        row, column = divmod(index, columns)
        patches.append({"id": f"row {row + 1}, col {column + 1}", "boxes": {
            "reference": ref, "digital": before, "cinestill": before, "vision3": before}})
    report = {
        "scene": f"CineStill 800T, 800t-emulation {scene} chart",
        "provenance": "The source notebook links the chart captures. The film scan has an embedded ICC. "
                      "The RAW was developed to sRGB with the documented white balance and the notebook's linear exposure multiplier; "
                      "the notebook trains from camera RGB. Lab processing and the chart illuminant are incompletely documented.",
        "rawpy": rawpy.__version__, "libraw": list(rawpy.libraw_version), "rawExposureMultiplier": exposure,
        "whiteBalance": {"mode": "fixed RAW reference" if fixed_balance else "camera",
                         "coefficients": fixed_balance or camera_balance,
                         "reference": white_balance_reference.name if white_balance_reference else None,
                         "referenceSha256": balance_sha256},
        "sourceSha256": {name: hashlib.sha256((source / name).read_bytes()).hexdigest()
                         for name in (raw_name, scan_name, raw_corners, scan_corners)},
        "images": images, "patches": patches,
    }
    (output / "chart.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("scene", choices=PAIRS)
    parser.add_argument("--white-balance-reference", type=Path,
                        help="Use the camera white balance from a RAW file captured by the same camera")
    args = parser.parse_args()
    prepare(args.source, args.output, args.scene, args.white_balance_reference)
