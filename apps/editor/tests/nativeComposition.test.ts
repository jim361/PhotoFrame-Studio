import test from 'node:test';
import assert from 'node:assert/strict';
import { compositionOf, createNativeMask, cropToRatio, nativeToOutput, orientedSize, outputToNative, radialOutline, rotateNative, withAngle, withNativeCrop } from '../src/nativeComposition.ts';
import { initialNativeSettings, serializeNativeSettings } from '../src/nativeSettings.ts';
import type { NativeSettings } from '../src/nativeSettings.ts';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);
test('cropped/rotated/flipped native coordinates round-trip without frame coordinates', () => {
  for (const rotation of [0,90,180,270] as const) for (const flipX of [false,true]) for (const flipY of [false,true]) {
    const value: NativeSettings = { ...initialNativeSettings(), version: 2, composition: { rotation, flipX, flipY, crop: { x0: .125, y0: .25, x1: .875, y1: .875 } } };
    for (const point of [{x:0,y:0},{x:1,y:1},{x:.2,y:.8},{x:.5,y:.5}]) {
      const roundTrip = nativeToOutput(value, outputToNative(value, point, 96, 64), 96, 64); close(point.x, roundTrip.x); close(point.y, roundTrip.y);
    }
    assert.deepEqual(orientedSize(value,96,64), rotation % 180 ? {width:64,height:96} : {width:96,height:64});
  }
});
test('screen-clockwise rotation preserves subjects through every flip and crop, with radial and linear masks', () => {
  for (const flipX of [false,true]) for (const flipY of [false,true]) {
    const original: NativeSettings = { ...initialNativeSettings(), version: 2, composition: { rotation: 0, flipX, flipY, crop: { x0:.1,y0:.2,x1:.8,y1:.9 } } };
    const radial = createNativeMask(original,'radial',96,64), linear = { ...createNativeMask(original,'linear',96,64), id:2 };
    original.masks = [radial, linear]; const frozen = structuredClone(original);
    const turned = rotateNative(original);
    for (const p of [{x:.3,y:.4},{x:.1,y:.2},{x:.8,y:.9}]) {
      const before = nativeToOutput(original,p,96,64), after = nativeToOutput(turned,{x:1-p.y,y:p.x},96,64);
      close(after.x,1-before.y); close(after.y,before.x);
    }
    const outline = radialOutline(original,radial,96,64), turnedOutline = radialOutline(turned,turned.masks![0],96,64);
    outline.forEach((p,i)=> {close(turnedOutline[i].x,1-p.y);close(turnedOutline[i].y,p.x);});
    let repeated = original; for(let i=0;i<4;i++) repeated=rotateNative(repeated);
    const a=compositionOf(original),b=compositionOf(repeated); assert.equal(a.rotation,b.rotation);assert.equal(a.flipX,b.flipX);assert.equal(a.flipY,b.flipY);
    for(const key of ['x0','y0','x1','y1'] as const) close(a.crop[key],b.crop[key]);
    assert.deepEqual(original,frozen); serializeNativeSettings(turned); serializeNativeSettings(repeated);
  }
});
test('ratio crops use oriented dimensions and preserve native masks rather than transforming them twice', () => {
  const value = initialNativeSettings(); const mask = createNativeMask(value,'radial',2048,64);
  const square = cropToRatio({...value,version:2,masks:[mask]},2048,64,1), crop=compositionOf(square).crop;
  close((crop.x1-crop.x0)*2048,64); close((crop.y1-crop.y0)*64,64); assert.deepEqual(square.masks,[mask]);
  const turned=rotateNative(square);close((compositionOf(turned).crop.x1-compositionOf(turned).crop.x0)*64,64);
  const tiny=createNativeMask(initialNativeSettings(),'linear',1,1); assert.equal(tiny.shape.kind,'linear');
  if(tiny.shape.kind==='linear') close(Math.hypot(tiny.shape.start.x-tiny.shape.end.x,tiny.shape.start.y-tiny.shape.end.y),1);
});

test('a fixed 200×100 scene follows clockwise pixel rotation, including output flips and masks', () => {
  const value: NativeSettings = { ...initialNativeSettings(), version: 3,
    composition: { rotation: 0, flipX: true, flipY: false, angle: 30, crop: { x0: .25, y0: .25, x1: .75, y1: .75 } } };
  // (140, 50) rotates to (134.641016..., 70); flip X is applied after cropping.
  const subject = { x: .7, y: .5 }, expected = { x: .15358983848622454, y: .9 };
  const output = nativeToOutput(value, subject, 200, 100), source = outputToNative(value, expected, 200, 100);
  close(output.x, expected.x); close(output.y, expected.y);
  close(source.x, subject.x); close(source.y, subject.y);
  const mask = createNativeMask(value, 'radial', 200, 100);
  value.masks = [mask];
  const after = withAngle(value, 10, 200, 100);
  assert.equal(after.masks, value.masks);
  const turned = rotateNative(value), outline = radialOutline(value, mask, 200, 100);
  assert.equal(turned.version, 3); assert.equal(turned.composition!.angle, 30);
  radialOutline(turned, turned.masks![0], 200, 100).forEach((p, i) => {
    close(p.x, 1 - outline[i].y); close(p.y, outline[i].x);
  });
});

test('angle changes restore the largest crop, respect custom crops, and never reveal outside pixels', () => {
  const base = initialNativeSettings();
  const custom = withNativeCrop(base, { x0: .2, y0: .25, x1: .6, y1: .6 }, 96, 64);
  assert.deepEqual(withAngle(custom, 12.5, 96, 64).composition!.crop, custom.composition!.crop);
  for (const [width, height] of [[97, 65], [65, 97], [8192, 13], [2, 19], [19, 2], [2, 2]]) {
    for (const angle of [-45, -12.375, .25, 45]) {
      const straight = withAngle(base, angle, width, height);
      assert.equal(straight.composition?.angle, angle);
      const reset = withAngle(straight, 0, width, height);
      assert.deepEqual(reset.composition!.crop, compositionOf(base).crop);
      for (const value of [straight, cropToRatio(straight, width, height, 1), cropToRatio(straight, width, height, 16/9),
        withNativeCrop(straight, { x0: .05, y0: .05, x1: .95, y1: .95 }, width, height)]) {
        for (const flipX of [false, true]) for (const flipY of [false, true]) {
          const withFlip: NativeSettings = { ...value, composition: { ...compositionOf(value), flipX, flipY } };
          for (const v of [withFlip, rotateNative(withFlip)]) {
            const r = compositionOf(v).crop, size = orientedSize(v, width, height);
            assert.ok((r.x1 - r.x0) * size.width >= 1 - 1e-7);
            assert.ok((r.y1 - r.y0) * size.height >= 1 - 1e-7);
            for (const x of [0, .37, 1]) for (const y of [0, .63, 1]) {
              const p = outputToNative(v, { x, y }, width, height), out = nativeToOutput(v, p, width, height);
              assert.ok(p.x >= -1e-10 && p.y >= -1e-10 && p.x <= 1 + 1e-10 && p.y <= 1 + 1e-10);
              close(out.x, x); close(out.y, y);
            }
          }
        }
      }
    }
  }
  for (const [w,h] of [[1,1],[64,1],[1,64]]) assert.equal(withAngle(base,45,w,h),base);
});

test('an unsafe crop position edit stops at the rotated edge without moving the other axis', () => {
  const base = withNativeCrop(initialNativeSettings(), { x0: .35, x1: .65, y0: .25, y1: .6 }, 200, 100);
  const turned = withAngle(base, 30, 200, 100), crop = compositionOf(turned).crop;
  const moved = compositionOf(withNativeCrop(turned, { ...crop, x0: 0, x1: crop.x1 - crop.x0 }, 200, 100)).crop;
  assert.ok(moved.x0 > 0 && moved.x0 < crop.x0);
  close(moved.x1 - moved.x0, crop.x1 - crop.x0);
  assert.equal(moved.y0, crop.y0); assert.equal(moved.y1, crop.y1);
});
