use lightcraft_codecs::Decoded;
use lightcraft_geom::Orientation;
use lightcraft_raster::Rgb32f;

/// Consume the validated decoded pixels instead of retaining a second full RGB32f image.
pub(crate) fn into_working(decoded: Decoded) -> Rgb32f {
    let Decoded { mut image, space, alpha, .. } = decoded;
    if !space.is_working() {
        let m = space.to_working().to_f32();
        // Keep ae7ac42 codecs::mat_apply's f32 evaluation order (no fused multiply-add).
        image.map_in_place(|p| [
            m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2],
            m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2],
            m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2],
        ]);
    }
    if let Some(a) = alpha.as_ref().filter(|a| a.width == image.width && a.height == image.height) {
        for (p, &av) in image.data.iter_mut().zip(&a.data) {
            let av = av.clamp(0.0, 1.0);
            *p = p.map(|c| c * av + (1.0 - av));
        }
    }
    image
}

/// Reorder the validated working pixels from stored to display orientation.
pub(crate) fn into_oriented(mut image: Rgb32f, orientation: Orientation) -> Rgb32f {
    use Orientation::*;

    let (w, h) = (image.width, image.height);
    match orientation {
        Normal => {}
        FlipH => {
            for row in image.data.chunks_exact_mut(w) {
                row.reverse();
            }
        }
        Rotate180 => image.data.reverse(),
        FlipV => {
            let (top, bottom) = image.data.split_at_mut((h / 2) * w);
            for (a, b) in top.chunks_exact_mut(w).zip(bottom.chunks_exact_mut(w).rev()) {
                a.swap_with_slice(b);
            }
        }
        Transpose | Rotate90 | Transverse | Rotate270 => {
            let mut visited = vec![0u8; image.data.len().div_ceil(8)];
            for start in 0..image.data.len() {
                if visited[start / 8] & (1 << (start % 8)) != 0 {
                    continue;
                }

                // Carry the displaced pixel to the next destination until the cycle closes.
                let mut pixel = image.data[start];
                let mut i = start;
                loop {
                    visited[i / 8] |= 1 << (i % 8);
                    let next = axis_swap_destination(orientation, i % w, i / w, w, h);
                    std::mem::swap(&mut image.data[next], &mut pixel);
                    i = next;
                    if i == start {
                        break;
                    }
                }
            }
            (image.width, image.height) = (h, w);
        }
    }
    image
}

#[inline]
fn axis_swap_destination(o: Orientation, x: usize, y: usize, w: usize, h: usize) -> usize {
    use Orientation::*;

    match o {
        Transpose => x * h + y,
        Rotate90 => x * h + (h - 1 - y),
        Transverse => (w - 1 - x) * h + (h - 1 - y),
        Rotate270 => (w - 1 - x) * h + y,
        _ => unreachable!(),
    }
}

#[cfg(test)]
#[path = "orientation_tests.rs"]
mod orientation_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use lightcraft_codecs::{DecodeOptions, NamedSpace, SourceSpace, SpaceOrigin, decode};
    use lightcraft_raster::Plane;

    fn decoded(width: u32, height: u32) -> Decoded {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.write_header().unwrap().write_image_data(&vec![0; (width * height * 3) as usize]).unwrap();
        }
        let mut decoded = decode(&bytes, DecodeOptions::default()).unwrap();
        for (i, pixel) in decoded.image.data.iter_mut().enumerate() {
            *pixel = [((i * 73) % 257) as f32 / 128.0 - 0.5,
                ((i * 37) % 257) as f32 / 255.0, ((i * 113) % 257) as f32 / 200.0];
        }
        decoded.image.data[0] = [-0.0, 0.0, 1.0];
        decoded
    }

    #[test]
    fn consumes_rgb_allocation_and_matches_pinned_conversion_bits() {
        let mut spaces: Vec<_> = NamedSpace::ALL.into_iter()
            .map(|s| SourceSpace::named(s, SpaceOrigin::IccMatrixTrc)).collect();
        let mut custom = SourceSpace::named(NamedSpace::DisplayP3, SpaceOrigin::IccMatrixTrc);
        custom.named = None;
        custom.to_xyz_d50.0[0][1] += 0.001;
        spaces.push(custom);
        for space in spaces {
            for (w, h) in [(17, 13), (1, 19), (23, 1)] {
                for alpha_case in 0..4 {
                    let mut decoded = decoded(w, h);
                    decoded.space = space.clone();
                    if alpha_case != 0 {
                        let mut alpha = Plane::new(w as usize, h as usize);
                        alpha.data.fill(1.0);
                        if alpha_case == 2 {
                            for (i, a) in alpha.data.iter_mut().enumerate() {
                                *a = [-1.0, 0.0, 0.125, 0.5, 1.0, 2.0][i % 6];
                            }
                        }
                        if alpha_case == 3 { alpha.width += 1; }
                        decoded.alpha = Some(alpha);
                    }
                    let reference = decoded.to_working();
                    let pointer = decoded.image.data.as_ptr();
                    let capacity = decoded.image.data.capacity();
                    let actual = into_working(decoded);
                    assert_eq!(actual.data.as_ptr(), pointer);
                    assert_eq!(actual.data.capacity(), capacity);
                    assert_eq!((actual.width, actual.height), (reference.width, reference.height));
                    for (a, b) in actual.data.iter().zip(reference.data) {
                        assert_eq!(a.map(f32::to_bits), b.map(f32::to_bits), "{space:?}, alpha={alpha_case}");
                    }
                }
            }
        }
    }
}
