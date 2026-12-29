use lightcraft_pipeline::local::guided;
use lightcraft_raster::{blur::gaussian, par_join, par_rows, Plane};

// Allocating self-guided path from LightCraft ae7ac42 (local.rs).
fn guided_reference(p: &Plane, sigma: f32, eps: f32) -> Plane {
    let (mean, corr) = par_join(|| gaussian(p, sigma), || gaussian(&p.map(|v| v * v), sigma));
    let a = corr.zip_map(&mean, |c, m| {
        let var = (c - m * m).max(0.0);
        var / (var + eps)
    });
    let b = mean.zip_map(&a, |m, a| m - a * m);
    let (a, b) = par_join(|| gaussian(&a, sigma), || gaussian(&b, sigma));
    let mut q = Plane::new(p.width, p.height);
    par_rows(&mut q.data, p.width, |y, row| {
        for ((v, pv), (av, bv)) in row.iter_mut().zip(p.row(y)).zip(a.row(y).iter().zip(b.row(y))) {
            *v = av * pv + bv;
        }
    });
    q
}

#[test]
fn guided_reuses_coefficients_without_changing_bits() {
    let single = Plane::new(1, 1).map(|_| -0.25);
    let mut horizontal = Plane::new(7, 1);
    horizontal.data = vec![-1.0, -0.0, 0.0, 1e-9, 0.1, 1.0, 4096.0];
    let vertical = horizontal.transpose();
    let mut step_noise = Plane::new(17, 9);
    for (i, v) in step_noise.data.iter_mut().enumerate() {
        let noise = ((i as u32).wrapping_mul(2_654_435_761) >> 24) as f32 / 1024.0;
        *v = if i % 17 < 8 { noise - 0.125 } else { 0.75 + noise };
    }
    let low = step_noise.map(|v| v * 1e-9);
    let large = step_noise.map(|v| v * 4096.0);
    let cases = [
        ("empty", Plane::new(0, 0)),
        ("zero width", Plane::new(0, 7)),
        ("zero height", Plane::new(7, 0)),
        ("single", single),
        ("horizontal", horizontal),
        ("vertical", vertical),
        ("step/noise", step_noise),
        ("low", low),
        ("large", large),
    ];

    for (name, p) in cases {
        let original: Vec<_> = p.data.iter().map(|v| v.to_bits()).collect();
        for (sigma, eps) in [
            (0.0, 0.002),
            (0.3, 0.3),
            (1.0, 1e-7),
            (1.5, 0.002),
            (2.0, 0.01),
            (2.5, 0.04),
            (3.0, 0.1),
            (3.5, 0.252),
            (32.0, 1e-12),
            (32.0, 8.0),
        ] {
            let reference = guided_reference(&p, sigma, eps);
            let actual = guided(&p, sigma, eps);
            assert_eq!((actual.width, actual.height), (p.width, p.height), "{name}");
            assert_eq!(actual.data.len(), original.len(), "{name}");
            for (i, (actual, reference)) in actual.data.iter().zip(&reference.data).enumerate() {
                assert_eq!(actual.to_bits(), reference.to_bits(), "{name}: sigma={sigma}, eps={eps}, pixel={i}");
            }
            assert!(p.data.iter().map(|v| v.to_bits()).eq(original.iter().copied()), "{name}: input changed");
        }
    }
}
