"""Procedural, public-domain test data; no user photos or source-tree writes."""
import argparse, copy, hashlib, json, struct
from pathlib import Path

REV = 'ae7ac42a109e3a18481c916d55516ed60535e49f'
def tags(w=68,h=52,orientation=6,black=64,pattern=(0,1,1,2)):
    small = w==68 and h==52
    a=[2,2,h-2,w-2] if small else [0,0,h,w]
    size=[60,44] if small else [w,h]
    return {254:(4,[0]),256:(4,[w]),257:(4,[h]),258:(3,[16]),259:(3,[1]),262:(3,[32803]),
        273:(4,[8]),274:(3,[orientation]),277:(3,[1]),278:(4,[h]),279:(4,[w*h*2]),284:(3,[1]),
        305:(2,b'PhotoFrameStudio DNG experiment\0'),33421:(3,[2,2]),33422:(1,list(pattern)),
        50706:(1,[1,4,0,0]),50707:(1,[1,3,0,0]),50708:(2,b'Procedural test only\0'),
        50710:(1,[0,1,2]),50711:(3,[1]),50713:(3,[1,1]),50714:(5,[(black,1)]),50717:(4,[4095]),
        50719:(4,[2,2] if small else [0,0]),50720:(4,size),
        50721:(10,[(3240273,1000000),(-1537138,1000000),(-498531,1000000),(-969266,1000000),(1876011,1000000),(41556,1000000),(55643,1000000),(-204026,1000000),(1057225,1000000)]),
        50728:(5,[(1,1),(766204,1000000),(476720,1000000)]),50730:(10,[(0,1)]),50778:(3,[21]),50829:(4,a)}

def encode(ts,le=True,pixels=None):
    order='<' if le else '>'
    def data(k,vs):
        if k in (2,7): return bytes(vs),len(vs)
        if k in (5,10): return b''.join(struct.pack(order+('II' if k==5 else 'ii'),*v) for v in vs),len(vs)
        return struct.pack(order+{1:'B',3:'H',4:'I',11:'f',12:'d'}[k]*len(vs),*vs),len(vs)
    w,h=ts[256][1][0],ts[257][1][0]
    if pixels is None:
        # Deliberately nonclipped codes, including adjacent sensor codes.
        pat=ts.get(33422,(1,[0,1,1,2]))[1]
        ay,ax=ts.get(50829,(4,[2,2,h-2,w-2]))[1][:2]
        pixels=[64+(x*17+y*31+pat[((y-ay)%2)*2+(x-ax)%2]*113)%3000 for y in range(h) for x in range(w)]
    sensor=struct.pack(order+'H'*len(pixels),*pixels)
    off=8+len(sensor)
    if off%2: off+=1
    fields=sorted(ts.items()); end=off+6+12*len(fields); extra=bytearray(); rows=[]
    for tag,(k,vs) in fields:
        b,n=data(k,vs)
        if len(b)<=4: value=b.ljust(4,b'\0')
        else:
            value=struct.pack(order+'I',end+len(extra));extra.extend(b)
            if len(extra)%2:extra.append(0)
        rows.append(struct.pack(order+'HHI',tag,k,n)+value)
    return (b'II' if le else b'MM')+struct.pack(order+'HI',42,off)+sensor+b'\0'*(off-8-len(sensor))+struct.pack(order+'H',len(fields))+b''.join(rows)+struct.pack(order+'I',0)+extra

def mutate_entry(b,tag,field,value,le=True):
    b=bytearray(b);o='<' if le else '>';off=struct.unpack_from(o+'I',b,4)[0]
    for i in range(struct.unpack_from(o+'H',b,off)[0]):
        p=off+2+12*i
        if struct.unpack_from(o+'H',b,p)[0]==tag:
            struct.pack_into(o+('H' if field in (0,2) else 'I'),b,p+field,value);return bytes(b)
    raise AssertionError(tag)

def main():
    ap=argparse.ArgumentParser();ap.add_argument('root',type=Path);ap.add_argument('--memory',action='store_true');args=ap.parse_args()
    args.root.mkdir(parents=True,exist_ok=True)
    if args.memory:
        b=encode(tags(2000,2000,1));(args.root/'sensor4mp.dng').write_bytes(b);return
    valid=[];invalid=[]
    def save(name,b,group,**extra):
        (args.root/name).write_bytes(b);group.append(dict(file=name,sha256=hashlib.sha256(b).hexdigest(),**extra))
    for le in [True,False]:
        for o in range(1,9):save(f'{"le" if le else "be"}-o{o}.dng',encode(tags(orientation=o),le),valid,orientation=o,kind='normal')
    t=tags(black=0);save('black0.dng',encode(t),valid,orientation=6,kind='black0')
    t=tags();t[50714]=(5,[(1,3)]);save('black-fractional.dng',encode(t),valid,orientation=6,kind='fractionalBlack')
    for le in [True,False]:
        for name,pat in [('rggb',[0,1,1,2]),('bggr',[2,1,1,0]),('grbg',[1,0,2,1]),('gbrg',[1,2,0,1])]:
            for ax,ay in [(1,2),(2,1),(1,1)]:
                t=tags(pattern=pat);t[50829]=(4,[ay,ax,ay+48,ax+64])
                # Flat RGB below the saturation detector's range isolates phase without a plateau lift.
                pixels=[[664,1064,1664][pat[((y-ay)%2)*2+(x-ax)%2]] for y in range(52) for x in range(68)]
                suffix=f'{"le" if le else "be"}-{name}-x{ax}-y{ay}.dng'
                save('phase-'+suffix,encode(t,le,pixels),valid,orientation=6,kind='phase',pattern=pat,activeArea=dict(x=ax,y=ay,width=64,height=48))
                t[305]=(2,b' \tLightCraft \n\0');save('bad-legacy-'+suffix,encode(t,le,pixels),invalid)
    t=tags();del t[50728];t[50729]=(5,[(345000,1000000),(355000,1000000)])
    save('white-xy.dng',encode(t),valid,orientation=6,kind='whiteXY')
    for label,pat in [('bggr',[2,1,1,0]),('grbg',[1,0,2,1]),('gbrg',[1,2,0,1])]:
        save(label+'.dng',encode(tags(pattern=pat)),valid,orientation=6,kind='pattern')
    t=tags();t[50718]=(5,[(1,1),(1,1)]);t[339]=(3,[1]);t[317]=(3,[1]);save('explicit-defaults.dng',encode(t),valid,orientation=6,kind='normal')
    t=tags();t[50730]=(10,[(1,1)]);save('baseline1.dng',encode(t),valid,orientation=6,kind='baseline1')
    t=tags();t[278]=(4,[13]);t[273]=(4,[8+i*68*13*2 for i in range(4)]);t[279]=(4,[68*13*2]*4)
    save('multistrip.dng',encode(t),valid,orientation=6,kind='normal')
    overlap=copy.deepcopy(t);overlap[273][1][1]=8
    save('bad-strip-overlap.dng',encode(overlap),invalid)
    # A plateau exercises upstream saturation lift independently of byte preservation.
    pixels=[3900 if x>30 else 64+(x*17+y*31)%3000 for y in range(52) for x in range(68)]
    save('saturation.dng',encode(tags(),pixels=pixels),valid,orientation=6,kind='saturation')
    def bad(name,edit):
        t=tags();edit(t);save('bad-'+name+'.dng',encode(t),invalid)
    for tag in [254,258,259,262,274,277,284,33421,33422,50706,50713,50714,50717,50719,50720,50721,50728,50778]:
        bad('missing-'+str(tag),lambda t,tag=tag:t.pop(tag))
    for tag,k,vs in [(259,3,[7]),(258,3,[12]),(262,3,[34892]),(277,3,[3]),(274,3,[9]),(254,4,[1]),
        (339,3,[2]),(317,3,[2]),(33421,3,[1,4]),(33422,1,[0,0,1,2]),(50706,1,[1,5,0,0]),(50707,1,[1,5,0,0]),
        (50710,1,[2,1,0]),(50711,3,[2]),(50713,3,[2,2]),(50714,5,[(4095,1)]),(50717,4,[65536]),
        (50718,5,[(1,1),(2,1)]),(50719,4,[100,2]),(50720,4,[1,44]),(50721,10,[(0,1)]*9),
        (50728,5,[(0,1),(1,1),(1,1)]),(50778,3,[0]),(50829,4,[2,2,5,66])]:
        bad('value-'+str(tag),lambda t,tag=tag,k=k,vs=vs:t.__setitem__(tag,(k,vs)))
    for tag in [330,34665,34853,40965,513,514,700,50712,50715,50716,50722,50723,50724,50727,50732,50779,50831,50938,50940,50964,50982,51008,51009,51022,51109,51110,51125,51177,52525,65000]:
        bad('unsupported-'+str(tag),lambda t,tag=tag:t.__setitem__(tag,(4,[1])))
    bad('zero-denominator',lambda t:t.__setitem__(50728,(5,[(1,0)]*3)))
    bad('xy-both',lambda t:t.__setitem__(50729,(5,[(1,3),(1,3)])))
    bad('physical-neutral',lambda t:t.__setitem__(50728,(5,[(1,1),(1,1),(1000000,1)])))
    for label,xy in [('source-wb-temp-range',[(55,100),(40,100)]),('source-wb-tint-range',[(35,100),(50,100)])]:
        t=tags();del t[50728];t[50729]=(5,xy);save('bad-'+label+'.dng',encode(t),invalid)
    for label,xy in [('roundtrip-clamp',[(20,100),(20,100)]),('roundtrip-k4000',[(40,100),(45,100)]),('wb-matrix-gate',[(221,1000),(264,1000)])]:
        t=tags();del t[50728];t[50729]=(5,xy);save('bad-'+label+'.dng',encode(t),invalid)
    base=encode(tags())
    off=struct.unpack_from('<I',base,4)[0]
    def pointer(tag):
        for i in range(struct.unpack_from('<H',base,off)[0]):
            p=off+2+i*12
            if struct.unpack_from('<H',base,p)[0]==tag:return struct.unpack_from('<I',base,p+8)[0]
    save('bad-metadata-overlap.dng',mutate_entry(base,50714,8,pointer(50721)),invalid)
    for name,b in [('strip-span',mutate_entry(base,273,8,0xfffffff0)),('strip-metadata-overlap',mutate_entry(base,273,8,struct.unpack_from('<I',base,4)[0])),
        ('strip-length',mutate_entry(base,279,8,10)),('metadata-span',mutate_entry(base,50721,8,0xfffffff0)),
        ('type',mutate_entry(base,50721,2,12)),('count',mutate_entry(base,50721,4,8)),('duplicate',mutate_entry(base,257,0,256)),
        ('sensor-cap',mutate_entry(base,256,8,100000)),('zero-width',mutate_entry(base,256,8,0)),('truncated',base[:-1]),
        ('bytes-cap',base+b'\0'*(20*1024*1024+1-len(base)))]:save('bad-'+name+'.dng',b,invalid)
    b=bytearray(base);off=struct.unpack_from('<I',b,4)[0];n=struct.unpack_from('<H',b,off)[0];struct.pack_into('<I',b,off+2+n*12,off)
    save('bad-next-ifd.dng',b,invalid)
    (args.root/'manifest.json').write_text(json.dumps(dict(revision=REV,valid=valid,invalid=invalid),indent=2)+'\n',encoding='utf-8')
    print(f'Generated {len(valid)} valid and {len(invalid)} invalid DNG fixtures')
if __name__=='__main__':main()
