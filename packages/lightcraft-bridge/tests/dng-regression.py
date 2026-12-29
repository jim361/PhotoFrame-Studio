"""Run unchanged product proofs against a separate default package; write only dng-* output."""
from pathlib import Path
import hashlib,json,subprocess,sys
root=Path(sys.argv[1]);bridge=root/'packages/lightcraft-bridge';research=root/'work/engine-research';out=research/'dng-regression'
out.mkdir(exist_ok=True)
names=['wasm-proof.mjs','precision-proof.mjs','stage2-proof.mjs','stage3-proof.mjs','tiff-proof.mjs','stage3-fixtures.mjs','settings-cases.json']
inputs=[]
for name in names:
    source=bridge/'tests'/name;original=source.read_bytes();text=original.decode('utf-8')
    text=text.replace('../pkg/','../dng-default-pkg/').replace('../../../work/engine-research/tiff-fixtures/','../dng-tiff-fixtures/')
    text=text.replace('../../../work/engine-research/fixtures/','../dng-rgb-fixtures/').replace('../../../work/engine-research/','./')
    text=text.replace('../control-schema.json','control-schema.json')
    # stage2's fixtures and output are rooted inside this dng-* directory.
    text=text.replace('`fixtures/stage2-${name}`','`../dng-rgb-fixtures/stage2-${name}`')
    (out/name).write_text(text,encoding='utf-8',newline='\n')
    inputs.append(dict(source=str(source.relative_to(root)),sha256=hashlib.sha256(original).hexdigest()))
(out/'control-schema.json').write_bytes((bridge/'control-schema.json').read_bytes())
(out/'source-inputs.json').write_text(json.dumps(inputs,indent=2)+'\n')
for name in names:
    if name.endswith('-proof.mjs'):
        subprocess.run(['node',str(out/name)],check=True)
subprocess.run(['node',str(bridge/'tests/dng-default-proof.mjs')],check=True)
