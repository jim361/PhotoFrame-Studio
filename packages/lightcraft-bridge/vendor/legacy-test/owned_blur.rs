//! Owned-input variant of LightCraft raster blur (3fce8cc, crates/raster/src/blur.rs).

use lightcraft_raster::blur::radii_for;
use lightcraft_raster::resample::Pixel;
use lightcraft_raster::{Image, par_rows};

fn box_row<T: Pixel>(row: &mut [T], tmp: &mut Vec<T>, r: usize) {
    let w = row.len();
    if r == 0 || w == 0 {
        return;
    }
    tmp.clear();
    tmp.extend_from_slice(row);
    let s = &tmp[..];
    let last = w - 1;
    let inv = 1.0 / (2 * r + 1) as f32;
    let mut acc = T::zero();
    // the window [-r, r] with clamped edges: r copies of the first pixel, the pixels 0..=min(r, last), then the
    // last pixel for each offset past it (O(w), not O(r), however large the radius)
    acc = acc.madd(s[0], r as f32);
    for v in &s[..=r.min(last)] {
        acc = acc.madd(*v, 1.0);
    }
    // only when the window reaches past the last pixel: a NaN there must not poison a row it isn't in
    if r > last {
        acc = acc.madd(s[last], (r - last) as f32);
    }
    for x in 0..w {
        row[x] = T::zero().madd(acc, inv);
        acc = acc.madd(s[(x + r + 1).min(last)], 1.0).madd(s[x.saturating_sub(r)], -1.0);
    }
}

/// Rows per running-sum band in the vertical pass. Re-priming every `BAND` rows bounds running-sum
/// drift and keeps finite results bit-identical to the reference band-primed pass.
pub const BAND: usize = 32;

/// Re-prime one column's `c`-th channel accumulator for row `y` in the exact clamped `[-r, r]`
/// order, also returning the highest row index in `[y - r, y + r]` (clamped) with a non-finite
/// sample.
#[inline]
fn prime_channel<T: Pixel>(src: &Image<T>, x: usize, c: usize, y: usize, r: usize) -> (f32, Option<usize>) {
    let w = src.width;
    let last = src.height - 1;
    let mut acc = 0.0f32;
    let below = r.saturating_sub(y);
    if below > 0 {
        let v = src.data[x].channel(c);
        if !v.is_finite() {
            acc = acc.madd(v, 1.0);
        } else {
            for _ in 0..below {
                acc = acc.madd(v, 1.0);
            }
        }
    }
    let lo = y.saturating_sub(r);
    let hi = y.saturating_add(r).min(last);
    let mut last_bad = None;
    for yy in lo..=hi {
        let v = src.data[yy * w + x].channel(c);
        if !v.is_finite() {
            last_bad = Some(yy);
        }
        acc = acc.madd(v, 1.0);
    }
    let above = y.saturating_add(r).saturating_sub(last);
    if above > 0 {
        let v = src.data[last * w + x].channel(c);
        if !v.is_finite() || !acc.is_finite() {
            acc = acc.madd(v, 1.0);
        } else {
            for _ in 0..above {
                acc = acc.madd(v, 1.0);
            }
        }
    }
    (acc, last_bad)
}

/// Replay only the `(column, channel)` lanes whose final band accumulator is non-finite.
/// Unaffected channels keep their fast-pass running-sum output, and a poisoned channel only
/// re-primes once the highest non-finite sample row in its window has left.
fn replay_non_finite_band<T: Pixel>(src: &Image<T>, out: &mut [T], acc: &[T], y0: usize, r: usize, inv: f32) {
    let w = src.width;
    let last = src.height - 1;
    let last_k = (out.len() / w).saturating_sub(1);
    for (x, &final_acc) in acc.iter().enumerate() {
        if final_acc.is_finite() {
            continue;
        }
        for c in 0..T::CHANNELS {
            if final_acc.channel(c).is_finite() {
                continue;
            }
            let (mut a, mut last_bad) = prime_channel(src, x, c, y0, r);
            for k in 0..last_k {
                let y = y0 + k;
                out[k * w + x].set_channel(c, 0.0f32.madd(a, inv));
                let add_y = y.saturating_add(r).saturating_add(1).min(last);
                let add = src.data[add_y * w + x].channel(c);
                let sub = src.data[y.saturating_sub(r) * w + x].channel(c);
                if !add.is_finite() {
                    last_bad = Some(add_y);
                }
                if last_bad.is_some_and(|bad_y| (y + 1).saturating_sub(r) > bad_y) {
                    (a, last_bad) = prime_channel(src, x, c, y + 1, r);
                } else {
                    a = a.madd(add, 1.0).madd(sub, -1.0);
                }
            }
            out[last_k * w + x].set_channel(c, 0.0f32.madd(a, inv));
        }
    }
}

/// One vertical box pass `src → dst` (clamped edges): a running sum per column, vectorized across
/// the row, parallel over horizontal [`BAND`]-row bands. Cache-friendly — no transposes.
///
/// Each 32-row band still re-primes its full `2r + 1` starting window, so large radii pay that
/// priming cost per band. Growing the band height is intentionally avoided so floating-point
/// running-sum drift stays bounded and finite outputs remain bit-identical to the reference 32-row
/// pass.
fn box_v<T: Pixel>(src: &Image<T>, dst: &mut Image<T>, r: usize) {
    let (w, h) = (src.width, src.height);
    if w == 0 || h == 0 {
        return;
    }
    if r == 0 {
        let n = dst.data.len().min(src.data.len());
        dst.data[..n].copy_from_slice(&src.data[..n]);
        return;
    }
    let win = r.saturating_mul(2).saturating_add(1);
    let inv = 1.0 / win as f32;
    let last = h - 1;
    let row = |y: usize| &src.data[y * w..(y + 1) * w];
    par_rows(&mut dst.data, w * BAND, |b, out| {
        let y0 = b * BAND;
        let mut acc = vec![T::zero(); w];
        // Prime with [y0 - r, y0 + r] clamped to the image in exact base addition order:
        // keep the repeat loop outside the column loop so edge priming stays vectorizable across
        // columns without replacing repeated additions with a multiply (which changes rounding).
        let below = r.saturating_sub(y0);
        if below > 0 {
            let edge = row(0);
            for _ in 0..below {
                for (a, &v) in acc.iter_mut().zip(edge) {
                    *a = a.madd(v, 1.0);
                }
            }
        }
        let lo = y0.saturating_sub(r);
        let hi = y0.saturating_add(r).min(last);
        for yy in lo..=hi {
            for (a, &v) in acc.iter_mut().zip(row(yy)) {
                *a = a.madd(v, 1.0);
            }
        }
        let above = y0.saturating_add(r).saturating_sub(last);
        if above > 0 {
            let edge = row(last);
            for _ in 0..above {
                for (a, &v) in acc.iter_mut().zip(edge) {
                    *a = a.madd(v, 1.0);
                }
            }
        }
        let rows = out.len() / w;
        if rows == 0 {
            return;
        }
        let last_k = rows - 1;
        for (k, o) in out[..last_k * w].chunks_mut(w).enumerate() {
            let y = y0 + k;
            let add = row(y.saturating_add(r).saturating_add(1).min(last));
            let sub = row(y.saturating_sub(r));
            for (((d, a), &p), &m) in o.iter_mut().zip(&mut acc).zip(add).zip(sub) {
                *d = T::zero().madd(*a, inv);
                *a = a.madd(p, 1.0).madd(m, -1.0);
            }
        }
        // Final row of the band: write output without a dead accumulator slide.
        for (d, &a) in out[last_k * w..rows * w].iter_mut().zip(&acc) {
            *d = T::zero().madd(a, inv);
        }
        // Any non-finite sample entering a channel's running sum keeps that channel non-finite
        // through the end of the band because subtraction cannot clear NaN/Inf. Check once per
        // band and replay only the affected (column, channel) lanes.
        if last_k > 0 && acc.iter().any(|a| !a.is_finite()) {
            replay_non_finite_band(src, out, &acc, y0, r, inv);
        }
    });
}

pub(super) fn gaussian_owned<T: Pixel>(mut a: Image<T>, sigma: f32) -> Image<T> {
    let Some(radii) = radii_for(sigma, a.width, a.height) else {
        return a;
    };
    par_rows(&mut a.data, a.width, |_, row| {
        let mut tmp = Vec::with_capacity(row.len());
        for r in radii {
            box_row(row, &mut tmp, r);
        }
    });
    let mut b = Image::<T>::new(a.width, a.height);
    for r in radii {
        if r == 0 {
            continue;
        }
        box_v(&a, &mut b, r);
        std::mem::swap(&mut a, &mut b);
    }
    a
}
