use std::error::Error;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, Write};
use std::path::Path;

use tiff::ColorType;
use tiff::decoder::{Decoder, DecodingResult, Limits};
use tiff::tags::Tag;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const MAX_PIXELS: u64 = 10_000_000;
const MAX_SIDE: u32 = 8_192;
const MAX_TIFF_BYTES: u64 = 64 * 1024 * 1024;

pub struct Calibration {
    base: [u16; 3],
    dense: [u16; 3],
}

impl Calibration {
    pub fn new(base: [u16; 3], dense: [u16; 3]) -> Result<Self> {
        if (0..3).any(|c| dense[c] == 0 || dense[c] >= base[c]) {
            return Err("each channel requires 0 < dense < base".into());
        }
        Ok(Self { base, dense })
    }

    fn channel_tables(&self) -> [Vec<u16>; 3] {
        let spans: [f64; 3] =
            std::array::from_fn(|c| (f64::from(self.base[c]) / f64::from(self.dense[c])).ln());
        // Use one log-exposure range so equal normalized densities stay neutral.
        let exposure_span = spans.iter().sum::<f64>() / 3.0;
        let white = exposure_span.exp_m1();
        std::array::from_fn(|c| {
            let base = f64::from(self.base[c]);
            let span = spans[c];
            (0..=u16::MAX)
                .map(|code| {
                    if code <= self.dense[c] {
                        return u16::MAX;
                    }
                    if code >= self.base[c] {
                        return 0;
                    }
                    let density = (base / f64::from(code)).ln() / span;
                    let linear = (density * exposure_span).exp_m1() / white;
                    let srgb = if linear <= 0.0031308 {
                        12.92 * linear
                    } else {
                        1.055 * linear.powf(1.0 / 2.4) - 0.055
                    };
                    (srgb * f64::from(u16::MAX)).round() as u16
                })
                .collect()
        })
    }
}

fn read_scan(file: File) -> Result<(u32, u32, Vec<u16>)> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > MAX_TIFF_BYTES {
        return Err("input must be a regular TIFF file of at most 64 MiB".into());
    }
    let mut input = BufReader::new(file);
    let mut signature = [0; 4];
    input.read_exact(&mut signature)?;
    if !matches!(&signature, b"II*\0" | b"MM\0*") {
        return Err("input must be a classic TIFF file".into());
    }
    input.rewind()?;
    let mut limits = Limits::default();
    limits.decoding_buffer_size = MAX_PIXELS as usize * 6;
    limits.intermediate_buffer_size = limits.decoding_buffer_size;
    let mut decoder = Decoder::new(input)?.with_limits(limits);
    let (width, height) = decoder.dimensions()?;
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_PIXELS || width.max(height) > MAX_SIDE {
        return Err("TIFF must be at most 10 megapixels and 8192 pixels on either side".into());
    }

    if decoder.more_images()
        || decoder.colortype()? != ColorType::RGB(16)
        || decoder.get_tag_unsigned::<u16>(Tag::PhotometricInterpretation)? != 2
        || decoder.get_tag_u16_vec(Tag::BitsPerSample)? != [16, 16, 16]
        || decoder
            .find_tag_unsigned::<u16>(Tag::Orientation)?
            .unwrap_or(1)
            != 1
        || decoder
            .find_tag_unsigned::<u16>(Tag::PlanarConfiguration)?
            .unwrap_or(1)
            != 1
        || decoder
            .find_tag_unsigned::<u16>(Tag::FillOrder)?
            .unwrap_or(1)
            != 1
        || !matches!(
            decoder.get_tag_unsigned::<u16>(Tag::Compression)?,
            1 | 8 | 32946
        )
        || decoder
            .find_tag_unsigned_vec::<u16>(Tag::SampleFormat)?
            .is_some_and(|samples| samples.is_empty() || samples.iter().any(|&value| value != 1))
    {
        return Err("expected one top-left, interleaved, unsigned RGB16 TIFF image with no alpha, uncompressed or Deflate".into());
    }
    // These tags can signal another image, color interpretation, transfer curve or raw data.
    for tag in [
        Tag::SubIfd,
        Tag::IccProfile,
        Tag::ExtraSamples,
        Tag::Unknown(301),
        Tag::Unknown(318),
        Tag::Unknown(319),
        Tag::Unknown(50706),
    ] {
        if decoder.find_tag(tag)?.is_some() {
            return Err(
                format!("unsupported TIFF color, raw or secondary image tag: {tag:?}").into(),
            );
        }
    }

    match decoder.read_image()? {
        DecodingResult::U16(codes) if codes.len() == pixels as usize * 3 => {
            Ok((width, height, codes))
        }
        _ => Err("decoded pixels did not match the RGB16 header".into()),
    }
}

fn encode_positive(
    out: impl Write,
    width: u32,
    height: u32,
    mut codes: Vec<u16>,
    calibration: &Calibration,
) -> Result<()> {
    let tables = calibration.channel_tables();
    for rgb in codes.chunks_exact_mut(3) {
        for (channel, code) in rgb.iter_mut().enumerate() {
            *code = tables[channel][usize::from(*code)];
        }
    }
    let mut encoder = png::Encoder::new(out, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Sixteen);
    encoder.set_source_srgb(png::SrgbRenderingIntent::RelativeColorimetric);
    let mut writer = encoder.write_header()?;
    {
        let mut stream = writer.stream_writer()?;
        let mut big_endian = vec![0; width as usize * 6];
        for row in codes.chunks_exact(width as usize * 3) {
            for (encoded, code) in big_endian.chunks_exact_mut(2).zip(row) {
                encoded.copy_from_slice(&code.to_be_bytes());
            }
            stream.write_all(&big_endian)?;
        }
        stream.finish()?;
    }
    writer.finish()?;
    Ok(())
}

/// The caller must verify that the scanner exported untagged linear sRGB-basis
/// transmission values. A TIFF sample type alone does not establish this.
pub fn convert_linear_srgb(
    source: &Path,
    destination: &Path,
    calibration: &Calibration,
) -> Result<(u32, u32)> {
    if !destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
    {
        return Err("output filename must end in .png".into());
    }
    let (width, height, codes) = read_scan(File::open(source)?)?;
    let folder = destination
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut staged = tempfile::NamedTempFile::new_in(folder)?;
    let mut writer = BufWriter::new(staged.as_file_mut());
    encode_positive(&mut writer, width, height, codes, calibration)?;
    writer.flush()?;
    drop(writer);
    staged.as_file().sync_all()?;
    staged.persist_noclobber(destination)?;
    Ok((width, height))
}
