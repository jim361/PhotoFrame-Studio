import argparse, hashlib, io, json, sys
from pathlib import Path
from PIL import Image, ImageCms, JpegImagePlugin
parser = argparse.ArgumentParser()
parser.add_argument('directory', type=Path)
parser.add_argument('--report-directory', type=Path)
args = parser.parse_args()
if sys.flags.optimize:
    parser.error('Run without -O: validation requires assertions')
directory = args.directory.resolve(strict=True)
proof_root = (Path(__file__).resolve().parents[2] / 'work/export-options').resolve()
if directory == proof_root or not directory.is_relative_to(proof_root):
    parser.error('Expected output options proof directory')
report_directory = (args.report_directory or directory).resolve(strict=True)
manifest = json.loads((directory/'manifest.json').read_text(encoding='utf-8'))
wic = json.loads((report_directory/'wic.json').read_text(encoding='utf-8'))
manifest_sha256 = hashlib.sha256((directory/'manifest.json').read_bytes()).hexdigest()
assert wic['status']=='PASS' and wic['wasmSha256']==manifest['wasmSha256']
assert wic.get('manifestSha256')==manifest_sha256
report = report_directory/'independent.json'
assert not report.exists()
rows=[]
def check_jpeg(path, profile=None):
    with Image.open(path) as image:
        image.load()
        assert image.mode=='RGB'
        assert JpegImagePlugin.get_sampling(image)==0
        assert len(image.getexif())==0
        assert image.info.get('icc_profile')
        if profile: assert image.info['icc_profile']==profile
        assert ImageCms.getProfileName(ImageCms.ImageCmsProfile(io.BytesIO(image.info['icc_profile']))).strip()=='sRGB'
        return image.size
for row in manifest['results']:
    assert row['id'] and all(c in 'abcdefghijklmnopqrstuvwxyz0123456789-' for c in row['id'])
    if 'files' not in row:
        tables=[]
        for q in row['qualities']:
            assert type(q['quality']) is int and 1 <= q['quality'] <= 100
            path=directory/(row['id'].replace('-qualities','')+'-quality-'+str(q['quality'])+'.jpg')
            check_jpeg(path)
            assert hashlib.sha256(path.read_bytes()).hexdigest()==q['sha256']
            with Image.open(path) as image: tables.append([x for table in image.quantization.values() for x in table])
        assert all(all(x>=y for x,y in zip(a,b)) for a,b in zip(tables,tables[1:]))
        assert set(tables[-1])=={1}
        continue
    with Image.open(directory/(row['id']+'.png')) as png:
        png.load(); profile=png.info['icc_profile']
        assert png.size==(row['width'],row['height'])
        assert 'exif' not in png.info
    assert check_jpeg(directory/(row['id']+'.jpg'),profile)==(row['width'],row['height'])
    with Image.open(directory/(row['id']+'.tif')) as tiff:
        tiff.load(); assert tiff.size==(row['width'],row['height'])
        assert tuple(tiff.tag_v2[258])==(16,16,16)
        assert tiff.tag_v2[259] in (8,32946) and tiff.tag_v2[317]==2
        assert tiff.n_frames==1 and tiff.info['icc_profile']==profile
        assert 34665 not in tiff.tag_v2 and 34853 not in tiff.tag_v2
    assert set(row['files'])=={'png','jpg','tif'}
    for extension,info in row['files'].items():
        assert hashlib.sha256((directory/(row['id']+'.'+extension)).read_bytes()).hexdigest()==info['sha256']
    assert next(x for x in wic['results'] if x['id']==row['id'] and x['extension']=='tif')['tiffSamplesMatchPng']
    rows.append({'id':row['id'],'width':row['width'],'height':row['height'],'icc':'sRGB','jpegSampling':'4:4:4','u16TiffPngEqual':True})
with report.open('x', encoding='utf-8') as output:
    output.write(json.dumps({'status':'PASS','wasmSha256':manifest['wasmSha256'],'manifestSha256':manifest_sha256,'sourceDirectory':str(directory),'results':rows},indent=2)+'\n')
print(json.dumps({'status':'PASS','conditions':len(rows),'wicFiles':len(wic['results']),'report':str(report)}))
