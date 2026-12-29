use std::fmt::Debug;

use lightcraft_pipeline::{
    local::{NrColor, NrLum, apply_nr, log_lum},
    masks::chromaticity,
};
use lightcraft_raster::{
    Image, Plane, Rgb32f,
    blur::{gaussian, radii_for},
    par_join,
    resample::Pixel,
};

#[path = "../vendor/legacy-test/owned_blur.rs"]
mod owned_blur;
use owned_blur::gaussian_owned;

const SIZES: [(usize, usize); 12] = [
    (0, 0), (0, 7), (7, 0), (1, 1), (17, 1), (1, 17), (17, 9),
    (17, 31), (17, 32), (17, 33), (17, 64), (17, 65),
];
const SIGMAS: [f32; 13] = [
    0.0, 0.3, 0.30001, 0.58, 0.6, 1.0, 1.2, 2.5, 32.0,
    f32::NAN, f32::INFINITY, -1.0, f32::NEG_INFINITY,
];

fn step_noise(w: usize, h: usize) -> Plane {
    let mut p = Plane::new(w, h);
    for (i, v) in p.data.iter_mut().enumerate() {
        let noise = ((i as u32).wrapping_mul(2_654_435_761) >> 24) as f32 / 1024.0;
        *v = if i % w < w.div_ceil(2) { noise - 0.25 } else { noise + 0.75 };
    }
    p
}

fn assert_image_bits<T: Copy, B: Debug + Eq>(
    actual: &Image<T>, expected: &Image<T>, bits: impl Fn(T) -> B, case: &str,
) {
    assert_eq!((actual.width, actual.height), (expected.width, expected.height), "{case}");
    assert_eq!(actual.data.len(), expected.data.len(), "{case}");
    for (i, (&a, &b)) in actual.data.iter().zip(&expected.data).enumerate() {
        assert_eq!(bits(a), bits(b), "{case}, pixel={i}");
    }
}

fn check_blur<T: Pixel, B: Debug + Eq>(input: Image<T>, bits: impl Fn(T) -> B, scale: f32) {
    for sigma in SIGMAS {
        let expected = gaussian(&input, sigma);
        let actual = gaussian_owned(input.clone(), sigma);
        let case = format!("{}x{}, sigma={sigma}, scale={scale}", input.width, input.height);
        assert_image_bits(&actual, &expected, &bits, &case);
    }
}

#[test]
fn scalar_blur_matches_raster_bits() {
    // Cover all vertical swap counts, including a mix of zero and nonzero radii.
    for (sigma, count) in [(0.30001, 0), (0.6, 1), (1.2, 2), (2.5, 3)] {
        let radii = radii_for(sigma, 17, 33).unwrap();
        assert_eq!(radii.iter().filter(|&&r| r != 0).count(), count);
    }
    for (w, h) in SIZES {
        let p = step_noise(w, h);
        for scale in [1.0, 1e-9, 4096.0] {
            check_blur(p.map(|v| v * scale), f32::to_bits, scale);
        }
    }
}

#[test]
fn rgb_blur_matches_raster_bits() {
    for (w, h) in SIZES {
        let p = step_noise(w, h);
        for scale in [1.0, 1e-9, 4096.0] {
            check_blur(
                p.map(|v| [v * scale, (0.5 - v) * scale, v * -0.0]),
                |rgb| rgb.map(f32::to_bits),
                scale,
            );
        }
    }
}

// The allocating guided formula from pinned LightCraft, independent of local::guided.
fn guided_reference(p: &Plane, sigma: f32, eps: f32) -> Plane {
    let (mean, corr) = par_join(|| gaussian(p, sigma), || gaussian(&p.map(|v| v * v), sigma));
    let a = corr.zip_map(&mean, |c, m| {
        let var = (c - m * m).max(0.0);
        var / (var + eps)
    });
    let b = mean.zip_map(&a, |m, a| m - a * m);
    let (a, b) = par_join(|| gaussian(&a, sigma), || gaussian(&b, sigma));
    let mut q = Plane::new(p.width, p.height);
    for (((q, a), p), b) in q.data.iter_mut().zip(a.data).zip(&p.data).zip(b.data) {
        *q = a * p + b;
    }
    q
}

fn nr_reference(mut img: Rgb32f, lum: Option<NrLum>, col: Option<NrColor>) -> Rgb32f {
    if let Some(nr) = lum {
        let l = img.map(log_lum);
        let f = guided_reference(&l, nr.sigma, nr.eps);
        for ((p, f), l) in img.data.iter_mut().zip(f.data).zip(l.data) {
            let d = (f - l) * nr.k;
            let g = d.exp2();
            *p = p.map(|v| v * g);
        }
    }
    if let Some(nr) = col {
        let yl = img.luminance();
        let chroma = img.map(chromaticity);
        let b = gaussian(&chroma, nr.sigma);
        for (((p, c0), cb), yl) in img.data.iter_mut().zip(chroma.data).zip(b.data).zip(yl.data) {
            *p = [0, 1, 2].map(|k| ((c0[k] + (cb[k] - c0[k]) * nr.t) * yl).max(0.0));
        }
    }
    img
}

#[test]
fn noise_reduction_matches_borrowed_reference_bits() {
    for (w, h) in [(17, 9), (13, 65)] {
        let mut img = step_noise(w, h).map(|v| [v, v * 0.7 + 0.03, v * 1.3 - 0.02]);
        let clamp = 1e-6_f32;
        img.data[..6].copy_from_slice(&[
            [-1e-8, 0.0, 2e-8],
            [0.0, 1e-9, 0.0],
            [clamp * 0.999; 3],
            [clamp; 3],
            [clamp * 1.001; 3],
            [1e-7, 1.5e-6, -3e-8],
        ]);
        let l = img.luminance();
        assert!(l.data[2] < clamp && l.data[4] > clamp);
        for sigma in [0.3, 0.6, 1.2, 3.5] {
            let lum = Some(NrLum { sigma, eps: 0.04, k: 0.72 });
            let col = Some(NrColor { sigma, t: 0.61 });
            for (lum, col) in [(None, col), (lum, None), (lum, col)] {
                let expected = nr_reference(img.clone(), lum, col);
                let mut actual = img.clone();
                apply_nr(&mut actual, lum, col);
                let case = format!("{w}x{h}, lum={lum:?}, col={col:?}");
                assert_image_bits(&actual, &expected, |rgb| rgb.map(f32::to_bits), &case);
            }
        }
    }
}
