use lightcraft_codecs::{Error, Result};
use std::io::{self, Write};

#[derive(Default)]
struct PngSink(Vec<u8>);

fn reserve_len(len: usize, incoming: usize) -> usize {
    // Leave room for the final IDAT CRC and IEND when the buffer has to grow.
    incoming
        .checked_add(16)
        .filter(|&padded| padded <= (isize::MAX as usize).saturating_sub(len))
        .unwrap_or(incoming)
}

impl Write for PngSink {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > self.0.capacity() - self.0.len() {
            self.0.reserve_exact(reserve_len(self.0.len(), bytes.len()));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn encode_rgb16(
    width: u32,
    height: u32,
    mut samples: Vec<u16>,
    icc: &[u8],
) -> Result<Vec<u8>> {
    if width == 0 || height == 0 {
        return Err(Error::Encode("zero dimension".into()));
    }
    let need = u64::from(width)
        .checked_mul(u64::from(height))
        .and_then(|pixels| pixels.checked_mul(3))
        .and_then(|count| usize::try_from(count).ok())
        .ok_or_else(|| Error::Encode("image too large".into()))?;
    let have = samples.len();
    let samples = samples
        .get_mut(..need)
        .ok_or_else(|| Error::Encode(format!("sample buffer too short: {have} < {need}")))?;

    // The render owns these samples, so PNG can borrow their big-endian bytes.
    for sample in &mut *samples {
        *sample = sample.to_be();
    }

    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgb;
    info.bit_depth = png::BitDepth::Sixteen;
    info.icc_profile = Some(icc.to_vec().into());

    let mut sink = PngSink::default();
    let png_error = |err: png::EncodingError| Error::Encode(err.to_string());
    let mut encoder = png::Encoder::with_info(&mut sink, info).map_err(png_error)?;
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(png_error)?;
    writer
        .write_image_data(bytemuck::cast_slice::<u16, u8>(samples))
        .map_err(png_error)?;
    writer.finish().map_err(png_error)?;
    Ok(sink.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lightcraft_codecs::{EncodeImage, EncodeMeta, NamedSpace, Samples, encode_png, icc};
    use std::io::Cursor;

    #[test]
    fn sink_uses_existing_space_through_exact_fit() {
        let mut sink = PngSink(Vec::with_capacity(32));
        let capacity = sink.0.capacity();
        let ptr = sink.0.as_ptr();
        assert_eq!(sink.write(&[]).unwrap(), 0);
        assert!(sink.0.is_empty());
        sink.write_all(&vec![0x89; capacity - 3]).unwrap();
        sink.write_all(b"end").unwrap();
        assert_eq!(sink.write(&[]).unwrap(), 0);
        sink.flush().unwrap();
        assert_eq!(sink.0.len(), capacity);
        assert_eq!(sink.0.capacity(), capacity);
        assert_eq!(sink.0.as_ptr(), ptr);
        assert_eq!(&sink.0[capacity - 3..], b"end");
    }

    #[test]
    fn sink_preserves_chunks_and_keeps_tail_in_place() {
        let mut sink = PngSink::default();
        let mut expected = Vec::new();
        for byte in 1..=3 {
            let header = [byte; 8];
            let body = vec![byte; 4096 * usize::from(byte)];
            sink.write_all(&header).unwrap();
            sink.write_all(&body).unwrap();
            expected.extend(header);
            expected.extend(body);

            let (capacity, ptr) = (sink.0.capacity(), sink.0.as_ptr());
            for tail in 0..16 {
                assert_eq!(sink.write(&[tail]).unwrap(), 1);
                expected.push(tail);
                assert_eq!(sink.0.capacity(), capacity);
                assert_eq!(sink.0.as_ptr(), ptr);
            }
        }
        assert_eq!(sink.0, expected);
    }

    #[test]
    fn sink_drops_only_optional_padding_at_allocation_limits() {
        let limit = isize::MAX as usize;
        assert_eq!(reserve_len(limit - 17, 1), 17);
        for available in 1..=16 {
            assert_eq!(reserve_len(limit - available, 1), 1);
        }
        assert_eq!(reserve_len(0, limit), limit);
        assert_eq!(reserve_len(1, limit), limit);
        assert_eq!(reserve_len(0, usize::MAX), usize::MAX);
        assert_eq!(reserve_len(usize::MAX, 17), 17);
    }

    fn reference(width: u32, height: u32, samples: &[u16], icc: &[u8]) -> Result<Vec<u8>> {
        encode_png(
            &EncodeImage::new(width, height, 3, Samples::U16(samples)),
            &EncodeMeta {
                icc: Some(icc),
                ..Default::default()
            },
        )
    }

    fn assert_parity(width: u32, height: u32, samples: Vec<u16>) -> Vec<u8> {
        let profile = icc::write_named(NamedSpace::Srgb);
        let expected = reference(width, height, &samples, &profile).unwrap();
        let decoded_samples = &samples[..(width * height * 3) as usize];
        let actual = encode_rgb16(width, height, samples.clone(), &profile).unwrap();
        assert!(actual == expected, "PNG bytes differ for {width}×{height}");

        let mut reader = png::Decoder::new(Cursor::new(&actual))
            .read_info()
            .unwrap();
        assert_eq!(reader.info().icc_profile.as_deref(), Some(profile.as_slice()));
        let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut decoded).unwrap();
        assert_eq!((frame.width, frame.height), (width, height));
        assert_eq!(frame.color_type, png::ColorType::Rgb);
        assert_eq!(frame.bit_depth, png::BitDepth::Sixteen);
        assert!(
            decoded[..frame.buffer_size()]
                .chunks_exact(2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .eq(decoded_samples.iter().copied()),
            "decoded samples differ for {width}×{height}"
        );
        actual
    }

    #[test]
    fn rgb16_matches_codec_and_round_trips_samples_and_icc() {
        assert_parity(1, 1, vec![0, 1, u16::MAX]);
        for (width, height) in [(1, 17), (17, 1), (23, 11)] {
            let mut samples: Vec<_> = (0..width * height * 3)
                .map(|i| 0x8100 | ((i * 13) & 0xff) as u16)
                .collect();
            samples.extend_from_slice(&[0xffff, 0xabcd]);
            assert_parity(width, height, samples);
        }
    }

    #[test]
    fn rgb16_noise_matches_codec_when_fast_compression_falls_back() {
        let (width, height) = (257, 131);
        let mut state = 0x6d2b79f5u32;
        let noise = (0..width * height * 3)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                (state >> 16) as u16
            })
            .collect();
        let png = assert_parity(width, height, noise);

        let mut chunk = &png[8..];
        let idat = loop {
            let len = u32::from_be_bytes(chunk[..4].try_into().unwrap()) as usize;
            if &chunk[4..8] == b"IDAT" {
                break &chunk[8..8 + len];
            }
            chunk = &chunk[12 + len..];
        };
        // After the two-byte zlib header, DEFLATE BTYPE=00 marks a stored block.
        assert_eq!((idat[2] >> 1) & 0b11, 0, "expected stored fallback");
    }

    #[test]
    fn rgb16_rejects_zero_short_and_overflow() {
        for (width, height, expected) in [
            (0, 1, "encode error: zero dimension"),
            (1, 0, "encode error: zero dimension"),
            (1, 1, "encode error: sample buffer too short: 2 < 3"),
        ] {
            let samples = vec![0, 1];
            assert_eq!(
                reference(width, height, &samples, &[]).unwrap_err().to_string(),
                expected
            );
            assert_eq!(
                encode_rgb16(width, height, samples, &[]).unwrap_err().to_string(),
                expected
            );
        }
        assert!(matches!(
            encode_rgb16(u32::MAX, u32::MAX, Vec::new(), &[]),
            Err(Error::Encode(message)) if message == "image too large"
        ));
    }
}
