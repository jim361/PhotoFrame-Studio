"""Compare corresponding display-color patches in separate photographs."""

import argparse
import hashlib
import io
import json
import math
import statistics
from pathlib import Path

from PIL import Image, ImageCms, ImageDraw, ImageFont, ImageOps, PngImagePlugin, __version__


def srgb_image(path, untagged_space):
    payload = path.read_bytes()
    with Image.open(io.BytesIO(payload)) as source:
        if source.format not in ("JPEG", "PNG"):
            raise ValueError(f"Expected JPEG or PNG: {path}")
        if source.format == "PNG" and payload[24] != 8:
            raise ValueError(f"Expected 8-bit PNG: {path}")
        image = ImageOps.exif_transpose(source)
        if image.mode == "RGBA" or (image.mode == "RGB" and "transparency" in image.info):
            if image.convert("RGBA").getchannel("A").getextrema() != (255, 255):
                raise ValueError(f"Expected opaque RGB: {path}")
            image = image.convert("RGB")
        if image.mode != "RGB":
            raise ValueError(f"Expected opaque RGB: {path}")
        profile = image.info.get("icc_profile")
        if profile:
            source_profile = ImageCms.ImageCmsProfile(io.BytesIO(profile))
            image = ImageCms.profileToProfile(image, source_profile, ImageCms.createProfile("sRGB"),
                                              renderingIntent=1, outputMode="RGB")
            encoding = ImageCms.getProfileName(source_profile).strip() + " ICC → sRGB"
        elif "srgb" in image.info:
            encoding = "PNG sRGB chunk"
        elif untagged_space == "srgb":
            encoding = "untagged, treated as display sRGB per manifest"
        else:
            raise ValueError(f"Untagged image needs explicit display-sRGB provenance: {path}")
    return image, {"sha256": hashlib.sha256(payload).hexdigest(), "size": list(image.size), "encoding": encoding}


def linear_rgb(code):
    c = code / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


LINEAR_RGB8 = tuple(linear_rgb(code) for code in range(256))


def to_lab(rgb):
    # Linear sRGB (IEC 61966-2-1) to XYZ relative to D65, then CIELAB.
    r, g, b = rgb
    xyz = ((.4124564*r + .3575761*g + .1804375*b) / .95047,
           .2126729*r + .7151522*g + .0721750*b,
           (.0193339*r + .1191920*g + .9503041*b) / 1.08883)
    delta = 6 / 29
    x, y, z = (v ** (1/3) if v > delta ** 3 else v / (3 * delta ** 2) + 4/29 for v in xyz)
    return 116*y - 16, 500*(x - y), 200*(y - z)


def delta_e00(first, second):
    # Sharma, Wu & Dalal (2005), standard weighting factors all equal to 1.
    l1, a1, b1 = first
    l2, a2, b2 = second
    mean_chroma = (math.hypot(a1, b1) + math.hypot(a2, b2)) / 2
    g = .5 * (1 - math.sqrt(mean_chroma**7 / (mean_chroma**7 + 25**7)))
    a1, a2 = (1 + g) * a1, (1 + g) * a2
    c1, c2 = math.hypot(a1, b1), math.hypot(a2, b2)
    h1 = math.degrees(math.atan2(b1, a1)) % 360 if c1 else 0
    h2 = math.degrees(math.atan2(b2, a2)) % 360 if c2 else 0
    hue_gap = h2 - h1 if c1 * c2 else 0
    if hue_gap > 180:
        hue_gap -= 360
    elif hue_gap < -180:
        hue_gap += 360
    hue_delta = 2 * math.sqrt(c1 * c2) * math.sin(math.radians(hue_gap / 2))
    chroma, lightness = (c1 + c2) / 2, (l1 + l2) / 2
    hue = (h1 + h2) / 2
    if not c1 * c2:
        hue = h1 + h2
    elif abs(h1 - h2) > 180:
        hue = (hue + 180) % 360
    t = (1 - .17 * math.cos(math.radians(hue - 30))
         + .24 * math.cos(math.radians(2 * hue))
         + .32 * math.cos(math.radians(3 * hue + 6))
         - .20 * math.cos(math.radians(4 * hue - 63)))
    rotation = -2 * math.sqrt(chroma**7 / (chroma**7 + 25**7)) * math.sin(
        math.radians(60 * math.exp(-((hue - 275) / 25)**2)))
    lightness_term = (l2 - l1) / (1 + .015 * (lightness - 50)**2 / math.sqrt(20 + (lightness - 50)**2))
    chroma_term = (c2 - c1) / (1 + .045 * chroma)
    hue_term = hue_delta / (1 + .015 * chroma * t)
    return math.sqrt(lightness_term**2 + chroma_term**2 + hue_term**2 + rotation * chroma_term * hue_term)


def patch_sample(image, rect):
    if len(rect) != 4 or any(type(value) is not int for value in rect):
        raise ValueError(f"Expected integer [x, y, width, height]: {rect}")
    x, y, width, height = rect
    if min(x, y) < 0 or min(width, height) < 1 or x + width > image.width or y + height > image.height:
        raise ValueError(f"Patch outside {image.size}: {rect}")
    histogram = image.crop((x, y, x + width, y + height)).histogram()
    linear = [sum(count * linear for count, linear in zip(histogram[256*c : 256*(c+1)], LINEAR_RGB8)) / (width * height)
              for c in range(3)]
    rgb = [round(255 * (12.92 * v if v <= 0.0031308 else 1.055 * v ** (1/2.4) - 0.055)) for v in linear]
    return {"rect": rect, "rgb8": rgb, "labD65": to_lab(linear)}


def make_sheet(output, scene, names, images, patches):
    cell_width, cell_height = 360, 190
    label_font = ImageFont.load_default(size=17)
    small_font = ImageFont.load_default(size=15)
    comparisons = [name for name in names if name not in ("reference", "digital")]
    rows = [["reference", "digital", *comparisons[i:i + 3]] for i in range(0, len(comparisons), 3)]
    width = max(map(len, rows)) * cell_width
    row_height = 33 + cell_height + 30 * len(patches)
    sheet = Image.new("RGB", (width, 24 + len(rows) * row_height), "#191919")
    draw = ImageDraw.Draw(sheet)
    draw.text((12, 9), scene, fill="white", font=label_font)
    thumbnails = {name: ImageOps.contain(image, (cell_width - 24, cell_height - 24), Image.Resampling.LANCZOS)
                  for name, image in images.items()}
    for row, row_names in enumerate(rows):
        top = 24 + row * row_height
        if row:
            draw.line((12, top, width - 12, top), fill="#565656")
        for column, name in enumerate(row_names):
            left = column * cell_width
            thumb = thumbnails[name]
            sheet.paste(thumb, (left + (cell_width - thumb.width) // 2, top + 33 + (cell_height - thumb.height) // 2))
            draw.text((left + 12, top + 9), name, fill="white", font=label_font)
            for index, patch in enumerate(patches):
                x, y = left + 12, top + 33 + cell_height + index * 30
                draw.rectangle((x, y, x + 28, y + 22), fill=tuple(patch["samples"][name]["rgb8"]))
                value = patch["deltaE00"].get(name)
                label = patch["id"] if value is None else f'{patch["id"]}  dE00 {value:.2f}'
                draw.text((x + 35, y + 1), label, fill="white", font=small_font)
    color = PngImagePlugin.PngInfo()
    color.add(b"sRGB", b"\x01")
    sheet.save(output, pnginfo=color)


def compare(manifest_path, output, image_dir):
    job = json.loads(manifest_path.read_text(encoding="utf-8"))
    images, files = {}, {}
    names = ["reference", *(name for name in job["images"] if name != "reference")]
    if not {"reference", "digital"} <= job["images"].keys() or len(names) < 3:
        raise ValueError("Expected a reference, a digital baseline and at least one comparison image")
    if not job["provenance"].strip():
        raise ValueError("Record the reference and conversion provenance")
    for name in names:
        info = job["images"][name]
        path = image_dir / info["file"]
        images[name], facts = srgb_image(path, info.get("untaggedSpace"))
        if info.get("sha256", facts["sha256"]) != facts["sha256"]:
            raise ValueError(f"Image SHA-256 differs from manifest: {path}")
        files[name] = {**info, **facts}

    patches = []
    patch_ids = set()
    for patch in job["patches"]:
        boxes = patch["boxes"]
        if patch["id"] in patch_ids or set(boxes) != set(names):
            raise ValueError(f'Missing/extra rectangle or duplicate id: {patch["id"]}')
        patch_ids.add(patch["id"])
        samples = {name: patch_sample(images[name], boxes[name]) for name in names}
        errors = {name: delta_e00(samples["reference"]["labD65"], samples[name]["labD65"]) for name in names[1:]}
        patches.append({"id": patch["id"], "samples": samples, "deltaE00": errors})
    if not patches:
        raise ValueError("Add corresponding rectangles for at least one patch")

    summary = {}
    for name in names[1:]:
        errors = [patch["deltaE00"][name] for patch in patches]
        summary[name] = {"mean": statistics.mean(errors), "median": statistics.median(errors), "max": max(errors)}
    output.mkdir(parents=True, exist_ok=False)
    make_sheet(output / "color-comparison.png", job["scene"], names, images, patches)
    report = {"scene": job["scene"], "provenance": job["provenance"], "images": files, "patches": patches,
              "pillow": __version__, "littleCms": ImageCms.core.littlecms_version, "metric": "CIEDE2000, D65",
              "summary": summary}
    (output / "color-comparison.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({"patches": len(patches), "summary": summary}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("output", type=Path, help="New directory for color-comparison.png and color-comparison.json")
    parser.add_argument("--images", type=Path, help="Directory containing the named JPEG and PNG images")
    args = parser.parse_args()
    compare(args.manifest, args.output, args.images or args.manifest.parent)
