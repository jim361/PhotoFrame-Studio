use super::into_oriented;
use lightcraft_geom::Orientation;
use lightcraft_raster::Rgb32f;

#[test]
fn matches_independent_exif_order_for_three_by_two() {
    // The stored rows are [0, 1, 2] and [3, 4, 5].
    let cases = [
        ((3, 2), [0, 1, 2, 3, 4, 5]),
        ((3, 2), [2, 1, 0, 5, 4, 3]),
        ((3, 2), [5, 4, 3, 2, 1, 0]),
        ((3, 2), [3, 4, 5, 0, 1, 2]),
        ((2, 3), [0, 3, 1, 4, 2, 5]),
        ((2, 3), [3, 0, 4, 1, 5, 2]),
        ((2, 3), [5, 2, 4, 1, 3, 0]),
        ((2, 3), [2, 5, 1, 4, 0, 3]),
    ];
    for (i, (size, order)) in cases.into_iter().enumerate() {
        let image = Rgb32f::from_fn(3, 2, |x, y| [(y * 3 + x) as f32; 3]);
        let actual = into_oriented(image, Orientation::from_exif(i as u16 + 1));
        assert_eq!((actual.width, actual.height), size, "EXIF {}", i + 1);
        assert_eq!(actual.data, order.map(|i| [i as f32; 3]), "EXIF {}", i + 1);
    }
}

fn assert_same_bits(a: &Rgb32f, b: &Rgb32f, exif: u16) {
    assert_eq!((a.width, a.height), (b.width, b.height), "EXIF {exif}");
    assert_eq!(a.data.len(), b.data.len(), "EXIF {exif}");
    for (i, (p, q)) in a.data.iter().zip(&b.data).enumerate() {
        assert_eq!(p.map(f32::to_bits), q.map(f32::to_bits), "EXIF {exif}, pixel {i}");
    }
}

#[test]
fn preserves_bits_against_pinned_upstream_and_round_trips() {
    for (w, h) in [(1, 1), (1, 19), (23, 1), (16, 16), (17, 13), (64, 32), (31, 29)] {
        for exif in 1..=8 {
            let o = Orientation::from_exif(exif);
            let mut image = Rgb32f::from_fn(w, h, |x, y| {
                let i = (y * w + x) as u32;
                let sign = (i & 1) << 31;
                [sign, sign | (0x7fc0_0001 + i), sign | 0x7f80_0000].map(f32::from_bits)
            });
            image.data.reserve_exact(17);
            let (ptr, cap) = (image.data.as_ptr(), image.data.capacity());
            let original = image.clone();
            let expected = original.clone().into_oriented(o);
            let actual = into_oriented(image, o);
            assert_same_bits(&actual, &expected, exif);
            assert_eq!(actual.data.as_ptr(), ptr, "EXIF {exif}");
            assert_eq!(actual.data.capacity(), cap, "EXIF {exif}");
            let (ptr, cap) = (actual.data.as_ptr(), actual.data.capacity());
            let restored = into_oriented(actual, o.inverse());
            assert_same_bits(&restored, &original, exif);
            assert_eq!(restored.data.as_ptr(), ptr, "EXIF {exif}");
            assert_eq!(restored.data.capacity(), cap, "EXIF {exif}");
        }
    }
}
