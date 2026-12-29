use photoframe_lut::{Layout, Lut3d};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
};

#[test]
fn typescript_product_goldens_match_every_channel() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../benchmarks/fixtures/generated");
    let manifest = fs::read_to_string(dir.join("golden-cases.tsv")).expect(
        "run node --experimental-strip-types benchmarks/fixtures/generate.mjs before testing",
    );
    let mut cases = HashSet::new();
    let mut look_ids = HashSet::new();
    let mut tables = HashMap::new();
    let mut compared = [0usize; 2];
    let mut maximum = [0; 2];
    let mut lines = manifest.lines();
    assert_eq!(
        lines.next(),
        Some("id\ttable\tinput\toutput\tformat\tstrength")
    );
    for line in lines {
        let fields: Vec<_> = line.split('\t').collect();
        let [id, table, input, output, format, strength]: [&str; 6] = fields.try_into().unwrap();
        assert!(
            cases.insert((id, input, format, strength)),
            "duplicate fixture {line}"
        );
        look_ids.insert(id);
        let lut = tables.entry(table).or_insert_with(|| {
            let bytes = fs::read(dir.join(table)).unwrap();
            assert_eq!(bytes.len(), 33_usize.pow(3) * 12);
            let rgb = bytes
                .chunks_exact(12)
                .map(|p| {
                    std::array::from_fn(|c| {
                        f32::from_le_bytes(p[c * 4..c * 4 + 4].try_into().unwrap())
                    })
                })
                .collect();
            Lut3d::from_table(33, rgb).unwrap()
        });
        let strength = strength.parse().unwrap();
        let input = fs::read(dir.join(input)).unwrap();
        let output = fs::read(dir.join(output)).unwrap();
        assert_eq!(input.len(), output.len(), "{line}");
        let layout = match format {
            "rgb8" | "rgb16" => Layout::Rgb,
            "rgba8" | "rgba16" => Layout::Rgba,
            other => panic!("unknown layout {other}"),
        };
        match format {
            "rgb8" | "rgba8" => {
                let mut pixels = input;
                lut.apply_u8(&mut pixels, layout, strength).unwrap();
                maximum[0] = maximum[0].max(exact(
                    pixels.into_iter().map(u16::from),
                    output.into_iter().map(u16::from),
                    &mut compared[0],
                    line,
                ));
            }
            _ => {
                let samples = |p: &[u8]| {
                    assert_eq!(p.len() % 2, 0);
                    p.chunks_exact(2)
                        .map(|v| u16::from_le_bytes([v[0], v[1]]))
                        .collect::<Vec<_>>()
                };
                let mut pixels = samples(&input);
                lut.apply_u16(&mut pixels, layout, strength).unwrap();
                maximum[1] = maximum[1].max(exact(
                    pixels.into_iter(),
                    samples(&output).into_iter(),
                    &mut compared[1],
                    line,
                ));
            }
        }
    }
    assert_eq!(look_ids.len(), 6);
    assert!(compared.iter().all(|count| *count > 0));
    println!(
        "PRODUCT_GOLDEN looks={} cases={} channels_u8={} channels_u16={} max_u8={} max_u16={}",
        look_ids.len(),
        cases.len(),
        compared[0],
        compared[1],
        maximum[0],
        maximum[1]
    );
}

fn exact(
    actual: impl Iterator<Item = u16>,
    expected: impl Iterator<Item = u16>,
    count: &mut usize,
    case: &str,
) -> u16 {
    let mut maximum = 0;
    for (index, (a, e)) in actual.zip(expected).enumerate() {
        let difference = a.abs_diff(e);
        assert_eq!(
            difference, 0,
            "TS golden {case} channel {index}: Rust {a}, TS {e}"
        );
        maximum = maximum.max(difference);
        *count += 1;
    }
    maximum
}
