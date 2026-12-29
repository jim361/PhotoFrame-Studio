"""Generate the SPEC-4 installer inputs from the verified local NASA photograph."""
import argparse
import hashlib
import json
from pathlib import Path

from PIL import Image


def identity(file):
    return {"sha256": hashlib.sha256(file.read_bytes()).hexdigest(), "bytes": file.stat().st_size}


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("original", type=Path)
parser.add_argument("work", type=Path)
args = parser.parse_args()
source = identity(args.original)
if source["sha256"] != "18a4e4cd1ed09d1c73aa342b720584a61aac0d6e1c0a4064963538efe173b8db":
    raise SystemExit("The input does not match the checked NASA ISS058-E-1605 JPEG.")
args.work.mkdir(parents=True, exist_ok=False)
jpeg, png = args.work / "photo24.jpg", args.work / "photo24-indexed.png"
with Image.open(args.original) as input_photo:
    source["size"] = input_photo.size
    photo = input_photo.convert("RGB").resize((6000, 4000), Image.Resampling.LANCZOS)
    photo.save(jpeg, quality=92, subsampling=2, progressive=False)
    photo.quantize(colors=256, dither=Image.Dither.NONE).save(png, compress_level=9)

files = {}
for file, format in ((jpeg, "JPEG"), (png, "PNG")):
    with Image.open(file) as output:
        output.load()
        assert output.format == format and output.size == (6000, 4000)
        assert file.stat().st_size <= 20 * 1024 * 1024 and "transparency" not in output.info
        files[file.name] = {**identity(file), "size": output.size, "mode": output.mode}

result = {"source": source, "inputs": files, "pillow": Image.__version__}
(args.work / "fixtures.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
print(json.dumps(result))
