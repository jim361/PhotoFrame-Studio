//! Bounded JPEG header and entropy validation before sensor allocation.
use serde::Serialize;
use lightcraft_raw::ljpeg::{Bits,Huffman};
#[derive(Clone,Debug,Serialize)]
pub(super) struct Frame { pub width:u16,pub height:u16,pub components:u8,pub precision:u8,pub predictor:u8,pub point_transform:u8,pub samples:u64,pub entropy_bytes:usize,pub padding_bits:u32 }
fn bad()->String {"DNG JPEG requires canonical bounded SOF3/DHT/single scan".into()}
pub(super) fn inspect(bytes:&[u8],expected:u64)->Result<Frame,String>{
    if bytes.get(..2)!=Some(&[255,216]) {return Err(bad());}
    let mut p=2usize;let mut frame=None;let mut table=None;let mut huffman=None;let mut component=0;
    for _ in 0..32 {
        if p>16_384 || bytes.get(p)!=Some(&255) {return Err(bad());}
        let marker=*bytes.get(p+1).ok_or_else(bad)?;
        let len=u16::from_be_bytes(bytes.get(p+2..p+4).ok_or_else(bad)?.try_into().unwrap()) as usize;
        if len<2 {return Err(bad());}
        let end=p.checked_add(2+len).ok_or_else(bad)?;
        if end>16_384 {return Err("DNG JPEG header byte budget".into());}
        let s=bytes.get(p+4..end).ok_or_else(bad)?;
        match marker {
            0xc3=>{
                if frame.is_some() || s.len()!=9 || s[0]!=12 || s[5]!=1 || s[7]!=0x11 || s[8]!=0 {return Err(bad());}
                let h=u16::from_be_bytes([s[1],s[2]]);let w=u16::from_be_bytes([s[3],s[4]]);
                let samples=u64::from(w)*u64::from(h);
                if w==0 || h==0 || samples!=expected {return Err("DNG JPEG frame/tile sample mismatch".into());}
                component=s[6];frame=Some(Frame{width:w,height:h,components:1,precision:12,predictor:0,point_transform:0,samples,entropy_bytes:0,padding_bits:0});
            },
            0xc4=>{
                // One component uses exactly one DC table. Redefinitions and unused extra tables are rejected.
                if table.is_some() || s.len()<18 || s[0]>3 {return Err(bad());}
                let n:usize=s[1..17].iter().map(|v|*v as usize).sum();
                if n==0 || n>17 || s.len()!=17+n {return Err(bad());}
                let mut available=1i32;for c in &s[1..17]{available=available*2-i32::from(*c);if available<0{return Err("DNG JPEG oversubscribed DHT".into());}}
                // A complete canonical tree is accepted too; categories above 16 overflow the difference reader.
                let mut seen=[false;17];for &v in &s[17..]{if v>16 || seen[v as usize]{return Err("DNG JPEG invalid DHT category".into());}seen[v as usize]=true;}
                let counts:[u8;16]=s[1..17].try_into().unwrap();
                huffman=Some(Huffman::new(&counts,&s[17..]).map_err(|e|format!("DNG JPEG DHT: {e}"))?);
                table=Some(s[0]);
            },
            0xfe=>{}, // Explicit inert JPEG COM, included in the same header byte/marker budgets.
            0xda=>{
                let mut f=frame.ok_or_else(bad)?;let td=table.ok_or_else(bad)?;
                if s.len()!=6 || s[0]!=1 || s[1]!=component || s[2]!=td<<4 || !(1..=7).contains(&s[3]) || s[4]!=0 || s[5]!=0 {return Err(bad());}
                f.predictor=s[3];
                // Check the entire entropy span, including every escaped FF. No extra scan, restart, header or tail.
                let mut q=end;let mut entropy=0usize;
                while q<bytes.len(){
                    if bytes[q]!=255 {q+=1;entropy+=1;continue;}
                    match bytes.get(q+1){
                        Some(0)=>{q+=2;entropy+=1;},
                        Some(217) if q+2==bytes.len() && entropy>0=>{
                            f.padding_bits=check_consumption(&bytes[end..q],huffman.as_ref().ok_or_else(bad)?,expected)?;
                            f.entropy_bytes=entropy;return Ok(f);
                        },
                        _=>return Err("DNG JPEG noncanonical entropy marker/EOI".into()),
                    }
                }
                return Err("DNG JPEG missing EOI".into());
            },
            _=>return Err(bad()),
        }
        p=end;
    }
    Err("DNG JPEG marker budget".into())
}

// Lookahead may pad zero for the upstream Huffman table lookup. Actual consumption never may.
struct StrictBits<'a>{bytes:&'a[u8],pos:usize,buffer:u64,available:u32,exhausted:bool}
impl Bits for StrictBits<'_>{
    fn peek(&mut self,n:u32)->u32{
        while self.available<n && self.pos<self.bytes.len(){
            let v=self.bytes[self.pos];self.pos+=1;
            if v==255{self.pos+=1;} // inspect already proved every entropy FF is followed by 00.
            self.buffer=(self.buffer<<8)|u64::from(v);self.available+=8;
        }
        if self.available<n {(self.buffer<<(n-self.available)) as u32}
        else{(self.buffer>>(self.available-n)) as u32}
    }
    fn consume(&mut self,n:u32){
        if n>self.available{self.exhausted=true;self.buffer=0;self.available=0;}
        else{self.available-=n;self.buffer&=(1u64<<self.available)-1;}
    }
}
fn check_consumption(bytes:&[u8],table:&Huffman,samples:u64)->Result<u32,String>{
    let mut bits=StrictBits{bytes,pos:0,buffer:0,available:0,exhausted:false};
    for _ in 0..samples{
        let category=table.decode(&mut bits).map_err(|e|format!("DNG JPEG entropy: {e}"))?;
        // Category16 is the lossless-JPEG special value: it has no additional difference bits.
        if (1..=15).contains(&category){bits.get(u32::from(category));}
        if bits.exhausted{return Err("DNG JPEG entropy exceeds actual bit boundary".into());}
    }
    if bits.pos!=bytes.len() || bits.available>7 || bits.buffer!=(1u64<<bits.available)-1{
        return Err("DNG JPEG entropy tail requires 0..7 one-padding bits".into());
    }
    Ok(bits.available)
}

#[cfg(test)]
mod tests{
    use super::*;
    fn jpeg()->Vec<u8>{lightcraft_raw::ljpeg::encode(&[2048;16],4,4,1,12,6,0)}
    #[test]fn complete_dht_and_bounded_com(){
        let b=jpeg();let dht=b.windows(2).position(|v|v==[255,196]).unwrap();let n=u16::from_be_bytes([b[dht+2],b[dht+3]]) as usize+2;
        let mut table=vec![255,196,0,21,0,2];table.extend([0;15]);table.extend([0,1]);
        let mut v=b.clone();v.splice(dht..dht+n,table);let sos=v.windows(2).position(|v|v==[255,218]).unwrap();v.splice(sos..sos,[255,254,0,5,153,153,153]);
        assert!(inspect(&v,16).is_ok());assert_eq!(lightcraft_raw::ljpeg::decode(&v,16).unwrap().data,vec![2048;16]);
        let mut bad=v.clone();let c=bad.windows(2).position(|v|v==[255,254]).unwrap();bad[c+2..c+4].copy_from_slice(&u16::MAX.to_be_bytes());assert!(inspect(&bad,16).is_err());
        let mut bad=v;bad[c+2..c+4].copy_from_slice(&2u16.to_be_bytes());assert!(inspect(&bad,16).is_err());
    }
    #[test]fn header_precision_is_not_a_decoded_code_bound(){
        let b=lightcraft_raw::ljpeg::encode(&[5000;16],4,4,1,12,6,0);
        assert!(inspect(&b,16).is_ok());assert_eq!(lightcraft_raw::ljpeg::decode(&b,16).unwrap().data,vec![5000;16]);
    }
    #[test]fn strict_consumption_rejects_truncation_and_tail(){
        let b=lightcraft_raw::ljpeg::encode(&vec![2048;4096],64,64,1,12,6,0);assert!(inspect(&b,4096).is_ok());
        for cut in 1..=64{let mut bad=b[..b.len()-2-cut].to_vec();bad.extend([255,217]);assert!(inspect(&bad,4096).is_err(),"cut {cut}");}
        let mut extra=b.clone();extra.splice(extra.len()-2..extra.len()-2,[0]);assert!(inspect(&extra,4096).is_err());
        let mut nonone=lightcraft_raw::ljpeg::encode(&vec![2048;4095],63,65,1,12,6,0);assert_eq!(inspect(&nonone,4095).unwrap().padding_bits,1);let p=nonone.len()-3;nonone[p]&=0xfe;assert!(inspect(&nonone,4095).is_err());
    }
    #[test]fn bounded_headers(){let b=jpeg();let f=inspect(&b,16).unwrap();assert_eq!((f.width,f.height,f.predictor),(4,4,6));assert!(inspect(&b,17).is_err());for n in 0..b.len(){assert!(inspect(&b[..n],16).is_err());}let mut tail=b.clone();tail.push(0);assert!(inspect(&tail,16).is_err());}
}
