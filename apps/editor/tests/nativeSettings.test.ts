import assert from 'node:assert/strict';
import test from 'node:test';
import cases from '../../../packages/lightcraft-bridge/tests/settings-cases.json' with { type: 'json' };
import { applyNativeColorRecipe, initialNativeSettings, nativeIdentityCurve, nativeSchema, nativeColorRecipe, neutralNativeSettings, parseNativeSettings, serializeNativeSettings, setNativeControl } from '../src/nativeSettings.ts';
import type { NativeSettings, NativeComposition, NativeMask } from '../src/nativeSettings.ts';

test('shared JSON corpus agrees with the Rust boundary; pixel limits belong to the source-aware boundary', () => {
  for (const text of [...cases.valid, ...cases.v3Valid, ...cases.v5Valid]) assert.equal(serializeNativeSettings(parseNativeSettings(text)), JSON.stringify(JSON.parse(text)));
  for (const text of [...cases.invalid, ...cases.v3Invalid]) assert.throws(() => parseNativeSettings(text), text);
  for (const text of [...cases.dynamicInvalid, ...cases.v3DynamicInvalid]) assert.doesNotThrow(() => parseNativeSettings(text));
});

test('native settings preserve engine defaults and do not mutate the previous edit', () => {
  const original = initialNativeSettings();
  const exposure = setNativeControl(original, 'light.exposure', 1.23);
  assert.deepEqual(original.controls, {});
  assert.equal(JSON.parse(serializeNativeSettings(exposure)).controls['light.exposure'], 1.23);
  assert.deepEqual(setNativeControl(exposure, 'light.exposure', 0), original);
  const wb = setNativeControl(original, 'wb.temp', 7000);
  assert.deepEqual(setNativeControl(wb, 'wb.temp', 6500), original);
});

test('all published controls accept their boundaries, reject outside values, and round-trip without unit conversion', () => {
  for (const spec of nativeSchema.controls) {
    for (const value of [spec.min, spec.max]) {
      const output = JSON.parse(serializeNativeSettings(setNativeControl(initialNativeSettings(), spec.id, value)));
      assert.equal(output.controls[spec.id] ?? spec.default, value);
    }
    for (const value of [spec.min - 1, spec.max + 1, NaN, Infinity, -Infinity]) {
      assert.throws(() => setNativeControl(initialNativeSettings(), spec.id, value));
    }
  }
  assert.throws(() => setNativeControl(initialNativeSettings(), 'light.fake', 0));
});

test('native contract rejects legacy recipes, future engines and unknown fields', () => {
  const valid = initialNativeSettings();
  const bad = [null, {}, { ...valid, format: 'photoframe-recipe' }, { ...valid, revision: 'other' },
    { ...valid, version: 7 }, { ...valid, process: 1 }, { ...valid, extra: 0 }, { ...valid, controls: null },
    { ...valid, controls: [] }, { ...valid, controls: { 'light.exposure': '1' } }];
  for (const input of bad) assert.throws(() => serializeNativeSettings(input as NativeSettings));
});

const composition = (): NativeComposition => ({ rotation: 90, flipX: true, flipY: false, crop: { x0: .125, y0: .25, x1: .875, y1: .875 } });
const mask = (id = 1): NativeMask => ({ id, enabled: true, invert: false,
  shape: { kind: 'radial', center: { x: .4, y: .6 }, rx: .2, ry: .1, angle: 25, feather: 40 },
  adjust: { exposure: 1, contrast: -20, saturation: 30, amount: 100 } });

test('v1 remains frozen; v2-only controls promote without migrating old settings', () => {
  assert.equal(nativeSchema.controls.filter(s => s.minVersion === 1).length, 47);
  assert.equal(nativeSchema.controls.filter(s => s.minVersion === 2).length, 30);
  for (const spec of nativeSchema.controls.filter(s => s.minVersion === 2)) {
    const old = initialNativeSettings();
    assert.throws(() => serializeNativeSettings({ ...old, controls: { [spec.id]: spec.default } }));
    const next = setNativeControl(old, spec.id, spec.default);
    assert.equal(next.version, 2); assert.equal(old.version, 1); assert.deepEqual(old.controls, {});
  }
  for (const patch of [{ composition: composition() }, { masks: [] }, { treatment: 'color' }, { grainSeed: 0 }])
    assert.throws(() => serializeNativeSettings({ ...initialNativeSettings(), ...patch } as NativeSettings));
});

test('v2 composition and masks roundtrip; before and recipe preserve their own scope', () => {
  const edit: NativeSettings = { ...setNativeControl(initialNativeSettings(), 'grain.amount', 40), composition: composition(),
    masks: [mask(), { ...mask(2), shape: { kind: 'linear', start: { x: .2, y: .3 }, end: { x: .8, y: .7 } } }],
    treatment: 'bw', grainSeed: 42, curves: { red: nativeIdentityCurve() } };
  const text = serializeNativeSettings(edit);
  assert.deepEqual(parseNativeSettings(text), edit);
  const before = neutralNativeSettings(edit);
  assert.equal(before.version, 2); assert.deepEqual(before.composition, edit.composition);
  assert.deepEqual(before.controls, {}); assert.equal(before.curves, undefined); assert.equal(before.masks, undefined);
  assert.equal(before.treatment, undefined); assert.equal(before.grainSeed, undefined);
  const recipe = nativeColorRecipe(edit);
  assert.equal(recipe.composition, undefined); assert.equal(recipe.masks, undefined);
  assert.deepEqual(recipe.controls, edit.controls); assert.equal(recipe.treatment, 'bw'); assert.equal(recipe.grainSeed, 42);
  before.composition!.crop.x0 = 0; assert.equal(edit.composition!.crop.x0, .125);
  assert.deepEqual(neutralNativeSettings(initialNativeSettings()), initialNativeSettings());
});

test('v2 strict nested objects reject null, missing, extra, invalid ranges and duplicate ids', () => {
  const valid: NativeSettings = { ...initialNativeSettings(), version: 2, composition: composition(), masks: [mask()] };
  const invalid: unknown[] = [
    { ...valid, composition: null }, { ...valid, masks: null }, { ...valid, treatment: null }, { ...valid, grainSeed: null },
    { ...valid, grainSeed: 1.1 }, { ...valid, grainSeed: -1 }, { ...valid, grainSeed: 2 ** 32 },
    { ...valid, composition: { ...composition(), rotation: 45 } },
    { ...valid, composition: { ...composition(), flipX: 1 } },
    { ...valid, composition: { ...composition(), path: '/photo' } },
    { ...valid, composition: { ...composition(), crop: { x0: 0, y0: 0, x1: 0, y1: 1 } } },
    { ...valid, masks: [mask(), mask()] }, { ...valid, masks: Array.from({ length: 9 }, (_, i) => mask(i)) },
  ];
  for (const key of ['rotation', 'flipX', 'flipY', 'crop']) {
    const c: Record<string, unknown> = { ...composition() }; delete c[key]; invalid.push({ ...valid, composition: c });
  }
  for (const patch of [{ rx: 0 }, { ry: -1 }, { rx: 2.01 }, { angle: -181 }, { feather: 101 }, { center: null }, { extra: 0 }])
    invalid.push({ ...valid, masks: [{ ...mask(), shape: { ...mask().shape, ...patch } }] });
  for (const patch of [{ exposure: 4.01 }, { contrast: -101 }, { saturation: Infinity }, { amount: 201 }])
    invalid.push({ ...valid, masks: [{ ...mask(), adjust: { ...mask().adjust, ...patch } }] });
  for (const key of ['id', 'enabled', 'invert', 'shape', 'adjust']) {
    const m: Record<string, unknown> = { ...mask() }; delete m[key]; invalid.push({ ...valid, masks: [m] });
  }
  for (const input of invalid) assert.throws(() => serializeNativeSettings(input as NativeSettings));
  const text = serializeNativeSettings(valid);
  assert.throws(() => parseNativeSettings(text.replace('"id":1', '"id":1,"id":2')), /중복/);
  assert.throws(() => parseNativeSettings(text.replace('"rx":0.2', '"rx":0.2,"rx":0.3')), /중복/);
  for (const [from, to] of [['"version":2', '"version":2.0'], ['"rotation":90', '"rotation":9e1'], ['"id":1', '"id":1.0']])
    assert.throws(() => parseNativeSettings(text.replace(from, to)));
});

test('curves require strictly increasing x but allow creative reversals in y', () => {
  const valid = initialNativeSettings();
  const curve = nativeIdentityCurve(); curve[1].y = .8; curve[2].y = .2;
  assert.equal(JSON.parse(serializeNativeSettings({ ...valid, curves: { red: curve } })).curves.red[2].y, .2);
  serializeNativeSettings({ ...valid, curves: { master: [] } });
  const bad = [[{ x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: 0, y: 1 }], [{ x: .1, y: 0 }, { x: 1, y: 1 }],
    [{ x: 0, y: -1 }, { x: 1, y: 1 }], [{ x: 0, y: 0 }, { x: 1, y: Infinity }],
    Array.from({ length: 65 }, (_, i) => ({ x: i / 64, y: i / 64 }))];
  for (const points of bad) assert.throws(() => serializeNativeSettings({ ...valid, curves: { red: points } }));
  const sparse = [{ x: 0, y: 0 }, , { x: 1, y: 1 }];
  assert.throws(() => serializeNativeSettings({ ...valid, curves: { red: sparse as { x: number; y: number }[] } }));
});

test('external native recipes reject duplicate and escaped duplicate keys before losing them', () => {
  const text = serializeNativeSettings(initialNativeSettings());
  assert.deepEqual(parseNativeSettings(text), initialNativeSettings());
  for (const controls of ['{"light.exposure":1,"light.exposure":2}', '{"light.exposure":1,"light.\\u0065xposure":2}'])
    assert.throws(() => parseNativeSettings(text.replace('"controls":{}', `"controls":${controls}`)), /중복/);
  assert.throws(() => parseNativeSettings(text.replace('"version":1', '"version":1,"version":1')), /중복/);
  assert.throws(() => parseNativeSettings(`${text.slice(0, -1)},"curves":{"red":[{"x":0,"y":0,"y":1},{"x":1,"y":1}]}}`), /중복/);
  assert.throws(() => parseNativeSettings(`${text} ${' '.repeat(100_001)}`), /너무/);
  assert.throws(() => parseNativeSettings('{"controls":"escaped \\\" : value"}'));
});

test('v3 survives all controls, Before, and either version of a color recipe without leaking geometry', () => {
  const original: NativeSettings = { ...initialNativeSettings(), version: 3,
    composition: { ...composition(), angle: -12.5 }, masks: [mask()] };
  for (const control of nativeSchema.controls) {
    const next = setNativeControl(original, control.id, control.min);
    assert.equal(next.version, 3); assert.equal(next.composition, original.composition);
  }
  const before = neutralNativeSettings(original), recipe = nativeColorRecipe(original);
  assert.equal(before.version, 3); assert.deepEqual(before.composition, original.composition);
  assert.equal(recipe.version, 3); assert.equal(recipe.composition, undefined); assert.equal(recipe.masks, undefined);
  for (const input of [recipe, initialNativeSettings(), setNativeControl(initialNativeSettings(), 'grain.amount', 30)]) {
    const next = applyNativeColorRecipe(original, input);
    assert.equal(next.version, 3); assert.equal(next.composition, original.composition); assert.equal(next.masks, original.masks);
  }
  const newPhoto = applyNativeColorRecipe(initialNativeSettings(), original);
  assert.equal(newPhoto.version, 3); assert.equal(newPhoto.composition, undefined); assert.equal(newPhoto.masks, undefined);
});

test('legacy color recipe serialization retains its version, fields, and key order', () => {
  for (const version of [1, 2, 3] as const) {
    const look = { ...initialNativeSettings(), version, controls: { 'light.exposure': .5 }, curves: { red: nativeIdentityCurve() } };
    const edit = version === 1 ? look : { ...look,
      composition: version === 3 ? { ...composition(), angle: -12.5 } : composition(), masks: [mask()] };
    assert.equal(serializeNativeSettings(nativeColorRecipe(edit)), serializeNativeSettings(look));
  }
});

test('v4 color recipes use the oldest compatible version and leave the target brush and composition intact', () => {
  const look: NativeSettings = { ...initialNativeSettings(), controls: { 'light.exposure': .5 }, curves: { red: nativeIdentityCurve() } };
  const brush: NativeMask = { ...mask(), shape: { kind: 'brush', strokes: [
    { points: [{ x: .4, y: .6 }], size: .06, feather: 40, flow: 100, density: 100, erase: false },
  ] } };
  const target: NativeSettings = { ...look, version: 4, composition: { ...composition(), angle: -12.5 }, masks: [brush] };
  const before = serializeNativeSettings(target);
  const v1 = nativeColorRecipe(target);
  assert.deepEqual(parseNativeSettings(serializeNativeSettings(v1)), look);
  assert.notEqual(v1.controls, target.controls);
  assert.notEqual(v1.curves!.red, target.curves!.red);

  const v2Fields: Partial<NativeSettings>[] = [
    { treatment: 'color' }, { treatment: 'bw' }, { grainSeed: 0 },
    ...nativeSchema.controls.filter(control => control.minVersion === 2)
      .map(control => ({ controls: { ...look.controls, [control.id]: control.default } })),
  ];
  const recipes = [v1, ...v2Fields.map(fields => {
    const recipe = nativeColorRecipe({ ...target, ...fields });
    assert.deepEqual(parseNativeSettings(serializeNativeSettings(recipe)), { ...look, version: 2, ...fields });
    return recipe;
  })];
  for (const recipe of recipes) {
    assert.deepEqual(applyNativeColorRecipe(initialNativeSettings(), recipe), recipe);
    const applied = applyNativeColorRecipe(target, recipe);
    assert.equal(applied.version, 4);
    assert.equal(applied.composition, target.composition);
    assert.equal(applied.masks, target.masks);
    assert.deepEqual(parseNativeSettings(serializeNativeSettings(applied)), { ...recipe, version: 4, composition: target.composition, masks: target.masks });
  }
  assert.equal(serializeNativeSettings(target), before);
});
