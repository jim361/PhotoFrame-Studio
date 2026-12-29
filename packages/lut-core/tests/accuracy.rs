use photoframe_lut::{Error, Layout, Lut3d};

fn grid(size: usize, value: impl Fn([f64; 3]) -> [f32; 3]) -> Vec<[f32; 3]> {
    let mut data = Vec::new();
    for b in 0..size {
        for g in 0..size {
            for r in 0..size {
                data.push(value([r, g, b].map(|v| v as f64 / (size - 1) as f64)));
            }
        }
    }
    data
}

// This oracle sums the eight corner products directly in f64. It does not call
// the core's coordinate tables or nested lerps and uses separate axis indexing.
fn weighted_reference(
    table: &[[f32; 3]],
    n: usize,
    src: [u16; 3],
    max: u16,
    domains: [[f64; 2]; 3],
    strength: u8,
) -> [u16; 3] {
    let weights = src.map(|v| f64::from(v) / f64::from(max));
    let coordinate: [f64; 3] = std::array::from_fn(|k| {
        let [lo, hi] = domains[k];
        ((weights[k] - lo) / (hi - lo)).clamp(0.0, 1.0) * (n - 1) as f64
    });
    let lower = coordinate.map(|v| v.floor() as usize);
    let upper = lower.map(|v| (v + 1).min(n - 1));
    let frac = std::array::from_fn::<_, 3, _>(|k| coordinate[k].fract());
    let mut rgb = [0.0; 3];
    for blue in 0..2 {
        for green in 0..2 {
            for red in 0..2 {
                let corner = [red, green, blue];
                let axis = |k| if corner[k] == 0 { lower[k] } else { upper[k] };
                let weight: f64 = corner
                    .iter()
                    .enumerate()
                    .map(|(k, &top)| if top == 0 { 1.0 - frac[k] } else { frac[k] })
                    .product();
                let entry = table[axis(2) * n * n + axis(1) * n + axis(0)];
                for c in 0..3 {
                    rgb[c] += f64::from(entry[c]) * weight;
                }
            }
        }
    }
    let fraction = f64::from(strength) / 100.0;
    std::array::from_fn(|c| {
        let mixed = weights[c] * (1.0 - fraction) + rgb[c] * fraction;
        (mixed.clamp(0.0, 1.0) * f64::from(max)).round() as u16
    })
}

#[test]
fn identity_zero_strength_and_alpha_are_exact_for_all_codes() {
    let identity = Lut3d::from_table(2, grid(2, |rgb| rgb.map(|v| v as f32))).unwrap();
    let swap = Lut3d::from_table(2, grid(2, |[r, g, b]| [b as f32, g as f32, r as f32])).unwrap();
    let input: Vec<_> = (0..=u8::MAX)
        .flat_map(|v| [v, !v, v.rotate_left(3), v.rotate_right(1)])
        .collect();
    let mut actual = input.clone();
    identity.apply_u8(&mut actual, Layout::Rgba, 100).unwrap();
    assert_eq!(input, actual);
    swap.apply_u8(&mut actual, Layout::Rgba, 0).unwrap();
    assert_eq!(input, actual);
    swap.apply_u8(&mut actual, Layout::Rgba, 100).unwrap();
    for (src, out) in input.chunks_exact(4).zip(actual.chunks_exact(4)) {
        assert_eq!(out, [src[2], src[1], src[0], src[3]]);
    }

    let input: Vec<_> = (0..=u16::MAX)
        .flat_map(|v| [v, !v, v.rotate_left(3), v.rotate_right(1)])
        .collect();
    let mut actual = input.clone();
    identity.apply_u16(&mut actual, Layout::Rgba, 100).unwrap();
    assert_eq!(input, actual);
    swap.apply_u16(&mut actual, Layout::Rgba, 0).unwrap();
    assert_eq!(input, actual);
    swap.apply_u16(&mut actual, Layout::Rgba, 100).unwrap();
    for (src, out) in input.chunks_exact(4).zip(actual.chunks_exact(4)) {
        assert_eq!(out, [src[2], src[1], src[0], src[3]]);
    }
    println!(
        "IDENTITY_ALPHA u8_codes={} u16_codes={} max_error=0",
        u8::MAX as usize + 1,
        u16::MAX as usize + 1
    );
}

#[test]
fn nonlinear_cube_matches_independent_f64_at_nodes_boundaries_and_outside_domain() {
    let size = 5;
    let data = grid(size, |[r, g, b]| {
        [
            (r * r + 0.3 * g - 0.15) as f32,
            (g * b + 0.15 * r) as f32,
            (0.07 + b * b * r) as f32,
        ]
    });
    let domains = [[0.25, 0.75], [0.125, 0.625], [0.375, 0.875]];
    let mut cube = format!(
        "TITLE \"tone # mix\" # a comment\r\nLUT_3D_SIZE {size}\r\nDOMAIN_MIN 0.25 0.125 0.375\r\nDOMAIN_MAX 0.75 0.625 0.875\r\n"
    );
    for [r, g, b] in &data {
        cube.push_str(&format!("{r} {g} {b} # sample\r\n"));
    }
    let lut = Lut3d::parse_cube(&cube).unwrap();
    let mut maximum = [0; 2];
    let mut cases = [0; 2];
    for (group, max) in [255, 65535].into_iter().enumerate() {
        for strength in [1, 37, 100] {
            let edge = [
                0,
                1,
                max / 8,
                max / 4,
                max / 2,
                max - max / 4,
                max - max / 8,
                max - 1,
                max,
            ];
            for r in edge {
                for g in edge {
                    for b in edge {
                        let src = [r, g, b];
                        let expected = weighted_reference(&data, size, src, max, domains, strength);
                        let actual = if group == 0 {
                            let mut pixel = src.map(|v| v as u8);
                            lut.apply_u8(&mut pixel, Layout::Rgb, strength).unwrap();
                            pixel.map(u16::from)
                        } else {
                            let mut pixel = src;
                            lut.apply_u16(&mut pixel, Layout::Rgb, strength).unwrap();
                            pixel
                        };
                        for c in 0..3 {
                            maximum[group] = maximum[group].max(actual[c].abs_diff(expected[c]));
                        }
                        cases[group] += 1;
                    }
                }
            }
        }
    }
    assert!(maximum.into_iter().all(|error| error <= 1), "{maximum:?}");
    println!(
        "F64_REFERENCE cases_u8={} cases_u16={} max_u8={} max_u16={}",
        cases[0], cases[1], maximum[0], maximum[1]
    );
}

#[test]
fn cube_rejects_invalid_dimensions_headers_rows_and_domains() {
    let samples = "0 0 0\n".repeat(8);
    let good = format!("LUT_3D_SIZE 2\n{samples}");
    let invalid = [
        "LUT_3D_SIZE 1\n".into(),
        "LUT_3D_SIZE 66\n".into(),
        format!("LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n{samples}"),
        format!("LUT_1D_SIZE 2\n{good}"),
        format!("LUT_3D_INPUT_RANGE 0 1\n{good}"),
        format!("TITLE \"open\n{good}"),
        format!("TITLE \"one\"\nTITLE \"two\"\n{good}"),
        format!("DOMAIN_MIN 0 0\n{good}"),
        format!("DOMAIN_MAX 1 1 1\nDOMAIN_MAX 2 2 2\n{good}"),
        format!("DOMAIN_MIN 1 0 0\n{good}"),
        format!("DOMAIN_MAX -1 1 1\n{good}"),
        format!("DOMAIN_MAX inf 1 1\n{good}"),
        format!("DOMAIN_MIN -1e308 0 0\nDOMAIN_MAX 1e308 1 1\n{good}"),
        format!("{good}DOMAIN_MIN 0 0 0\n"),
        format!("{good}0 0 0\n"),
        format!("0 0 0\n{good}"),
        good.replacen("0 0 0", "0 broken 0 0", 1),
        good.replacen("0 0 0", "NaN 0 0", 1),
        good.replacen("0 0 0", "Inf 0 0", 1),
        good.replacen("0 0 0", "1e80 0 0", 1),
        good.replacen("0 0 0", "0 0 0 0", 1),
        "LUT_3D_SIZE 2\n0 0 0\n".into(),
    ];
    for cube in &invalid {
        assert!(
            matches!(Lut3d::parse_cube(cube), Err(Error::Cube { .. })),
            "{cube}"
        );
    }
    assert!(Lut3d::parse_cube(&format!("\u{feff}{good}")).is_ok());
    assert_eq!(
        Lut3d::parse_cube(&" ".repeat(photoframe_lut::MAX_CUBE_BYTES + 1)).unwrap_err(),
        Error::FileSize
    );
    let lut = Lut3d::parse_cube(&good).unwrap();
    assert_eq!(
        lut.apply_u16(&mut [17; 3], Layout::Rgb, 101),
        Err(Error::InvalidStrength)
    );
    let mut invalid_rgba = [17; 3];
    assert_eq!(
        lut.apply_u8(&mut invalid_rgba, Layout::Rgba, 0),
        Err(Error::InvalidPixelCount)
    );
    assert_eq!(invalid_rgba, [17; 3]);
    println!("PARSER_REJECTIONS cases={}", invalid.len() + 1);
}
