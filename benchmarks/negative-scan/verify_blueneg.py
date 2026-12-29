"""Reproduce the single blue-intact NPH400 experiment on local BlueNeg files.

Copyrighted by Tien-Tsin Wong. The files and their derivatives stay local.
Install numpy==2.2.6 tifffile==2025.5.10 opencv-python-headless==4.12.0.88.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from time import perf_counter

import cv2
import numpy as np
import tifffile


SAMPLE = "19960812D-14-las-vegas"
SCAN_SHA256 = "0f148e1be107bbee546eefd1b6710405a9066e298be5cab70bc7529cf3c5b7e5"
PRINT_SHA256 = "632217010e5087f95fe4b0884ac6af5a9d60f7a0dd4ac706424cb5230bfb3deb"


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def geometry_image(rgb):
    gray = cv2.cvtColor(rgb.astype(np.float32) / 65535, cv2.COLOR_RGB2GRAY)
    lo, hi = np.percentile(gray, [2, 98])
    return np.rint(np.clip((gray - lo) / (hi - lo), 0, 1) * 255).astype(np.uint8)


def align_print(print_rgb, positive):
    cv2.setRNGSeed(42)
    sift = cv2.SIFT_create(nfeatures=6000)
    print_keys, print_desc = sift.detectAndCompute(geometry_image(print_rgb), None)
    candidate_keys, candidate_desc = sift.detectAndCompute(geometry_image(positive), None)
    pairs = cv2.BFMatcher().knnMatch(print_desc, candidate_desc, k=2)
    distinct = [first for first, second in pairs if first.distance < 0.75 * second.distance]
    if len(distinct) < 12:
        raise ValueError(f"only {len(distinct)} distinct alignment matches")
    source = np.float32([print_keys[key.queryIdx].pt for key in distinct])
    target = np.float32([candidate_keys[key.trainIdx].pt for key in distinct])
    transform, mask = cv2.findHomography(source, target, cv2.RANSAC, 3.0)
    if transform is None or np.count_nonzero(mask) < 12:
        raise ValueError("insufficient geometric agreement between the print and negative")
    inliers = mask.ravel().astype(bool)
    projected = cv2.perspectiveTransform(source[inliers, None, :], transform)[:, 0, :]
    median_error = np.median(np.linalg.norm(projected - target[inliers], axis=1))
    height, width = positive.shape[:2]
    warped = cv2.warpPerspective(print_rgb, transform, (width, height))
    coverage = cv2.warpPerspective(
        np.full(print_rgb.shape[:2], 255, np.uint8), transform, (width, height)
    )
    # Exclude resampled print edges and the frame edge.
    valid = cv2.erode(coverage, np.ones((9, 9), np.uint8)) == 255
    valid[:4, :] = valid[-4:, :] = valid[:, :4] = valid[:, -4:] = False
    if np.mean(valid) < 0.5:
        raise ValueError("overlap is too small for a print comparison")
    return warped, valid, int(np.count_nonzero(inliers)), float(median_error)


def verify(binary, dng, print_path, output):
    scan_digest = sha256(dng)
    print_digest = sha256(print_path)
    if scan_digest != SCAN_SHA256 or print_digest != PRINT_SHA256:
        raise ValueError(f"expected the pinned {SAMPLE} scan and print")
    output.mkdir(parents=True, exist_ok=False)
    with tifffile.TiffFile(dng) as raw:
        # The delivered DNG has separate LinearRaw RGB and infrared IFDs.
        rgb_ifd = raw.pages[0].pages[0]
        if rgb_ifd.photometric != 34892 or rgb_ifd.dtype != np.dtype("uint16"):
            raise ValueError("unexpected DNG LinearRaw sample layout")
        raw_rgb = rgb_ifd.asarray()
    if raw_rgb.shape != (6816, 10104, 3):
        raise ValueError("unexpected DNG RGB dimensions")
    scan = cv2.resize(raw_rgb, (2020, 1363), interpolation=cv2.INTER_AREA)
    del raw_rgb

    # The frame lacks an unexposed strip. Derive substitute endpoints from the
    # central negative alone and keep the print out of this calculation.
    central = scan[scan.shape[0] // 20 : -scan.shape[0] // 20,
                   scan.shape[1] // 20 : -scan.shape[1] // 20]
    dense, base = np.rint(np.percentile(central, [1, 99], axis=(0, 1))).astype(np.uint16)
    tiff = output / "linear-negative.tif"
    png = output / "positive.png"
    tifffile.imwrite(tiff, scan, photometric="rgb", metadata=None)
    tiff_digest = sha256(tiff)
    rgb_args = [",".join(str(code) for code in rgb) for rgb in (base, dense)]
    start = perf_counter()
    result = subprocess.run(
        [str(binary), "--linear-srgb", str(tiff), str(png), *rgb_args],
        check=True, capture_output=True, text=True,
    )
    elapsed = perf_counter() - start
    if sha256(tiff) != tiff_digest or sha256(dng) != scan_digest:
        raise ValueError("inversion modified the original")
    positive = cv2.imread(str(png), cv2.IMREAD_UNCHANGED)
    if positive is None or positive.dtype != np.uint16 or positive.shape != scan.shape:
        raise ValueError("converted PNG was not decoded as 16-bit RGB")
    positive = positive[:, :, ::-1].copy()

    # Cross-check every pixel with NumPy's decimal optical density, independent
    # of the Rust TIFF decoder, channel tables and PNG encoder.
    density = np.log10(base / np.maximum(scan, 1)) / np.log10(base / dense)
    np.clip(density, 0, 1, out=density)
    neutral_ratio = np.cbrt(np.prod(base / dense))
    linear = (np.power(neutral_ratio, density) - 1) / (neutral_ratio - 1)
    encoded = np.where(
        linear <= 0.0031308, linear * 12.92, 1.055 * np.power(linear, 1 / 2.4) - 0.055
    )
    expected = np.rint(encoded * 65535).astype(np.int32)
    max_code_error = int(np.abs(positive.astype(np.int32) - expected).max())
    if max_code_error > 1:
        raise ValueError(f"positive differs from reference by {max_code_error} code values")
    del expected, encoded, linear, density

    print_rgb = tifffile.imread(print_path)
    warped, valid, inliers, median_alignment_px = align_print(print_rgb, positive)
    a = positive.astype(np.float32) / 65535
    b = warped.astype(np.float32) / 65535
    difference = a[valid] - b[valid]
    lab_a = cv2.cvtColor(a, cv2.COLOR_RGB2Lab)[valid]
    lab_b = cv2.cvtColor(b, cv2.COLOR_RGB2Lab)[valid]
    delta_e = np.linalg.norm(lab_a - lab_b, axis=1)
    result_json = {
        "sample": SAMPLE,
        "film": "Fuji NPH400",
        "attribution": "Copyrighted by Tien-Tsin Wong",
        "numpy": np.__version__,
        "tifffile": tifffile.__version__,
        "opencv": cv2.__version__,
        "input_wh": [scan.shape[1], scan.shape[0]],
        "base_proxy_rgb16": base.tolist(),
        "dense_proxy_rgb16": dense.tolist(),
        "rust_stdout": result.stdout.strip(),
        "rust_file_to_file_ms": round(elapsed * 1000, 3),
        "max_reference_error_srgb16_codes": max_code_error,
        "clipped_black_channel_fraction": float(np.mean(positive == 0)),
        "clipped_white_channel_fraction": float(np.mean(positive == 65535)),
        "print_alignment_inliers": inliers,
        "print_alignment_median_residual_px": median_alignment_px,
        "print_compared_pixels": int(np.count_nonzero(valid)),
        "print_srgb_rgb_mae_8bit_scale": float(np.abs(difference).mean() * 255),
        "print_srgb_rgb_psnr_db": float(-10 * np.log10(np.square(difference).mean())),
        "print_delta_e76_median": float(np.median(delta_e)),
        "print_delta_e76_p95": float(np.percentile(delta_e, 95)),
        "source_sha256_unchanged": True,
        "dng_sha256": scan_digest,
        "print_tiff_sha256": print_digest,
        "linear_tiff_sha256": tiff_digest,
        "positive_png_sha256": sha256(png),
    }
    (output / "results.json").write_text(json.dumps(result_json, indent=2) + "\n", encoding="utf8")
    print(json.dumps(result_json, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("binary", "negative_dng", "print_tiff", "new_output_directory"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    verify(args.binary.resolve(), args.negative_dng, args.print_tiff, args.new_output_directory)
