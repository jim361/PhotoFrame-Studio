//! Default-off DNG experiment. The rendered-source API never calls this path.
use std::sync::Arc;
use lightcraft_color::cct;
use lightcraft_develop::{DevelopSettings, WbMode, WbScale};
use lightcraft_pipeline::{CameraColor, DeepSamples, OutputDepth, OutputSpace, RenderRequest, SourceInfo, StageCache, render_cached};
use lightcraft_raster::Rgb32f;
use serde::Deserialize;
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;
use crate::{RenderedFrame, dng_input};

#[wasm_bindgen]
pub struct DngLabPhoto {
    working: Arc<Rgb32f>, info: SourceInfo, cache: StageCache, facts: String,
}

#[derive(Deserialize)]
#[serde(tag="mode", deny_unknown_fields)]
enum Wb {
    #[serde(rename="as-shot")]
    AsShot {},
    #[serde(rename="custom")]
    Custom { temperature: f64, tint: f64 },
}

#[wasm_bindgen]
impl DngLabPhoto {
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8]) -> Result<DngLabPhoto, String> {
        let d=dng_input::preflight(bytes)?;
        d.check_jpeg_samples(bytes)?;
        let header=lightcraft_raw::probe_info(bytes).map_err(|e|format!("DNG probe: {e}"))?;
        d.check_info(&header)?;
        let raw=lightcraft_raw::decode(bytes).map_err(|e|format!("DNG full decode: {e}"))?;
        d.check_info(&raw.info())?;
        if !matches!(&raw.data,lightcraft_raw::RawData::U16(v) if v.len()==d.width*d.height)
            || raw.black != lightcraft_raw::BlackLevel::uniform(d.black as f32) || raw.white != [d.white as f32]
            || raw.linearized != d.linearized || raw.pixel_aspect != 1.0 {
            return Err("DNG preflight/full sample facts disagree".into());
        }
        let xy=lightcraft_raw::color::as_shot_white_xy(&raw);
        if (xy.x-d.white_xy.x).abs()>1e-8 || (xy.y-d.white_xy.y).abs()>1e-8 { return Err("DNG AsShot fallback/clamp".into()); }
        let transform=dng_input::checked_transform(&raw.color,xy)?;
        let mut image=raw.develop(lightcraft_raw::Method::Ahd).map_err(|e|format!("DNG full AHD: {e}"))?;
        if (image.width,image.height)!=(d.crop.width,d.crop.height) { return Err("DNG developed base mismatch".into()); }
        for p in &mut image.data {
            let camera=std::array::from_fn(|i|f64::from(p[i])*f64::from(transform.wb[i]));
            *p=transform.matrix.apply(camera).map(|v|(v*2f64.powf(transform.baseline_exposure)) as f32);
            if p.iter().any(|v|!v.is_finite()) { return Err("DNG nonfinite developed sample".into()); }
        }
        let image=image.into_oriented(raw.orientation);
        let (temperature,tint)=(d.wb.temperature,d.wb.tint);
        let info=SourceInfo { raw:true,as_shot_temp:temperature,as_shot_tint:tint,relative_wb:false,legacy_relative_wb:false,
            camera_color:Some(Arc::new(CameraColor { tags:raw.color.clone(),developed_for:xy })),
            native_long:Some(d.crop.width.max(d.crop.height)),..Default::default() };
        let facts=json!({"sensor":{"width":d.width,"height":d.height},
            "bits":d.bits,"compression":d.compression,"linearized":d.linearized,
            "colorModel":{"dualIlluminant":d.color.color_matrix[1].is_some(),"illuminants":d.color.illuminant,"cameraCalibration":d.color.camera_calibration},
            "tiles":d.tiles,"jpegCodeRangeVerified":d.linearized,
            "activeArea":{"x":d.active.x,"y":d.active.y,"width":d.active.width,"height":d.active.height},
            "defaultCrop":{"x":d.crop.x,"y":d.crop.y,"width":d.crop.width,"height":d.crop.height,"relativeTo":"activeArea"},
            "developedBase":{"width":d.crop.width,"height":d.crop.height},
            "orientedBase":{"width":image.width,"height":image.height},"orientation":d.orientation,
            "asShot":{"source":d.white_source,"whiteXy":{"x":xy.x,"y":xy.y},"temperature":temperature,"tint":tint,
                "roundtripXyError":{"x":d.wb.xy_error[0],"y":d.wb.xy_error[1]},"maxMatrixDelta":d.wb.max_matrix_delta},
            "blackLevel":d.black,"declaredBlackLevel":d.black,"appliedBlackLevel":f64::from(d.black as f32),
            "whiteLevel":d.white,"baselineExposure":transform.baseline_exposure,
            "nativeLong":info.native_long,"demosaic":"AHD","sensorSamplePolicy":"upstream saturation lift may alter decoded samples; input bytes are never mutated",
            "revision":"ae7ac42a109e3a18481c916d55516ed60535e49f"}).to_string();
        Ok(Self { working:Arc::new(image),info,cache:StageCache::default(),facts })
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self)->u32 { self.working.width as u32 }
    #[wasm_bindgen(getter)]
    pub fn height(&self)->u32 { self.working.height as u32 }
    pub fn facts_json(&self)->String { self.facts.clone() }
    pub fn render_settings(&self,json:&str,wb_json:&str,w:u32,h:u32)->Result<RenderedFrame,String> {
        let s=self.settings(json,wb_json)?;
        let request=self.request(w,h,false,&s)?;
        let result=render_cached(&self.working,&self.info,&s,&request,&self.cache);
        Ok(RenderedFrame { width:result.image.width as u32,height:result.image.height as u32,rgba:result.image.data.into_flattened() })
    }
    pub fn export_png16(&self,json:&str,wb_json:&str,w:u32,h:u32)->Result<Vec<u8>,String> {
        use lightcraft_codecs::{EncodeImage,EncodeMeta,Samples,NamedSpace,icc,encode_png};
        self.cache.clear();
        let output=(|| {
            let s=self.settings(json,wb_json)?;
            let mut request=self.request(w,h,true,&s)?;
            request.space=OutputSpace::Srgb;request.depth=OutputDepth::U16;
            let result=render_cached(&self.working,&self.info,&s,&request,&self.cache);
            let deep=result.deep.ok_or("DNG engine omitted deep output")?;
            let DeepSamples::U16(samples)=deep.samples else {return Err("DNG output is not U16".into());};
            let profile=icc::write_named(NamedSpace::Srgb);
            encode_png(&EncodeImage::new(deep.width as u32,deep.height as u32,3,Samples::U16(&samples)),
                &EncodeMeta{icc:Some(&profile),..Default::default()}).map_err(|e|format!("DNG U16 PNG: {e}"))
        })();
        self.cache.clear();output
    }
    pub fn cache_bytes(&self)->usize {self.cache.bytes()}
    pub fn clear_cache(&self) {self.cache.clear();}
}

impl DngLabPhoto {
    fn settings(&self,json:&str,wb_json:&str)->Result<DevelopSettings,String> {
        // Reuse the original parser first, preserving its duplicate-key/object/size checks.
        let mut s=crate::settings::parse(json,self.width(),self.height())?;
        let wire:Value=serde_json::from_str(json).map_err(|e|e.to_string())?;
        if wire["version"]!=2 || wire["controls"].as_object().is_none_or(|c|c.keys().any(|k|k.starts_with("wb."))) {
            return Err("DNG requires current v2 settings without wb.*; use explicit separate WB".into());
        }
        if wb_json.len()>1024 || !wb_json.trim_start().starts_with('{') {return Err("DNG strict WB object/size".into());}
        let wb:Wb=serde_json::from_str(wb_json).map_err(|e|format!("DNG strict WB: {e}"))?;
        s.wb.scale=WbScale::Kelvin;
        match wb {
            Wb::AsShot{}=>{s.wb.mode=WbMode::AsShot;},
            Wb::Custom{temperature,tint}=>{
                if !temperature.is_finite() || !tint.is_finite() || !(2000.0..=50000.0).contains(&temperature) || !(-150.0..=150.0).contains(&tint) {
                    return Err("DNG custom WB requires temperature 2000..50000 and tint -150..150 together".into());
                }
                let cc=self.info.camera_color.as_ref().ok_or("DNG missing camera model")?;
                let to=cct::temp_tint_to_xy(temperature,tint);
                dng_input::checked_transform(&cc.tags,to)?;
                let m=lightcraft_raw::color::rebalance(&cc.tags,cc.developed_for,to).ok_or("DNG WB rebalance fallback forbidden")?;
                if m.0.iter().flatten().any(|v|!v.is_finite() || !(*v as f32).is_finite()) || m.inverse().is_none() {return Err("DNG invalid WB rebalance".into());}
                s.wb.mode=WbMode::Custom;s.wb.temp=temperature;s.wb.tint=tint;
            },
        }
        Ok(s)
    }
    fn request(&self,width:u32,height:u32,export:bool,s:&DevelopSettings)->Result<RenderRequest,String> {
        let side=if export {crate::MAX_EXPORT_SIDE}else{crate::MAX_OUTPUT_SIDE};
        if width==0 || height==0 || width>side || height>side {return Err(format!("DNG output box requires 1..{side}"));}
        let (nw,nh)=lightcraft_pipeline::native_output_size(self.working.width,self.working.height,s);
        let w=(width as usize).min((nw+1e-7).floor().max(1.0) as usize);
        let h=(height as usize).min((nh+1e-7).floor().max(1.0) as usize);
        let frame=lightcraft_pipeline::geometry::Frame::new(self.working.width,self.working.height,s,true);
        let (w,h)=frame.fit(w,h);
        Ok(RenderRequest::fit(w,h)) // sensor <=4MP, no upscaling, so every output is <=4MP.
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn custom_white_requires_positive_xyz(){
        let xy=cct::temp_tint_to_xy(2000.0,40.0);
        assert!(xy.x>0.0 && xy.y>0.0 && xy.x+xy.y>1.0);
        let color=lightcraft_raw::ColorData::default();
        assert!(dng_input::checked_transform(&color,xy).unwrap_err().contains("physical positive XYZ"));
    }
    #[test]
    fn effective_wb_and_neutral_defaults() {
        let path=std::env::var("BRIDGE_DNG_FIXTURE_DIR").expect("run Build-Dng.ps1 -Mode Native");
        let p=DngLabPhoto::new(&std::fs::read(format!("{path}/le-o6.dng")).unwrap()).unwrap();
        let json=r#"{"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{}}"#;
        let s=p.settings(json,r#"{"mode":"as-shot"}"#).unwrap();
        assert_eq!(lightcraft_pipeline::local::effective_wb(&p.info,&s),(p.info.as_shot_temp,p.info.as_shot_tint));
        assert!(lightcraft_pipeline::local::wb_matrix_for(&p.info,&s).is_none());
        assert_eq!(s.detail.sharpen_amount,0.0);
        assert_eq!(s.detail.nr_color,0.0);
        let s=p.settings(json,r#"{"mode":"custom","temperature":6500,"tint":20}"#).unwrap();
        assert_eq!(lightcraft_pipeline::local::effective_wb(&p.info,&s),(6500.0,20.0));
        assert_eq!(p.info.native_long,Some(60));
        for bad in [r#"{"mode":"as-shot","temperature":null}"#,r#"{"mode":"custom","temperature":6500}"#,
            r#"{"mode":"as-shot","mode":"as-shot"}"#,r#"{"mode":"custom","temperature":6500,"temperature":6500,"tint":0}"#] {
            assert!(p.settings(json,bad).is_err(),"{bad}");
        }
    }

    #[test]
    fn wb_coordinate_diagnostic() {
        let path=std::env::var("BRIDGE_DNG_FIXTURE_DIR").unwrap();
        let bytes=std::fs::read(format!("{path}/le-o6.dng")).unwrap();
        let json=r#"{"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{}}"#;
        let p=DngLabPhoto::new(&bytes).unwrap();
        let shot=p.info.camera_color.as_ref().unwrap().developed_for;
        let rt=cct::temp_tint_to_xy(p.info.as_shot_temp,p.info.as_shot_tint);
        let base=p.export_png16(json,r#"{"mode":"as-shot"}"#,60,60).unwrap();
        fn codes(bytes:&[u8])->Vec<u16>{
            let mut d=png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();let mut out=vec![0;d.output_buffer_size().unwrap()];
            let info=d.next_frame(&mut out).unwrap();out[..info.buffer_size()].chunks_exact(2).map(|b|u16::from_be_bytes([b[0],b[1]])).collect()
        }
        let base=codes(&base);let mut nearby=Vec::new();
        for (dt,di) in [(0.0,0.0),(-2e-6,0.0),(2e-6,0.0),(-0.001,0.0),(0.001,0.0),(-1.0,0.0),(1.0,0.0),
            (0.0,-2e-6),(0.0,2e-6),(0.0,-0.001),(0.0,0.001),(0.0,-0.01),(0.0,0.01)] {
            let wb=json!({"mode":"custom","temperature":p.info.as_shot_temp+dt,"tint":p.info.as_shot_tint+di}).to_string();
            let settings=p.settings(json,&wb).unwrap();let m=lightcraft_pipeline::local::wb_matrix_for(&p.info,&settings);
            let output=codes(&p.export_png16(json,&wb,60,60).unwrap());
            let mut errors:Vec<_>=base.iter().zip(output).map(|(a,b)|a.abs_diff(b)).collect();errors.sort_unstable();
            if dt!=0.0 || di!=0.0 {assert!(m.is_some(),"nearby custom must exercise rebalance");}
            if dt.abs()<=0.001 && di.abs()<=0.001 {assert!(*errors.last().unwrap()<=1,"fixture WB continuity outside identity fast path");}
            nearby.push(json!({"deltaTemperature":dt,"deltaTint":di,"rebalanceUsed":m.is_some(),"maxU16":errors.last(),
                "meanU16":errors.iter().map(|v|*v as f64).sum::<f64>()/errors.len() as f64,"p99U16":errors[errors.len()*99/100]}));
        }
        let off=u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        let n=u16::from_le_bytes(bytes[off..off+2].try_into().unwrap()) as usize;
        let tag=(0..n).map(|i|off+2+12*i).find(|&i|u16::from_le_bytes(bytes[i..i+2].try_into().unwrap())==50728).unwrap();
        let value=u32::from_le_bytes(bytes[tag+8..tag+12].try_into().unwrap()) as usize;
        let input_xy=|xy:lightcraft_color::Xy| {
            let mut input=bytes.clone();input[tag..tag+2].copy_from_slice(&50729u16.to_le_bytes());input[tag+4..tag+8].copy_from_slice(&2u32.to_le_bytes());
            for (i,v) in [xy.x,xy.y].into_iter().enumerate(){input[value+i*8..value+i*8+4].copy_from_slice(&((v*1e9).round() as u32).to_le_bytes());input[value+i*8+4..value+i*8+8].copy_from_slice(&1_000_000_000u32.to_le_bytes());}
            input
        };
        let mut boundaries=Vec::new();
        for (label,t) in [("2222-below",2221.999),("2222-above",2222.001),("4000-below",3999.999),("4000-above",4000.001)] {
            let input=input_xy(cct::temp_tint_to_xy(t,0.0));let file=format!("wb-{label}.dng");std::fs::write(format!("{path}/{file}"),&input).unwrap();
            match DngLabPhoto::new(&input) {
                Err(error)=>{
                    assert!(error.contains("experimental"),"unexpected boundary rejection: {error}");
                    boundaries.push(json!({"file":file,"nominalTemperature":t,"accepted":false,"error":error}));
                },
                Ok(p)=>{
                    let base=p.export_png16(json,r#"{"mode":"as-shot"}"#,60,60).unwrap();let baseline=codes(&base);
                    let native_file=format!("native-wb-{label}.png");std::fs::write(format!("{path}/{native_file}"),base).unwrap();
                    let mut nearby=Vec::new();
                    for (dt,di) in [(-2e-6,0.0),(2e-6,0.0),(-0.001,0.0),(0.001,0.0),(0.0,-2e-6),(0.0,2e-6),(0.0,-0.001),(0.0,0.001)] {
                        let wb=json!({"mode":"custom","temperature":p.info.as_shot_temp+dt,"tint":p.info.as_shot_tint+di}).to_string();
                        let settings=p.settings(json,&wb).unwrap();assert!(lightcraft_pipeline::local::wb_matrix_for(&p.info,&settings).is_some());
                        let output=codes(&p.export_png16(json,&wb,60,60).unwrap());let mut errors:Vec<_>=baseline.iter().zip(output).map(|(a,b)|a.abs_diff(b)).collect();errors.sort_unstable();
                        nearby.push(json!({"deltaTemperature":dt,"deltaTint":di,"rebalanceUsed":true,"maxU16":errors.last(),
                            "meanU16":errors.iter().map(|v|*v as f64).sum::<f64>()/errors.len() as f64,"p99U16":errors[errors.len()*99/100]}));
                    }
                    boundaries.push(json!({"file":file,"nativeFile":native_file,"nominalTemperature":t,"accepted":true,"facts":serde_json::from_str::<Value>(&p.facts_json()).unwrap(),"nearby":nearby}));
                },
            }
        }
        std::fs::write(format!("{path}/wb-boundary-manifest.json"),serde_json::to_vec_pretty(&boundaries).unwrap()).unwrap();
        // A counterexample found by the earlier grid scan passes xy tolerance but fails matrix identity.
        let color=&p.info.camera_color.as_ref().unwrap().tags;let xy=lightcraft_color::Xy::new(0.221,0.264);
        let (t,tint)=cct::xy_to_temp_tint(xy);let canonical=cct::temp_tint_to_xy(t,tint);
        let xy_error=(canonical.x-xy.x).abs().max((canonical.y-xy.y).abs());assert!(xy_error<=1e-4);
        let m=lightcraft_raw::color::rebalance(color,xy,canonical).unwrap();
        let delta=(0..3).flat_map(|i|(0..3).map(move|j|(m.0[i][j]-if i==j {1.0}else{0.0}).abs())).fold(0.0,f64::max);assert!(delta>2e-4);
        let error=DngLabPhoto::new(&input_xy(xy)).err().expect("matrix gate must reject before develop");assert!(error.contains("identity matrix delta"));
        let matrix_case=json!({"whiteXy":{"x":xy.x,"y":xy.y},"roundtripMaxAbsXy":xy_error,"maxMatrixDelta":delta,"error":error});
        let mut sources=Vec::new();
        for xi in [20u32,25,30,35,40,45,50,55,60] {for yi in [20u32,25,30,35,40,45,50,55,60] {
            if xi+yi>=100 {continue;}
            let mut input=bytes.clone();input[tag..tag+2].copy_from_slice(&50729u16.to_le_bytes());input[tag+4..tag+8].copy_from_slice(&2u32.to_le_bytes());
            for (i,v) in [xi,yi].into_iter().enumerate(){input[value+i*8..value+i*8+4].copy_from_slice(&v.to_le_bytes());input[value+i*8+4..value+i*8+8].copy_from_slice(&100u32.to_le_bytes());}
            if let Ok(p)=DngLabPhoto::new(&input) {
                let xy=p.info.camera_color.as_ref().unwrap().developed_for;let rt=cct::temp_tint_to_xy(p.info.as_shot_temp,p.info.as_shot_tint);
                let wb=json!({"mode":"custom","temperature":p.info.as_shot_temp,"tint":p.info.as_shot_tint}).to_string();
                let accepted=p.settings(json,&wb).is_ok();
                let nearby_max=if accepted {
                    let dt=if p.info.as_shot_temp>49999.0 {-2e-6}else{2e-6};
                    let near=json!({"mode":"custom","temperature":p.info.as_shot_temp+dt,"tint":p.info.as_shot_tint}).to_string();
                    let a=codes(&p.export_png16(json,r#"{"mode":"as-shot"}"#,60,60).unwrap());
                    let b=codes(&p.export_png16(json,&near,60,60).unwrap());
                    Some(a.iter().zip(b).map(|(a,b)|a.abs_diff(b)).max().unwrap())
                }else{None};
                sources.push(json!({"whiteXy":{"x":xy.x,"y":xy.y},"temperature":p.info.as_shot_temp,"tint":p.info.as_shot_tint,
                    "roundtripMaxAbsXy":(rt.x-xy.x).abs().max((rt.y-xy.y).abs()),"customFactsAccepted":accepted,"near2e6KelvinMaxU16":nearby_max}));
            }
        }}
        let report=json!({"fixtureWhiteXy":{"x":shot.x,"y":shot.y},"fixtureRoundtripXy":{"x":rt.x,"y":rt.y},
            "fixtureRoundtripMaxAbsXy":(rt.x-shot.x).abs().max((rt.y-shot.y).abs()),"nearby":nearby,"acceptedSourceWhites":sources,"matrixGateCase":matrix_case,
            "status":"PASS; experimental WB numeric admission; output deltas are observed, not a universal continuity bound"});
        std::fs::write(format!("{path}/wb-coordinate-diagnostic.json"),serde_json::to_vec_pretty(&report).unwrap()).unwrap();
    }
}
