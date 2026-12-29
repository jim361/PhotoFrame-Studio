use tiff::encoder::compression::{CompressionAlgorithm, Deflate, Lzw, Packbits};

#[derive(Clone)]
pub struct Tag { pub id: u16, pub typ: u16, pub count: u32, pub data: Vec<u8> }
#[derive(Clone)]
pub struct Fixture {
    pub le: bool, pub w: u32, pub h: u32, pub orientation: u16,
    pub compression: u16, pub predictor: u16, pub rows: u32,
    pub icc: Option<Vec<u8>>, pub sample_format: bool, pub extras: Vec<Tag>,
}
impl Default for Fixture {
    fn default() -> Self { Self { le: true, w: 96, h: 64, orientation: 1, compression: 1,
        predictor: 1, rows: 17, icc: None, sample_format: true, extras: Vec::new() } }
}
pub fn code(x: u32, y: u32) -> [u16; 3] {
    if y == 0 && x < 2 { return [30000 + x as u16; 3]; }
    [(12000 + x % 96 * 200 + y % 64 * 17) as u16,
        (9000 + x % 96 * 110 + y % 64 * 80) as u16, (8000 + x % 96 * 61 + y % 64 * 140) as u16]
}
fn b16(v: u16, le: bool) -> [u8; 2] { if le { v.to_le_bytes() } else { v.to_be_bytes() } }
fn b32(v: u32, le: bool) -> [u8; 4] { if le { v.to_le_bytes() } else { v.to_be_bytes() } }
pub fn short(id: u16, values: &[u16], le: bool) -> Tag { Tag { id, typ: 3, count: values.len() as u32, data: values.iter().flat_map(|v| b16(*v, le)).collect() } }
pub fn long(id: u16, values: &[u32], le: bool) -> Tag { Tag { id, typ: 4, count: values.len() as u32, data: values.iter().flat_map(|v| b32(*v, le)).collect() } }
pub fn ascii(id: u16, text: &str) -> Tag { let mut data=text.as_bytes().to_vec();data.push(0);Tag { id,typ:2,count:data.len() as u32,data } }
pub fn make(f: &Fixture) -> Vec<u8> {
    let mut strips = Vec::new();
    for y0 in (0..f.h).step_by(f.rows as usize) {
        let mut strip=Vec::new();
        for y in y0..f.h.min(y0+f.rows) {
            let mut row=Vec::new();let mut previous=[0u16;3];
            for x in 0..f.w {let px=code(x,y);for c in 0..3 {let v=if f.predictor==2 && x>0 {px[c].wrapping_sub(previous[c])}else{px[c]};row.extend_from_slice(&b16(v,f.le));}previous=px;}
            if f.compression==32773 {Packbits.write_to(&mut strip,&row).unwrap();}else{strip.extend(row);}
        }
        let mut compressed=Vec::new();
        match f.compression {1|32773=>compressed=strip,5=>{Lzw.write_to(&mut compressed,&strip).unwrap();},8|32946=>{Deflate::default().write_to(&mut compressed,&strip).unwrap();},_=>panic!("fixture compression")}
        strips.push(compressed);
    }
    let n=strips.len();
    let mut tags=vec![long(256,&[f.w],f.le),long(257,&[f.h],f.le),short(258,&[16,16,16],f.le),short(259,&[f.compression],f.le),
        short(262,&[2],f.le),long(273,&vec![0;n],f.le),short(274,&[f.orientation],f.le),short(277,&[3],f.le),
        long(278,&[f.rows],f.le),long(279,&strips.iter().map(|s|s.len() as u32).collect::<Vec<_>>(),f.le),short(284,&[1],f.le),short(317,&[f.predictor],f.le)];
    if f.sample_format {tags.push(short(339,&[1,1,1],f.le));}
    if let Some(icc)=&f.icc {tags.push(Tag{id:34675,typ:7,count:icc.len() as u32,data:icc.clone()});}
    tags.extend(f.extras.clone());tags.sort_by_key(|t|t.id);
    let table_end=8+2+tags.len()*12+4;let mut value_end=table_end;
    for tag in &tags {if tag.data.len()>4 {value_end+=tag.data.len();value_end+=value_end%2;}}
    let mut p=value_end as u32;let offsets:Vec<u32>=strips.iter().map(|s|{let off=p;p+=s.len() as u32;off}).collect();
    tags.iter_mut().find(|t|t.id==273).unwrap().data=offsets.iter().flat_map(|v|b32(*v,f.le)).collect();
    let mut b=if f.le{b"II*\0".to_vec()}else{b"MM\0*".to_vec()};b.extend_from_slice(&b32(8,f.le));b.extend_from_slice(&b16(tags.len() as u16,f.le));
    let mut tail=Vec::new();
    for tag in tags {b.extend_from_slice(&b16(tag.id,f.le));b.extend_from_slice(&b16(tag.typ,f.le));b.extend_from_slice(&b32(tag.count,f.le));
        if tag.data.len()<=4 {b.extend_from_slice(&tag.data);b.resize(b.len()+4-tag.data.len(),0);}else{b.extend_from_slice(&b32((table_end+tail.len()) as u32,f.le));tail.extend(tag.data);if tail.len()%2!=0{tail.push(0);}}}
    b.extend_from_slice(&[0;4]);b.extend(tail);for s in strips {b.extend(s);}b
}
pub fn entry(b: &[u8], id: u16) -> usize {
    assert_eq!(&b[..2],b"II");let off=u32::from_le_bytes(b[4..8].try_into().unwrap()) as usize;
    let n=u16::from_le_bytes(b[off..off+2].try_into().unwrap()) as usize;
    (0..n).map(|i|off+2+i*12).find(|p|u16::from_le_bytes(b[*p..*p+2].try_into().unwrap())==id).unwrap()
}
pub fn set_scalar(b: &mut [u8], id: u16, value: u32) {let p=entry(b,id)+8;b[p..p+4].copy_from_slice(&value.to_le_bytes());}
pub fn append_main(first: &[u8], second: &[u8]) -> (Vec<u8>,u32) {
    let base=first.len() as u32;let mut second=second.to_vec();
    let off=u32::from_le_bytes(second[4..8].try_into().unwrap())as usize;
    let n=u16::from_le_bytes(second[off..off+2].try_into().unwrap())as usize;
    for i in 0..n {let p=off+2+i*12;let tag=u16::from_le_bytes(second[p..p+2].try_into().unwrap());let typ=u16::from_le_bytes(second[p+2..p+4].try_into().unwrap());
        let count=u32::from_le_bytes(second[p+4..p+8].try_into().unwrap());let size=match typ{1|2|6|7=>1,3|8=>2,4|9|11=>4,5|10|12=>8,_=>panic!("fixture type")};
        let value=u32::from_le_bytes(second[p+8..p+12].try_into().unwrap());
        if tag==273 && count>1 {for i in 0..count as usize{let q=value as usize+i*4;let old=u32::from_le_bytes(second[q..q+4].try_into().unwrap());second[q..q+4].copy_from_slice(&(old+base).to_le_bytes());}}
        if count*size>4 || (tag==273 && count==1) {second[p+8..p+12].copy_from_slice(&(value+base).to_le_bytes());}
    }
    let mut out=first.to_vec();let root=u32::from_le_bytes(out[4..8].try_into().unwrap())as usize;let n=u16::from_le_bytes(out[root..root+2].try_into().unwrap())as usize;
    let next=base+off as u32;out[root+2+n*12..root+6+n*12].copy_from_slice(&next.to_le_bytes());out.extend(second);(out,next)
}
