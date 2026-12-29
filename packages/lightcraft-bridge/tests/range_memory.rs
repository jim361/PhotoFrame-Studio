//! Synthetic 96x64 allocator evidence, not a 12MP/WASM/OS measurement.
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use lightcraft_develop::{DevelopSettings, Mask, MaskComponent, MaskOp, MaskShape};
use lightcraft_geom::Point;
use lightcraft_pipeline::{geometry::Frame, masks::evaluate_one};
use photoframe_lightcraft_bridge::color_range_srgb_sample;
use lightcraft_raster::{Plane, Rgb32f};

struct Counter;
static TRACK: AtomicBool = AtomicBool::new(false);
static SIZE: AtomicUsize = AtomicUsize::new(0);
static ALLOCS: AtomicUsize = AtomicUsize::new(0);
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
fn added(layout: Layout) {
    if TRACK.load(SeqCst) && layout.size() == SIZE.load(SeqCst) {
        ALLOCS.fetch_add(1, SeqCst);
        let live = LIVE.fetch_add(1, SeqCst) + 1;
        PEAK.fetch_max(live, SeqCst);
    }
}
unsafe impl GlobalAlloc for Counter {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(layout) }; if !p.is_null() { added(layout); } p
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let p = unsafe { System.alloc_zeroed(layout) }; if !p.is_null() { added(layout); } p
    }
    unsafe fn dealloc(&self, p: *mut u8, layout: Layout) {
        if TRACK.load(SeqCst) && layout.size() == SIZE.load(SeqCst) { LIVE.fetch_sub(1, SeqCst); }
        unsafe { System.dealloc(p, layout) }
    }
}
#[global_allocator]
static ALLOCATOR: Counter = Counter;

#[test]
fn range_plane_allocation_is_transient_and_does_not_add_a_retained_plane() {
    let (w, h) = (96, 64);
    let img = Rgb32f::new(w, h);
    let log = Plane::new(w, h);
    let frame = Frame::new(w, h, &DevelopSettings::default(), true);
    let radial = MaskShape::Radial { center: Point::new(0.5, 0.5), rx: 0.3, ry: 0.3, angle: 0.0, feather: 50.0, invert: false };
    let linear = MaskShape::Linear { start: Point::new(0.1, 0.1), end: Point::new(0.9, 0.9) };
    let brush: MaskShape = serde_json::from_value(serde_json::json!({"kind":"brush","strokes":[{"points":[{"x":0.3,"y":0.4},{"x":0.6,"y":0.5}],"size":0.1,"feather":50,"flow":80,"density":100,"erase":false}]})).unwrap();
    let ranges = [None, Some(MaskShape::LuminanceRange { lo: 0.2, hi: 0.8, lo_feather: 0.1, hi_feather: 0.1 }),
        Some(MaskShape::ColorRange { samples: vec![color_range_srgb_sample([0.5; 3])], refine: 50.0 })];
    for (geometry, shape) in [radial, linear, brush].into_iter().enumerate() {
        let mut baseline = None;
        for (range, filter) in ranges.iter().enumerate() {
            let mut mask = Mask::default();
            mask.components.push(MaskComponent { name: None, op: MaskOp::Add, invert: false, shape: shape.clone() });
            if let Some(filter) = filter { mask.components.push(MaskComponent { name: None, op: MaskOp::Intersect, invert: false, shape: filter.clone() }); }
            SIZE.store(w * h * size_of::<f32>(), SeqCst);
            ALLOCS.store(0, SeqCst); LIVE.store(0, SeqCst); PEAK.store(0, SeqCst);
            TRACK.store(true, SeqCst);
            let alpha = evaluate_one(&mask, &frame, w, h, &img, &log, 0.0, None);
            let allocated = ALLOCS.load(SeqCst); let peak = PEAK.load(SeqCst); let retained = LIVE.load(SeqCst);
            drop(alpha);
            let after_drop = LIVE.load(SeqCst);
            TRACK.store(false, SeqCst);
            assert_eq!(retained, 1); assert_eq!(after_drop, 0);
            if range == 0 { baseline = Some((allocated, peak)); }
            else { let (base_allocated, base_peak) = baseline.unwrap(); assert_eq!(allocated, base_allocated + 1); assert_eq!(peak, base_peak); }
            println!("RANGE_MEMORY {{\"geometry\":{geometry},\"range\":{range},\"planeBytes\":{},\"allocations\":{allocated},\"peakPlanes\":{peak},\"retainedPlanes\":{retained},\"afterDropPlanes\":{after_drop}}}", w*h*4);
        }
    }
}
