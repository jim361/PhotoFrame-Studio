import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAdjustments } from '../../src/adjustments.ts';
import { emptyHistory, recordEdit, travelHistory } from '../../src/editHistory.ts';
import { frameSelectionPatch } from '../../src/frame-ui/captureValues.ts';
import { initialNativeSettings } from '../../src/nativeSettings.ts';
import { readWorkspaceFile, writeWorkspaceFile } from '../../src/workspaceDocument.ts';
import { activeFrameFooterHeight, designOptions, designedFrames, footerHeightPatch, isDecorationText, isSocialFrame, setFrameMoveGroup, validFooterLayout, validFrameDesign, withoutOverlayPositions } from '../../src/frame-ui/settings.ts';
import type { DesignFrameSettings, FooterLayout, FrameDesign, SlotStyle } from '../../src/frame-ui/settings';
import { createStyleLibrary, extractFrameStyle, extractRollStyle, frameStylePatch, STYLE_BYTE_LIMIT, STYLE_LIBRARY_KEY, STYLE_LIMIT,
  styleNameError, validFrameStyle } from '../../src/frame-ui/styleLibrary.ts';

const base: DesignFrameSettings = { frame: 'white', frameWidth: 6, caption: '' };
const style = extractFrameStyle(base);
const idAt = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

function sharedStorage(initial: string | null = null) {
  let raw = initial, sequence = 0, held = false, queue = Promise.resolve();
  let readDenied = false, quota = false, lockDenied = false, writes = 0;
  const storageEvents = new Map<symbol, () => void>();
  const operations: string[] = [];
  const locks = {
    request<T>(name: string, options: { mode: 'exclusive' }, task: () => T) {
      assert.equal(name, STYLE_LIBRARY_KEY);
      assert.equal(options.mode, 'exclusive');
      const done = queue.then(() => {
        if (lockDenied) throw new DOMException('lock denied', 'SecurityError');
        assert.equal(held, false);
        held = true;
        operations.push('lock');
        try { return task(); } finally { held = false; }
      });
      queue = done.then(() => {}, () => {});
      return done;
    },
  };
  function open(withLocks = true) {
    const tab = Symbol();
    return createStyleLibrary({
      storage() {
        if (readDenied) throw new DOMException('denied', 'SecurityError');
        return {
          getItem(key) {
            assert.equal(key, STYLE_LIBRARY_KEY);
            if (held) operations.push('read');
            return raw;
          },
          setItem(key, value) {
            assert.equal(key, STYLE_LIBRARY_KEY);
            assert.equal(held, true, 'every write must be inside the origin lock');
            if (quota) throw new DOMException('quota', 'QuotaExceededError');
            writes++;
            operations.push('write');
            raw = value;
            queueMicrotask(() => { for (const [sender, listener] of storageEvents) if (sender !== tab) listener(); });
          },
        };
      },
      locks: () => withLocks ? locks : undefined,
      id: () => idAt(++sequence),
      observe(listener) {
        storageEvents.set(tab, listener);
        return () => { storageEvents.delete(tab); };
      },
    });
  }
  return { open, operations, raw: () => raw, writes: () => writes, failQuota: () => { quota = true; },
    denyRead: () => { readDenied = true; }, denyLock: () => { lockDenied = true; }, inject(value: string) {
      raw = value;
      for (const listener of storageEvents.values()) listener();
    } };
}

test('only a requested nonempty place needs v30 and applying it does not bind the receiving caption', async () => {
  const sample = { ...base, caption: 'TOKYO', filmName: '250D' };
  for (const extract of [extractFrameStyle, extractRollStyle]) {
    const store = sharedStorage(), lib = store.open();
    const old = extract(sample), located = extract(sample, true);
    await lib.add('기존', old);
    const previous = store.raw();
    const id = await lib.add('도쿄', located);
    const data = JSON.parse(store.raw()!);
    assert.equal(data.version, 30);
    assert.equal(sharedStorage(JSON.stringify({ ...data, version: 29 })).open().getSnapshot().canWrite, false);
    const reopened = store.open().getSnapshot().entries;
    assert.deepEqual(reopened.map(e => e.style), [old, located]);
    const dest = { ...base, caption: '서울' };
    assert.ok(!Object.hasOwn(frameStylePatch(old, dest), 'caption'));
    const changed = { ...dest, ...frameStylePatch(reopened[1].style, dest) };
    assert.equal(changed.caption, 'TOKYO');
    changed.caption = '교토';
    assert.equal(frameStylePatch(located, changed).caption, 'TOKYO');
    assert.equal(dest.caption, '서울');
    await lib.remove(id);
    assert.equal(store.raw(), previous);
    await lib.restore();
    assert.equal(store.open().getSnapshot().entries[1].style.place, 'TOKYO');
  }
});

test('a blank place, a magazine title and a disabled frame never erase another caption', () => {
  for (const sample of [{ ...base, caption: '   ' }, { ...base, frame: 'magazine' as const, caption: '제목' },
    { ...base, frame: 'none' as const, caption: '이전' }]) {
    const value = extractRollStyle(sample, true);
    assert.ok(!Object.hasOwn(value, 'place'));
    assert.ok(!Object.hasOwn(frameStylePatch(value, base), 'caption'));
    if (sample.frame !== 'white') assert.equal(validFrameStyle({ ...value, place: '서울' }), false);
  }
  for (const place of [undefined, null, 1, '', '  ', 'a\nb', '가'.repeat(41)]) {
    assert.equal(validFrameStyle({ ...style, place }), false);
  }
  assert.equal(validFrameStyle({ ...style, place: '가'.repeat(40) }), true);
});

test('capture block presets use v22 and older presets restore standalone labels', async () => {
  for (const frame of ['white', 'instant', 'instax-mini', 'split-signature', 'magazine'] as const) {
    const old = { ...base, frame };
    const on = { ...old, frameDesign: { captureBlock: true as const, metadataOverrides: { lens: '대상 렌즈' } } };
    const preset = extractFrameStyle(on);
    assert.equal(preset.frameLayout?.captureBlock, true);
    const store = sharedStorage();
    await store.open().add('블록', preset);
    const data = JSON.parse(store.raw()!);
    assert.equal(data.version, 22);
    assert.deepEqual(store.open().getSnapshot().entries[0].style, preset);
    assert.equal(sharedStorage(JSON.stringify({ ...data, version: 21 })).open().getSnapshot().canWrite, false);
    assert.equal(frameStylePatch(preset, old).frameDesign?.captureBlock, true);
    const restored = frameStylePatch(extractFrameStyle(old), on);
    assert.equal(restored.frameDesign?.captureBlock, undefined);
    assert.deepEqual(restored.frameDesign?.metadataOverrides, on.frameDesign.metadataOverrides);
  }
  assert.equal(validFrameDesign({ captureBlock: false }), false);
});

test('v28 styles and rolls save only active Studio options, including explicit false and zero', async () => {
  const store = sharedStorage(), library = store.open();
  const source: DesignFrameSettings = { ...base, caption: '기준 지명', frameDesign: {
    basicBackground: 'black', textColor: '#112233', metadataOverrides: { iso: 800 },
    studio: { white: { paperColor: '#020304', shadow: false, borderWidth: 0 }, gallery: { paperColor: '#abcdef' } },
    frameMemory: { gallery: { design: { palette: 'chips' } } },
  } };
  const older = extractFrameStyle({ ...base, frameDesign: { studio: { instant: { shadow: false } } } });
  const id = await library.add('기존 스타일', older);
  const legacyRaw = store.raw()!;
  assert.equal(JSON.parse(legacyRaw).version, 1);
  const target: DesignFrameSettings = { ...base, caption: '대상 지명', frameDesign: {
    textColor: '#667788', metadataOverrides: { iso: 200, date: '2026-05-02' },
    studio: { white: { radius: 3 }, gallery: { paletteCount: 4 } },
    frameMemory: { gallery: { frameWidth: 9 } },
  } };

  for (const extract of [extractFrameStyle, extractRollStyle]) {
    const style = extract(source);
    await library.replace(id, style);
    const raw = store.raw()!;
    assert.equal(JSON.parse(raw).version, 28);
    assert.equal(raw.includes('#abcdef') || raw.includes('frameMemory') || raw.includes('기준 지명'), false);
    const saved = store.open().getSnapshot().entries[0].style;
    assert.deepEqual(saved.studio, source.frameDesign!.studio!.white);
    const applied = { ...target, ...frameStylePatch(saved, target) };
    assert.deepEqual(applied.frameDesign?.studio, { white: saved.studio, gallery: { paletteCount: 4 } });
    assert.notEqual(applied.frameDesign?.studio?.white, saved.studio);
    assert.deepEqual(applied.frameDesign?.frameMemory, target.frameDesign?.frameMemory);
    assert.equal(applied.frameDesign?.textColor, '#112233');
    assert.equal(applied.caption, target.caption);
    assert.deepEqual(applied.frameDesign?.metadataOverrides, target.frameDesign?.metadataOverrides);
    const cleared = { ...applied, ...frameStylePatch(older, applied) };
    assert.deepEqual(cleared.frameDesign?.studio, { gallery: { paletteCount: 4 } });
    assert.equal(cleared.frameDesign?.textColor, undefined);

    const downgraded = JSON.stringify({ ...JSON.parse(raw), version: 27 });
    store.inject(downgraded);
    assert.equal(library.getSnapshot().canWrite, false);
    await assert.rejects(library.replace(id, older), /데이터는 보존/);
    assert.equal(store.raw(), downgraded);
    store.inject(raw);
  }
  const accessor = Object.defineProperty({}, 'shadow', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const studio of [{}, undefined, { paletteCount: 8 }, { white: { shadow: true } }, { shadow: false, [Symbol()]: 1 }, accessor]) {
    const before = store.raw();
    await assert.rejects(library.replace(id, { ...older, studio } as FrameStyle), /사용할 수 없는 설정/);
    assert.equal(store.raw(), before);
  }
  assert.equal(validFrameStyle({ ...extractFrameStyle({ ...base, frame: 'none' }), studio: { shadow: false } }), false);
  await library.replace(id, older);
  assert.equal(store.raw(), legacyRaw);
});

test('v29 styles and rolls restore only active blur text sizes and preserve the v28 library', async () => {
  const store = sharedStorage(), library = store.open();
  const blurTextSizes = { camera: 10, lens: 110, film: 88, caption: 400 };
  const legacyEdit: DesignFrameSettings = { ...base, frame: 'blurred-print', frameDesign: {
    studio: { 'blurred-print': { blur: 0 }, white: { shadow: false } },
  } };
  const legacyStyle = extractFrameStyle(legacyEdit);
  const oldId = await library.add('기존 흐린 배경', legacyStyle);
  const legacyRaw = store.raw()!;
  assert.equal(JSON.parse(legacyRaw).version, 28);
  const source: DesignFrameSettings = { ...legacyEdit, filmName: '원필름', frameDesign: {
    metadataOverrides: { camera: '롤 카메라' },
    studio: { 'blurred-print': { blur: 0, blurTextSizes }, white: { shadow: false } },
  } };
  const target: DesignFrameSettings = { ...legacyEdit, filmName: '대상 필름', frameDesign: {
    slotStyles: { caption: { size: 75 } }, metadataOverrides: { camera: '대상 카메라' },
    studio: { white: { shadow: false }, 'blurred-print': { blurTextSizes: { author: 123 } } },
  } };
  const parkedSource = { ...source, ...frameSelectionPatch(source, 'white') };
  const parkedStyle = extractFrameStyle(parkedSource);
  assert.deepEqual(parkedStyle.studio, { shadow: false });
  const parkedId = await library.add('흰색 프레임', parkedStyle);
  assert.equal(JSON.parse(store.raw()!).version, 28);
  await library.remove(parkedId);
  assert.equal(store.raw(), legacyRaw);

  for (const extract of [extractFrameStyle, extractRollStyle]) {
    const preset = extract(source);
    assert.deepEqual(preset.studio, { blur: 0, blurTextSizes });
    assert.notEqual(preset.studio?.blurTextSizes, blurTextSizes);
    const id = await library.add('새 흐린 배경', preset);
    const raw = store.raw()!, data = JSON.parse(raw);
    assert.equal(data.version, 29);
    assert.deepEqual(data.styles[0], JSON.parse(legacyRaw).styles[0]);
    const saved = store.open().getSnapshot().entries[1].style;
    const applied = { ...target, ...frameStylePatch(saved, target) };
    assert.deepEqual(applied.frameDesign?.studio?.['blurred-print'], preset.studio);
    assert.notEqual(applied.frameDesign?.studio?.['blurred-print']?.blurTextSizes, saved.studio?.blurTextSizes);
    assert.deepEqual(applied.frameDesign?.slotStyles, target.frameDesign?.slotStyles);
    assert.equal(applied.filmName, extract === extractRollStyle ? source.filmName : target.filmName);
    const parked = { ...applied, ...frameStylePatch(parkedStyle, applied) };
    assert.deepEqual(parked.frameDesign?.studio?.['blurred-print'], preset.studio);
    const returned = { ...parked, ...frameSelectionPatch(parked, 'blurred-print') };
    assert.deepEqual(returned.frameDesign?.slotStyles, target.frameDesign?.slotStyles);
    const cleared = frameStylePatch(legacyStyle, returned).frameDesign;
    assert.deepEqual(cleared?.studio, { 'blurred-print': { blur: 0 }, white: { shadow: false } });

    const downgraded = JSON.stringify({ ...data, version: 28 });
    store.inject(downgraded);
    assert.equal(library.getSnapshot().canWrite, false);
    await assert.rejects(library.replace(oldId, legacyStyle), /데이터는 보존/);
    assert.equal(store.raw(), downgraded);
    store.inject(raw);
    await library.remove(id);
    assert.equal(store.raw(), legacyRaw);
  }
});

test('styles and rolls reject malformed blur text sizes and other frame types', async () => {
  const store = sharedStorage(), library = store.open();
  const id = await library.add('기존', style), legacy = store.raw();
  const blur = extractFrameStyle({ ...base, frame: 'blurred-print' });
  const accessor = Object.defineProperty({}, 'camera', { enumerable: true, get() { assert.fail('getter invoked'); } });
  const invalid = [
    { ...blur, studio: { blurTextSizes: {} } },
    { ...blur, studio: { blurTextSizes: { logo: 75 } } },
    { ...blur, studio: { blurTextSizes: { lens: 401 } } },
    { ...blur, studio: { blurTextSizes: accessor } },
    { ...style, studio: { blurTextSizes: { camera: 75 } } },
    { ...extractRollStyle({ ...base, frame: 'vertical-band' }), studio: { blurTextSizes: { camera: 75 } } },
  ];
  for (const preset of invalid) {
    assert.equal(validFrameStyle(preset), false);
    await assert.rejects(library.replace(id, preset as Parameters<typeof frameStylePatch>[0]), /사용할 수 없는 설정/);
    assert.equal(store.raw(), legacy);
  }
});

test('v23 stores the block position for the active frame independently of other frames', async () => {
  const point = { x: .1, y: .8 }, other = { x: .9, y: .2 };
  for (const frame of ['white', 'instax-mini', 'magazine'] as const) {
    const old = { ...base, frame };
    const on = { ...old, frameDesign: { captureBlock: true as const, captureBlockPositions: { [frame]: point, gallery: other } } };
    const preset = extractFrameStyle(on);
    assert.deepEqual(preset.frameLayout?.captureBlockPositions, { [frame]: point });
    const store = sharedStorage();
    await store.open().add('이동 위치', preset);
    const data = JSON.parse(store.raw()!);
    assert.equal(data.version, 23);
    assert.equal(sharedStorage(JSON.stringify({ ...data, version: 22 })).open().getSnapshot().canWrite, false);
    assert.deepEqual(frameStylePatch(store.open().getSnapshot().entries[0].style, old).frameDesign?.captureBlockPositions, { [frame]: point });
    assert.deepEqual(frameStylePatch(extractFrameStyle(old), on).frameDesign?.captureBlockPositions, { gallery: other });
  }
  assert.equal(validFrameDesign({ captureBlockPositions: { white: { x: -1, y: 0 } } }), false);
});

test('v24 saves the active divider height and independent grouped lens style', async () => {
  for (const frame of ['white', 'instax-mini', 'split-signature', 'magazine'] as const) {
    const original = { ...base, frame };
    const on = { ...original, frameDesign: { captureBlock: true as const, captureBlockHeights: { [frame]: 95, gallery: 64 } } };
    const preset = extractFrameStyle(on);
    assert.deepEqual(preset.frameLayout?.captureBlockHeights, { [frame]: 95 });
    const store = sharedStorage();
    await store.open().add('구분선 높이', preset);
    const data = JSON.parse(store.raw()!);
    assert.equal(data.version, 24);
    assert.equal(sharedStorage(JSON.stringify({ ...data, version: 23 })).open().getSnapshot().canWrite, false);
    assert.deepEqual(frameStylePatch(store.open().getSnapshot().entries[0].style, original).frameDesign?.captureBlockHeights, { [frame]: 95 });
    assert.deepEqual(frameStylePatch(extractFrameStyle(original), on).frameDesign?.captureBlockHeights, { gallery: 64 });
  }
  const store = sharedStorage();
  await store.open().add('렌즈', extractFrameStyle({ ...base, frame: 'white',
    frameDesign: { captureBlock: true, decorationStyles: { lens: { size: 175 } } } }));
  assert.equal(JSON.parse(store.raw()!).version, 24);
  assert.equal(store.open().getSnapshot().entries[0].style.frameLayout?.decorationStyles?.lens?.size, 175);
  for (const height of [0, 101, NaN]) assert.equal(validFrameDesign({ captureBlockHeights: { white: height } }), false);
});

test('v21 presets transfer the current logo size and role colors, and old presets clear them', async () => {
  const old = { ...base, frame: 'magazine' as const, frameDesign: { logoSizePercent: 185 } };
  const saved = { ...old, frameDesign: { ...old.frameDesign, explicitLogoSizePercent: { magazine: 185, white: 90 },
    slotStyles: { caption: { color: '#bb2244' } } } };
  const style = extractFrameStyle(saved);
  assert.deepEqual(style.frameLayout?.explicitLogoSizePercent, { magazine: 185 });
  const store = sharedStorage();
  await store.open().add('개별 설정', style);
  const data = JSON.parse(store.raw()!);
  assert.equal(data.version, 21);
  assert.deepEqual(store.open().getSnapshot().entries[0].style, style);
  assert.equal(sharedStorage(JSON.stringify({ ...data, version: 20 })).open().getSnapshot().canWrite, false);
  const restored = frameStylePatch(extractFrameStyle(old), saved).frameDesign!;
  assert.deepEqual(restored.explicitLogoSizePercent, { white: 90 });
  assert.equal(restored.slotStyles, undefined);
  assert.equal(restored.logoSizePercent, 185);
  for (const size of [9, 401, NaN]) assert.equal(validFrameDesign({ explicitLogoSizePercent: { magazine: size } }), false);
});

test('extended element sizes use v19 only outside legacy ranges across all stored style locations', async () => {
  for (const [frameDesign, previous] of [
    [{ logoSize: 150 }, 1], [{ logoSize: 151 }, 19], [{ logoSizePercent: 200 }, 19],
    [{ basicLogoSizePercent: 151 }, 19], [{ slotStyles: { caption: { size: 75 } } }, 15],
    [{ slotStyles: { filmCode: { size: 175 } } }, 15], [{ slotStyles: { lens: { size: 74.5 } } }, 19],
    [{ footerLayout: { styles: { author: { size: 200 } } } }, 19],
  ] as const) {
    const frame = 'basicLogoSizePercent' in frameDesign ? 'instant' : 'split-signature';
    const source = { ...base, frame, frameDesign } satisfies DesignFrameSettings;
    const style = extractFrameStyle(source);
    const store = sharedStorage();
    await store.open().add('크기', style);
    const raw = store.raw()!, data = JSON.parse(raw);
    assert.equal(data.version, previous);
    assert.deepEqual(store.open().getSnapshot().entries[0].style, style);
    assert.equal(store.raw(), raw);
    if (previous === 19) {
      const forged = sharedStorage(JSON.stringify({ ...data, version: 18 }));
      assert.equal(forged.open().getSnapshot().canWrite, false);
      assert.equal(forged.writes(), 0);
    }
  }
  for (const size of [9, 401, Infinity, NaN]) {
    assert.equal(validFrameDesign({ slotStyles: { caption: { size } } }), false);
    assert.equal(validFrameDesign({ footerLayout: { styles: { author: { size } } } }), false);
    assert.equal(validFrameDesign({ logoSizePercent: size }), false);
  }
  assert.equal(validFrameStyle({ ...style, captionSize: 401 }), false);
});

test('basic frame colors round-trip a v20 preset and apply independently of the output matte', async () => {
  for (const frame of ['white', 'instant'] as const) {
    const store = sharedStorage();
    const target = { ...base, frame, frameDesign: { background: 'white' as const }, frameOutput: { mode: 'ratio' as const, width: 4, height: 5, color: '#118855' } };
    const saved = extractFrameStyle({ ...base, frame, frameDesign: { basicBackground: 'black' } });
    await store.open().add('검은 프레임', saved);
    const data = JSON.parse(store.raw()!);
    assert.equal(data.version, 20);
    const restored = store.open().getSnapshot().entries[0].style;
    assert.equal(restored.frameLayout?.basicBackground, 'black');
    const updated = { ...target, ...frameStylePatch(restored, target) };
    assert.equal(designOptions(updated).background, 'black');
    assert.equal(updated.frameOutput, target.frameOutput);
    assert.equal(updated.frameDesign?.background, 'white');
    assert.equal(sharedStorage(JSON.stringify({ ...data, version: 19 })).open().getSnapshot().canWrite, false);
    assert.equal(extractFrameStyle(target).frameLayout?.basicBackground, undefined);
  }
});

test('새 프레임과 확장 필드만 스타일 v26을 요구하고 v25로 사칭할 수 없다', async () => {
  const cases: Partial<DesignFrameSettings>[] = [
    { frame: 'vertical-band' }, { frame: 'blurred-print' },
    { captionSize: 10 }, { captionSize: 400 },
    { frameDesign: { palette: 'chips' } },
    { frame: 'gallery', frameDesign: { logoSize: 49 } },
    { frame: 'gallery', frameDesign: { logoSizePercent: 201 } },
    { frameDesign: { basicLogoSizePercent: 201 } },
    { frame: 'magazine', frameDesign: { explicitLogoSizePercent: { magazine: 400 } } },
    { frame: 'magazine', frameDesign: { slotStyles: { caption: { size: 10 } } } },
    { frameDesign: { decorationStyles: { caption: { size: 400 } } } },
    { frame: 'split-signature', frameDesign: { footerLayout: { styles: { author: { size: 201 } } } } },
  ];
  const store = sharedStorage(), library = store.open();
  await library.add('기존', extractRollStyle({ ...base, captionSize: 175, frameDesign: { basicLogoSizePercent: 200 } }));
  const old = store.raw();
  assert.equal(JSON.parse(old!).version, 25);
  for (const edit of cases) {
    const preset = extractFrameStyle({ ...base, ...edit });
    const id = await library.add('새 스타일', preset);
    const saved = JSON.parse(store.raw()!);
    assert.equal(saved.version, 26);
    assert.deepEqual(store.open().getSnapshot().entries[1].style, preset);
    const forged = sharedStorage(JSON.stringify({ ...saved, version: 25 }));
    assert.equal(forged.open().getSnapshot().canWrite, false);
    assert.equal(forged.writes(), 0);
    await library.remove(id);
    assert.equal(store.raw(), old);
  }
});

test('수동 좌표만 스타일 v27을 요구하며 활성 프레임의 위치만 전달한다', async () => {
  const point = { x: 0, y: 1 }, parked = { x: .2, y: .8 };
  const legacy = extractFrameStyle({ ...base, frame: 'vertical-band' });
  const store = sharedStorage(), library = store.open();
  await library.add('기존 F', legacy);
  const original = store.raw();
  assert.equal(JSON.parse(original!).version, 26);
  const sources = [
    { ...base, frameDesign: { palette: 'chips', palettePositions: { white: point, gallery: parked },
      socialPositions: { 'vertical-band': { camera: parked } } } },
    { ...base, frame: 'vertical-band', frameDesign: { palettePositions: { 'vertical-band': point, gallery: parked },
      socialPositions: { 'vertical-band': { camera: point }, 'blurred-print': { logo: parked } } } },
    { ...base, frame: 'blurred-print', frameDesign: { socialPositions: { 'vertical-band': { camera: parked }, 'blurred-print': { logo: point } } } },
  ] satisfies DesignFrameSettings[];
  for (const source of sources) {
    const { frame } = source;
    const activePalette = frame === 'blurred-print' ? undefined : { [frame]: point };
    const activeSocial = frame === 'white' ? undefined : { [frame]: frame === 'vertical-band' ? { camera: point } : { logo: point } };
    const preset = extractRollStyle(source);
    assert.deepEqual(preset.frameLayout?.palettePositions, activePalette);
    assert.deepEqual(preset.frameLayout?.socialPositions, activeSocial);
    if (activePalette) assert.notEqual(preset.frameLayout?.palettePositions?.[frame], point);
    const id = await library.add('이동 위치', preset);
    const saved = JSON.parse(store.raw()!);
    assert.equal(saved.version, 27);
    const reopened = store.open().getSnapshot().entries[1].style;
    assert.deepEqual(reopened, preset);
    assert.equal(sharedStorage(JSON.stringify({ ...saved, version: 26 })).open().getSnapshot().canWrite, false);

    const target: DesignFrameSettings = { ...base, frame: 'gallery', frameDesign: {
      palettePositions: { [frame]: parked, gallery: parked },
      socialPositions: { 'vertical-band': { camera: parked }, 'blurred-print': { author: parked } },
    } };
    const before = structuredClone(target);
    const parkedDesign = withoutOverlayPositions(target.frameDesign!, frame);
    const applied = frameStylePatch(reopened, target).frameDesign;
    assert.deepEqual(applied?.palettePositions, { ...parkedDesign.palettePositions, ...activePalette });
    assert.deepEqual(applied?.socialPositions, { ...parkedDesign.socialPositions, ...activeSocial });
    const restored = frameStylePatch(extractFrameStyle({ ...base, frame }), target).frameDesign;
    assert.deepEqual(restored?.palettePositions, parkedDesign.palettePositions);
    assert.deepEqual(restored?.socialPositions, parkedDesign.socialPositions);
    assert.deepEqual(target, before);
    await library.remove(id);
    assert.equal(store.raw(), original);
  }
});

test('좌표 초기화는 현재 프레임의 키만 지우고 빈 위치 맵을 제거한다', () => {
  const point = { x: .2, y: .8 };
  const design: FrameDesign = { palette: 'strip', palettePositions: { 'vertical-band': point },
    socialPositions: { 'vertical-band': { caption: point } } };
  const original = structuredClone(design);
  assert.deepEqual(withoutOverlayPositions(design, 'none'), original);
  assert.deepEqual(withoutOverlayPositions(design, 'blurred-print'), original);
  assert.deepEqual(withoutOverlayPositions(design, 'vertical-band'), { palette: 'strip' });
  assert.deepEqual(design, original);
  const basic = { ...base, frameDesign: { palettePositions: { white: point } } };
  const reset = frameStylePatch(style, basic).frameDesign;
  assert.ok(reset && !Object.hasOwn(reset, 'palettePositions'));
  for (const frame of ['vertical-band', 'blurred-print'] as const) {
    const legacy = extractFrameStyle({ ...base, frame });
    const withParked = extractFrameStyle({ ...base, frame, frameDesign: { palettePositions: { white: point } } });
    assert.deepEqual(withParked, legacy);
    assert.deepEqual(frameStylePatch(style, { ...base, frame }).frameDesign, undefined);
  }
});

test('스타일의 좌표 맵은 자신의 프레임과 허용된 요소만 받는다', () => {
  const point = { x: 1, y: 0 };
  const preset = extractFrameStyle({ ...base, frame: 'vertical-band' });
  for (const frameLayout of [
    { palettePositions: { gallery: point } },
    { palettePositions: { 'vertical-band': point, gallery: point } },
    { socialPositions: { 'blurred-print': { logo: point } } },
    { socialPositions: { 'vertical-band': { filmCode: point } } },
    { socialPositions: { 'vertical-band': {} } },
    { moveGroups: { 'vertical-band': ['palette'] } },
  ]) assert.equal(validFrameStyle({ ...preset, frameLayout }), false);
  const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { assert.fail('좌표 접근자를 실행했다'); } });
  const malformed = { ...base, frameDesign: { palettePositions: { white: accessor as typeof point } } };
  assert.throws(() => extractFrameStyle(malformed), /팔레트 위치/);
});

test('팔레트 유형만 스타일과 롤 저장을 왕복하고 대상 사진의 문구와 개별 정보는 유지한다', async () => {
  const source: DesignFrameSettings = { ...base, frame: 'blurred-print', caption: '기준 지명', captionSize: 10,
    frameDesign: { palette: 'strip', metadataOverrides: { camera: 'Nikon F5', iso: 500 } },
    frameOutput: { mode: 'ratio', width: 4, height: 5 } };
  const target: DesignFrameSettings = { ...base, caption: '대상 지명', filmName: 'Gold',
    frameDesign: { palette: 'chips', metadataOverrides: { camera: 'M6', iso: 100 }, author: '작가' } };
  for (const capture of [extractFrameStyle, extractRollStyle]) {
    const store = sharedStorage();
    const preset = capture(source);
    await store.open().add('팔레트', preset);
    const saved = store.open().getSnapshot().entries[0].style;
    assert.deepEqual(saved, preset);
    assert.equal(JSON.parse(store.raw()!).version, 26);
    assert.deepEqual(saved.frameLayout, { palette: 'strip' });
    assert.equal(store.raw()!.includes(source.caption), false);
    const applied = { ...target, ...frameStylePatch(saved, target) };
    assert.equal(applied.frame, 'blurred-print');
    assert.equal(applied.frameDesign?.palette, 'strip');
    assert.equal(applied.caption, target.caption);
    assert.equal(applied.filmName, target.filmName);
    assert.equal(applied.frameDesign?.author, target.frameDesign?.author);
    assert.equal(applied.frameDesign?.metadataOverrides?.iso, 100);
    assert.equal(applied.frameDesign?.metadataOverrides?.camera, saved.roll ? 'Nikon F5' : 'M6');
    assert.deepEqual(applied.frameOutput, saved.roll ? source.frameOutput : undefined);
    const cleared = { ...applied, ...frameStylePatch(capture({ ...source, frameDesign: {} }), applied) };
    assert.equal(Object.hasOwn(cleared.frameDesign!, 'palette'), false);
  }

  for (const frame of ['white', 'none'] as const) {
    const preset = extractFrameStyle({ ...target, frame, frameDesign: {} });
    const applied = { ...target, ...frameStylePatch(preset, target) };
    assert.equal(Object.hasOwn(applied.frameDesign!, 'palette'), false);
    assert.equal(applied.frameDesign?.author, target.frameDesign?.author);
  }
  const none = extractFrameStyle({ ...target, frame: 'none' });
  assert.equal(none.frameLayout, undefined);
  assert.equal(validFrameStyle({ ...none, frameLayout: { palette: 'strip' } }), false);
});

test('스타일은 유효한 공통 크기와 자체 팔레트 유형만 허용한다', () => {
  for (const captionSize of [9, 401, Infinity, NaN, '100', null])
    assert.equal(validFrameStyle({ ...style, captionSize }), false);
  for (const frameLayout of [
    { palette: undefined }, { palette: 'off' }, { palette: ['#aabbcc'] },
    { palette: 'chips', colors: ['#aabbcc'] },
    Object.defineProperty({}, 'palette', { enumerable: true, get() { assert.fail('getter invoked'); } }),
  ]) assert.equal(validFrameStyle({ ...style, frameLayout }), false);
  const fixed = extractFrameStyle({ ...base, frame: 'vertical-band' });
  assert.equal(validFrameStyle({ ...fixed, frameLayout: { explicitLogoSizePercent: { white: 100 } } }), false);
});

test('explicit output colors use style v19 and preserve each receiving output size', async () => {
  const print = { mode: 'print', widthMm: 100, heightMm: 150, dpi: 300 } as const;
  const target = { ...base, frameOutput: { ...print, color: '#ffffff', borderColor: '#123456' } };
  const store = sharedStorage(), library = store.open();
  const id = await library.add('여백', style);
  const baseline = store.raw();
  for (const colors of [{ color: '#000000' }, { borderColor: '#abCD12' }, { color: '#123456', borderColor: '#000000' }]) {
    const copy = extractFrameStyle({ ...base, frame: 'magazine', frameOutput: { mode: 'ratio', width: 4, height: 5, ...colors, coverAnchor: 'photo' } });
    await library.replace(id, copy);
    const raw = store.raw()!, data = JSON.parse(raw);
    assert.equal(data.version, 19);
    const stored = store.open().getSnapshot().entries[0].style;
    assert.deepEqual(stored.frameOutputColors, colors);
    assert.doesNotMatch(raw, /"mode"|"width"|"height"|"dpi"|"coverAnchor"/);
    assert.deepEqual(frameStylePatch(stored, target).frameOutput, { ...print, ...colors });
    const anchored = { ...target, frameOutput: { ...target.frameOutput, coverAnchor: 'photo' as const } };
    assert.deepEqual(frameStylePatch(stored, anchored).frameOutput, { ...print, ...colors, coverAnchor: 'photo' });
    assert.equal(Object.hasOwn(frameStylePatch(stored, base), 'frameOutput'), false);
    assert.equal(sharedStorage(JSON.stringify({ ...data, version: 18 })).open().getSnapshot().canWrite, false);
    assert.equal(store.raw(), raw);
  }
  assert.equal(Object.hasOwn(frameStylePatch(style, target), 'frameOutput'), false);
  await library.replace(id, style);
  assert.equal(store.raw(), baseline);
  for (const colors of [{}, null, { color: '#fff' }, { alpha: 1 }, { color: undefined }, { color: '#aabbcc', coverAnchor: 'photo' },
    Object.defineProperty({}, 'color', { enumerable: true, get() { assert.fail('read accessor'); } })]) {
    assert.equal(validFrameStyle({ ...style, frameOutputColors: colors }), false);
  }
});

test('v19 decoration styles copy and clear only on an active legacy layout', async () => {
  for (const role of ['caption', 'camera', 'film', 'author']) assert.equal(isDecorationText(role), true);
  for (const role of [undefined, 'logo', 'filmName', 'lens', 'dateTime']) assert.equal(isDecorationText(role), false);
  const decorationStyles = { caption: { font: 'sans', size: 50 }, author: { size: 200 },
    camera: { weight: 400 }, film: { weight: 700 } } as const;
  const parked = { lens: { size: 100 } }, saved = { caption: { size: 90 } };
  for (const frame of ['white', 'instant', 'exif-bar', 'gallery', 'instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const) {
    const source = { ...base, frame, frameDesign: { decorationStyles, slotStyles: parked } };
    const target = { ...base, frame, frameDesign: { slotStyles: parked, decorationStyles: saved } };
    const preset = extractFrameStyle(source);
    const store = sharedStorage();
    await store.open().add('개별 서식', preset);
    const disk = JSON.parse(store.raw()!);
    assert.equal(disk.version, 19);
    assert.equal(sharedStorage(JSON.stringify({ ...disk, version: 18 })).open().getSnapshot().canWrite, false);
    const stored = store.open().getSnapshot().entries[0].style;
    const applied = { ...target, ...frameStylePatch(stored, target) };
    assert.deepEqual(applied.frameDesign?.decorationStyles, decorationStyles);
    assert.notEqual(applied.frameDesign?.decorationStyles?.caption, stored.frameLayout?.decorationStyles?.caption);
    assert.equal(applied.frameDesign?.slotStyles, parked);
    const reset = extractFrameStyle({ ...base, frame });
    assert.equal(frameStylePatch(reset, applied).frameDesign?.decorationStyles, undefined);
  }
  for (const frame of ['none', 'white', 'gallery', 'split-signature', 'magazine'] as const) {
    const target = { ...base, frame, frameDesign: { decorationStyles: saved } };
    const preset = extractFrameStyle({ ...base, frame, frameDesign: { decorationStyles, layoutRevision: 1 } });
    assert.equal(preset.frameLayout?.decorationStyles, undefined);
    assert.equal(({ ...target, ...frameStylePatch(preset, target) }).frameDesign?.decorationStyles, saved);
    assert.equal(validFrameStyle({ ...preset, frameLayout: { ...preset.frameLayout, decorationStyles } }), false);
  }
  const signature = extractFrameStyle({ ...base, frame: 'split-signature', frameDesign: { decorationStyles } });
  assert.equal(signature.frameLayout?.decorationStyles, undefined);
  for (const styles of [{}, { caption: {} }, { logo: { size: 100 } }, { dateTime: { weight: 400 } }, { camera: { weight: 500 } },
    { author: { size: 401 } }, { caption: { font: 'fantasy' } }, Object.defineProperty({}, 'film', {
      enumerable: true, get() { assert.fail('read accessor'); } })]) {
    assert.equal(validFrameDesign({ decorationStyles: styles }), false);
  }
});

test('v15 styles carry only layout and each application keeps the receiving photo’s film code', async () => {
  for (const frame of ['white', 'instant', 'exif-bar', 'split-signature', 'gallery'] as const) {
    const source: FrameDesign = { layoutRevision: 1,
      filmCode: { stock_code: 'source stock', frame_number: '007', user_override_visible: true },
      slotPositions: { filmCode: { x: 1, y: 0 }, logo: { x: 0, y: 1 } },
      slotStyles: { lens: { font: 'windows:맑은 고딕', size: 125 }, filmName: { size: 90 } } };
    const target = { ...base, filmName: 'Gold 200', frame, frameDesign: { layoutRevision: 1 as const,
      filmCode: { stock_code: 'target stock', frame_number: '000', user_override_visible: false },
      author: '작가', metadataOverrides: { camera: '대상 카메라' } } };
    const style = extractFrameStyle({ ...base, frame, frameDesign: source });
    const store = sharedStorage(), library = store.open();
    await library.add('프레임', style);
    const raw = store.raw()!, disk = JSON.parse(raw);
    assert.equal(disk.version, 15);
    assert.doesNotMatch(raw, /stock_code|frame_number|user_override_visible|source stock|007/);
    const stored = store.open().getSnapshot().entries[0].style;
    const applied = { ...target, ...frameStylePatch(stored, target) };
    assert.equal(applied.frameDesign?.layoutRevision, 1);
    assert.deepEqual(applied.frameDesign?.slotPositions, source.slotPositions);
    assert.deepEqual(applied.frameDesign?.slotStyles, source.slotStyles);
    assert.notEqual(style.frameLayout?.slotPositions?.filmCode, source.slotPositions?.filmCode);
    assert.notEqual(applied.frameDesign?.slotStyles?.lens, stored.frameLayout?.slotStyles?.lens);
    const legacy = extractFrameStyle({ ...base, frame });
    const reverted = { ...applied, ...frameStylePatch(legacy, applied) };
    for (const key of ['layoutRevision', 'slotPositions']) assert.equal(Object.hasOwn(reverted.frameDesign!, key), false);
    assert.deepEqual(reverted.frameDesign?.slotStyles, source.slotStyles);
    for (const result of [applied, reverted]) {
      assert.deepEqual(result.frameDesign?.filmCode, target.frameDesign.filmCode);
      assert.equal(result.frameDesign?.author, '작가');
      assert.deepEqual(result.frameDesign?.metadataOverrides, target.frameDesign.metadataOverrides);
      assert.equal(result.filmName, 'Gold 200');
    }
    store.inject(JSON.stringify({ ...disk, version: 14 }));
    const before = store.raw();
    await assert.rejects(library.add('추가', legacy));
    assert.equal(store.raw(), before);
    assert.equal(validFrameStyle({ ...stored, frameLayout: { ...stored.frameLayout, filmCode: source.filmCode } }), false);
  }
});

test('v17 preserves explicit weights in either stored map, including parked maps, and keeps the legacy minimum without weights', async () => {
  for (const [solver, active] of [[true, true], [true, false], [false, true], [false, false]]) {
    const caption: SlotStyle = { size: 110 };
    const frameDesign: FrameDesign = solver ? { slotStyles: { caption } } : { footerLayout: { styles: { caption } } };
    if (solver === active) frameDesign.layoutRevision = 1;
    const source = { ...base, frame: 'split-signature' as const, frameDesign };
    const baseline = extractFrameStyle(source);
    const store = sharedStorage(), library = store.open();
    const id = await library.add('기존 스타일', baseline);
    const legacy = store.raw()!;
    assert.equal(JSON.parse(legacy).version, frameDesign.layoutRevision || solver ? 15 : 7);

    caption.weight = solver ? 400 : 700;
    const weighted = extractFrameStyle(source);
    await library.replace(id, weighted);
    const raw = store.raw()!, payload = JSON.parse(raw);
    assert.equal(payload.version, 17);
    assert.deepEqual(store.open().getSnapshot().entries[0].style, weighted);
    const downgraded = JSON.stringify({ ...payload, version: 16 });
    store.inject(downgraded);
    await assert.rejects(library.remove(id), /데이터는 보존/);
    assert.equal(store.raw(), downgraded);
    store.inject(raw);
    await library.replace(id, baseline);
    assert.equal(store.raw(), legacy);
  }
});

test('presets replace and detach only the active text map and preserve the receiving photo’s parked layout', () => {
  const source: DesignFrameSettings = { ...base, frame: 'split-signature', caption: '기준 문구', filmName: '기준 필름',
    captureFields: ['settings'], frameDesign: { layoutRevision: 1, slotStyles: { caption: { weight: 700 } },
      footerLayout: { styles: { author: { weight: 400 } } }, fields: ['camera'],
      filmCode: { stock_code: 'source', frame_number: '009', user_override_visible: true } } };
  const target: DesignFrameSettings = { ...base, frame: 'split-signature', caption: '사진 문구', filmName: '사진 필름',
    captureFields: ['lens'], frameDesign: { slotStyles: { lens: { size: 120 } },
      footerLayout: { base: 'template', styles: { caption: { weight: 700 } } }, author: '작가',
      filmCode: { stock_code: 'target', frame_number: '000', user_override_visible: false },
      metadataOverrides: { lens: '50mm' }, fields: ['lens'] } };
  const solver = extractFrameStyle(source);
  const applied = { ...target, ...frameStylePatch(solver, target) };
  assert.deepEqual(applied.frameDesign?.slotStyles, { caption: { weight: 700 } });
  assert.notEqual(applied.frameDesign?.slotStyles?.caption, solver.frameLayout?.slotStyles?.caption);
  assert.equal(applied.frameDesign?.footerLayout, target.frameDesign?.footerLayout);

  const legacyDesign: FrameDesign = { ...source.frameDesign, slotStyles: { author: { weight: 400 } } };
  delete legacyDesign.layoutRevision;
  const legacy = extractFrameStyle({ ...source, frameDesign: legacyDesign });
  const reverted = { ...applied, ...frameStylePatch(legacy, applied) };
  assert.deepEqual(reverted.frameDesign?.footerLayout, legacy.footerLayout);
  assert.notEqual(reverted.frameDesign?.footerLayout?.styles?.author, legacy.footerLayout?.styles?.author);
  assert.equal(reverted.frameDesign?.slotStyles, applied.frameDesign?.slotStyles);

  for (const edit of [applied, reverted]) {
    assert.equal(edit.caption, target.caption);
    assert.equal(edit.filmName, target.filmName);
    assert.equal(edit.frameDesign?.author, target.frameDesign?.author);
    assert.deepEqual(edit.frameDesign?.filmCode, target.frameDesign?.filmCode);
    assert.deepEqual(edit.frameDesign?.metadataOverrides, target.frameDesign?.metadataOverrides);
    assert.deepEqual(edit.captureFields, source.captureFields);
    assert.deepEqual(edit.frameDesign?.fields, source.frameDesign?.fields);
  }
  const empty = extractFrameStyle({ ...source, frameDesign: { layoutRevision: 1, slotStyles: {} } });
  const emptyApplied = { ...target, ...frameStylePatch(empty, target) };
  assert.deepEqual(emptyApplied.frameDesign?.slotStyles, {});
  assert.equal(emptyApplied.frameDesign?.footerLayout, target.frameDesign?.footerLayout);
  const withoutSlots = extractFrameStyle({ ...source, frameDesign: { layoutRevision: 1 } });
  assert.equal(Object.hasOwn(frameStylePatch(withoutSlots, applied).frameDesign!, 'slotStyles'), false);
  const withoutFooter = extractFrameStyle({ ...source, frameDesign: {} });
  assert.equal(Object.hasOwn(frameStylePatch(withoutFooter, reverted).frameDesign!, 'footerLayout'), false);
  const basic = extractFrameStyle({ ...base, frameDesign: { slotStyles: { author: { weight: 400 } } } });
  const basicApplied = { ...target, ...frameStylePatch(basic, target) };
  assert.equal(basicApplied.frameDesign?.slotStyles, target.frameDesign?.slotStyles);
  assert.equal(basicApplied.frameDesign?.footerLayout, target.frameDesign?.footerLayout);
});

test('style extraction and paste reject unsafe weight fields and logo roles without reading accessors', () => {
  const signature = { ...base, frame: 'split-signature' as const };
  const preset = extractFrameStyle(signature);
  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const map of [accessor('caption'), { logo: { weight: 700 } },
    ...[{ weight: 401 }, { weight: '700' }, { weight: NaN }, { weight: undefined }, accessor('weight'),
      Object.create({ weight: 700 }), Object.defineProperty({}, 'weight', { value: 400 })].map(caption => ({ caption }))]) {
    const slot = { frameLayout: { layoutRevision: 1, slotStyles: map } };
    const footer = { footerLayout: { styles: map } };
    for (const fields of [slot, footer]) {
      const malformed = { ...preset, ...fields } as typeof preset;
      assert.equal(validFrameStyle(malformed), false);
      assert.throws(() => frameStylePatch(malformed, signature), /사용할 수 없는 설정/);
      assert.throws(() => extractFrameStyle({ ...signature, frameDesign: 'frameLayout' in fields ? slot.frameLayout : footer } as DesignFrameSettings),
        /올바르지 않습니다|사용할 수 없는 설정/);
    }
  }
  for (const [fields, design] of [
    [{ frameLayout: accessor('slotStyles') }, accessor('slotStyles')],
    [{ footerLayout: accessor('styles') }, { footerLayout: accessor('styles') }],
  ]) {
    assert.equal(validFrameStyle({ ...preset, ...fields }), false);
    assert.throws(() => extractFrameStyle({ ...signature, frameDesign: design }), /올바르지 않습니다|사용할 수 없는 설정/);
  }
});

test('setFrameMoveGroup detaches the selection, preserves parked groups and distinguishes clearing from explicit ungrouping', () => {
  const original: FrameDesign = { author: '작가', footerLayout: { cameraFilmLinked: true } };
  const members: ('author' | 'logo')[] = ['logo', 'author'];
  const instant = setFrameMoveGroup(original, 'instant', members);
  members.pop();
  assert.deepEqual(instant.moveGroups, { instant: ['logo', 'author'] });
  assert.equal(original.moveGroups, undefined);
  const white = setFrameMoveGroup(instant, 'white', []);
  assert.deepEqual(white.moveGroups, { instant: ['logo', 'author'], white: [] });
  assert.equal(setFrameMoveGroup(white, 'none', ['film']), white);
  assert.equal(setFrameMoveGroup(white, 'gallery', undefined), white);
  const single = setFrameMoveGroup(white, 'instant', ['camera']);
  assert.deepEqual(single.moveGroups, { instant: ['camera'], white: [] });
  const cleared = setFrameMoveGroup(single, 'white', undefined);
  assert.deepEqual(cleared.moveGroups, { instant: ['camera'] });
  assert.deepEqual(setFrameMoveGroup(cleared, 'instant', undefined), original);
  assert.deepEqual(white.moveGroups, { instant: ['logo', 'author'], white: [] });
});

test('v16 saves only the style frame group, including empty and singleton groups, and restores exact v15 storage', async () => {
  const store = sharedStorage(), library = store.open();
  const v15Style = extractFrameStyle({ ...base, frameDesign: { slotPositions: { logo: { x: 1, y: 0 } } } });
  await library.add('기존', v15Style);
  const before = store.raw()!;
  assert.equal(JSON.parse(before).version, 15);
  for (const frame of ['white', 'instant', ...designedFrames.filter(frame => frame !== 'magazine' && !isSocialFrame(frame))] as const) {
    const other = frame === 'instant' ? 'gallery' : 'instant';
    for (const members of [[], ['author'], ['film', 'camera', 'logo']] as const) {
      const legacyLink: FrameDesign = frame === 'split-signature' ? { footerLayout: { cameraFilmLinked: true } } : {};
      const source = setFrameMoveGroup(setFrameMoveGroup(legacyLink, other, ['filmCode']), frame, members);
      const saved = extractFrameStyle({ ...base, frame, frameDesign: source });
      assert.deepEqual(saved.frameLayout?.moveGroups, { [frame]: members });
      assert.notEqual(saved.frameLayout?.moveGroups?.[frame], source.moveGroups?.[frame]);
      const id = await library.add('새 그룹', saved);
      const disk = JSON.parse(store.raw()!);
      assert.equal(disk.version, 16);
      const stored = store.open().getSnapshot().entries[1].style;
      assert.deepEqual(stored, saved);
      const target = { ...base, frameDesign: setFrameMoveGroup({}, other, ['caption']) };
      const applied = { ...target, ...frameStylePatch(stored, target) };
      assert.deepEqual(applied.frameDesign?.moveGroups, { [other]: ['caption'], [frame]: members });
      assert.notEqual(applied.frameDesign?.moveGroups?.[frame], stored.frameLayout?.moveGroups?.[frame]);
      assert.deepEqual(applied.frameDesign?.footerLayout, legacyLink.footerLayout);
      const oldStyle = extractFrameStyle({ ...base, frame, frameDesign: { footerLayout: { cameraFilmLinked: true } } });
      const reset = frameStylePatch(oldStyle, applied);
      assert.deepEqual(reset.frameDesign?.moveGroups, { [other]: ['caption'] });
      if (frame === 'split-signature') assert.deepEqual(reset.frameDesign?.footerLayout, { cameraFilmLinked: true });
      const downgrade = JSON.stringify({ ...disk, version: 15 });
      store.inject(downgrade);
      await assert.rejects(library.remove(id), /데이터는 보존/);
      assert.equal(store.raw(), downgrade);
      store.inject(JSON.stringify(disk));
      await library.remove(id);
      assert.equal(store.raw(), before);
    }
  }
  assert.deepEqual(extractFrameStyle({ ...base, frameDesign: { moveGroups: { instant: [] } } }), style);
  const none = extractFrameStyle({ ...base, frame: 'none', frameDesign: { moveGroups: { white: ['logo'] } } });
  assert.equal(none.frameLayout, undefined);
  assert.equal(validFrameStyle({ ...none, frameLayout: { moveGroups: { white: [] } } }), false);
});

test('new text positions and keepRowSize each select v16 and legacy styles reset the new coordinates', async () => {
  const point = { x: 1, y: 0 };
  for (const frame of ['instant', 'white'] as const) {
    const old = extractFrameStyle({ ...base, frame, frameDesign: {
      decorationPositions: { caption: point, logo: point }, slotPositions: { caption: point },
    } });
    for (const added of [{ decorationPositions: { author: point } }, { decorationPositions: { camera: point } },
      { decorationPositions: { film: point } }, { slotPositions: { filmName: { ...point, keepRowSize: true }, caption: point } }] satisfies FrameDesign[]) {
      const source = { ...base, frame, frameDesign: added };
      const store = sharedStorage(), library = store.open();
      const id = await library.add('위치', extractFrameStyle(source));
      const raw = JSON.parse(store.raw()!);
      assert.equal(raw.version, 16);
      const saved = store.open().getSnapshot().entries[0].style;
      assert.deepEqual(saved.frameLayout, added);
      const applied = { ...base, ...frameStylePatch(saved, base) };
      assert.deepEqual(applied.frameDesign, added);
      assert.deepEqual(frameStylePatch(old, applied).frameDesign, old.frameLayout);
      const downgraded = JSON.stringify({ ...raw, version: 15 });
      store.inject(downgraded);
      await assert.rejects(library.remove(id), /데이터는 보존/);
      assert.equal(store.raw(), downgraded);
    }
  }
});

test('the logo reserve marker alone selects v16 and detaches on style copy, save and paste', async () => {
  const point = { x: 0, y: 1 };
  const legacy = extractFrameStyle({ ...base, frameDesign: { decorationPositions: { logo: point } } });
  const store = sharedStorage(), library = store.open();
  await library.add('기존 로고', legacy);
  const oldRaw = store.raw()!;
  assert.equal(JSON.parse(oldRaw).version, 12);
  const marked = { ...point, keepReserve: true as const };
  const copied = extractFrameStyle({ ...base, frameDesign: { decorationPositions: { logo: marked } } });
  assert.notEqual(copied.frameLayout?.decorationPositions?.logo, marked);
  const id = await library.add('로고 여백 유지', copied);
  const raw = store.raw()!;
  assert.equal(JSON.parse(raw).version, 16);
  const [old, saved] = store.open().getSnapshot().entries.map(entry => entry.style);
  assert.deepEqual(old, legacy);
  const pasted = { ...base, ...frameStylePatch(saved, base) };
  assert.deepEqual(pasted.frameDesign?.decorationPositions?.logo, marked);
  pasted.frameDesign!.decorationPositions!.logo!.x = .5;
  assert.deepEqual(saved.frameLayout?.decorationPositions?.logo, marked);
  assert.deepEqual(frameStylePatch(old, pasted).frameDesign?.decorationPositions?.logo, point);
  const downgrade = JSON.stringify({ ...JSON.parse(raw), version: 15 });
  store.inject(downgrade);
  await assert.rejects(library.remove(id), /데이터는 보존/);
  assert.equal(store.raw(), downgrade);
  store.inject(raw);
  await library.remove(id);
  assert.equal(store.raw(), oldRaw);
});

test('only decorationPositions.logo accepts the enumerable true keepReserve marker and exact coordinates', () => {
  const marked = { x: 0, y: 1, keepReserve: true };
  const accessor = Object.defineProperty({ x: 0, y: 1 }, 'keepReserve', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const design of [
    ...[false, null, undefined, 1, 'true'].map(keepReserve => ({ decorationPositions: { logo: { ...marked, keepReserve } } })),
    ...['caption', 'author', 'camera', 'film', 'unknown'].map(role => ({ decorationPositions: { [role]: marked } })),
    ...[accessor, { ...marked, extra: true }, { ...marked, x: -1 }, { ...marked, y: Infinity }, { x: 0, keepReserve: true },
      Object.defineProperty({ x: 0, y: 1 }, 'keepReserve', { value: true })].map(logo => ({ decorationPositions: { logo } })),
    { slotPositions: { logo: marked } }, { footerLayout: { positions: { logo: marked } } }, { slotStyles: { author: { keepReserve: true } } },
  ]) {
    assert.equal(validFrameDesign(design), false);
    assert.equal(validFrameStyle({ ...style, frameLayout: design }), false);
  }
});

test('move groups require unique footer elements in dense own-data arrays and style maps contain only the current frame', () => {
  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  const badMember = Object.defineProperty([], 0, { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const moveGroups of [undefined, null, [], { none: [] }, { typo: ['caption'] }, Object.create({ white: [] }),
    accessor('white'), { white: 'logo' }, { white: new Array(1) }, { white: ['camera', 'camera'] }, { white: ['capture'] },
    { white: ['filmName'] }, { white: badMember }, { white: Object.assign(['logo'], { extra: true }) }]) {
    assert.equal(validFrameDesign({ moveGroups }), false);
    assert.equal(validFrameStyle({ ...style, frameLayout: { moveGroups } }), false);
    assert.throws(() => extractFrameStyle({ ...base, frameDesign: { moveGroups } as FrameDesign }), /스타일/);
  }
  for (const moveGroups of [{ instant: [] }, { white: ['logo'], instant: [] }]) {
    assert.equal(validFrameDesign({ moveGroups }), true);
    assert.equal(validFrameStyle({ ...style, frameLayout: { moveGroups } }), false);
  }
  const all = ['camera', 'film', 'lens', 'settings', 'dateTime', 'caption', 'author', 'filmCode', 'logo'];
  assert.equal(validFrameStyle({ ...style, frameLayout: { moveGroups: { white: all } } }), true);
});

test('only slot coordinates accept an own enumerable true keepRowSize marker', () => {
  const point = { x: 0, y: 1, keepRowSize: true };
  const getter = Object.defineProperty({ x: 0, y: 1 }, 'keepRowSize', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const invalid of [
    ...[false, 1, null, undefined].map(keepRowSize => ({ slotPositions: { camera: { ...point, keepRowSize } } })),
    { slotPositions: { logo: getter } }, { slotPositions: { camera: { x: 0, keepRowSize: true } } },
    { slotPositions: { camera: { ...point, x: 1.1 } } }, { slotStyles: { camera: { keepRowSize: true } } },
    { decorationPositions: { author: point } }, { decorationPositions: { camera: { x: NaN, y: 0 } } },
    { decorationPositions: { film: { x: .5, y: -1 } } }, { footerLayout: { positions: { camera: point } } },
  ]) {
    assert.equal(validFrameDesign(invalid), false);
    assert.equal(validFrameStyle({ ...style, frameLayout: invalid }), false);
  }
});

test('all designed frames capture complete defaults without photo text or positions', () => {
  for (const frame of designedFrames) {
    const edit = { ...base, frame, caption: '문구', filmName: '필름' };
    const { author, cameraLabel, positionX, positionY, ...expected } = designOptions(edit);
    const saved = extractFrameStyle(edit);
    assert.deepEqual(saved, { frame, frameWidth: 6, captionFont: 'sans', captionSize: 100, captionAlign: null, captureFields: [], frameDesign: expected });
    assert.equal(validFrameStyle(saved), true);
    const patch = frameStylePatch(saved, edit);
    assert.equal(patch.captionAlign, undefined, 'template default remains distinct from explicit center');
    assert.deepEqual(patch.frameDesign, expected, 'missing per-photo values stay absent');
    assert.notEqual(patch.frameDesign!.fields, saved.frameDesign!.fields);
  }
});

test('v18 stores magazine and region coordinates, preserving older styles and receiving frames', async () => {
  const store = sharedStorage(), library = store.open();
  await library.add('기존', style);
  const original = store.raw()!;
  const point = { x: 1, y: 0 }, parked = { x: .5, y: 1 };
  const magazine = { ...base, frame: 'magazine' } as const;
  const receiving = { ...base, frameDesign: {
    layoutRevision: 1, slotPositions: { caption: parked }, regionPositions: { white: { logo: parked }, magazine: { author: parked } },
  } } satisfies DesignFrameSettings;
  const cover = extractFrameStyle({ ...magazine, frameDesign: { ...receiving.frameDesign,
    regionPositions: { ...receiving.frameDesign.regionPositions, magazine: { caption: point } } } });
  assert.deepEqual(cover.frameLayout, { regionPositions: { magazine: { caption: point } } });
  const patch = frameStylePatch(cover, receiving);
  assert.deepEqual(patch.frameDesign?.regionPositions, { white: { logo: parked }, magazine: { caption: point } });
  assert.notEqual(patch.frameDesign?.regionPositions?.magazine?.caption, point);
  assert.deepEqual(patch.frameDesign?.slotPositions, receiving.frameDesign.slotPositions);
  assert.equal(patch.frameDesign?.layoutRevision, 1);
  assert.deepEqual(frameStylePatch(style, { ...receiving, ...patch }).frameDesign?.regionPositions, { magazine: { caption: point } });
  assert.equal(validFrameStyle({ ...cover, frameLayout: { regionPositions: receiving.frameDesign.regionPositions } }), false);

  for (const candidate of [extractFrameStyle(magazine), cover,
    extractFrameStyle({ ...base, frameDesign: { regionPositions: { white: { logo: parked } } } })]) {
    const id = await library.add('새 스타일', candidate);
    const disk = store.raw()!;
    assert.equal(JSON.parse(disk).version, 18);
    assert.deepEqual(store.open().getSnapshot().entries[1].style, candidate);
    store.inject(JSON.stringify({ ...JSON.parse(disk), version: 17 }));
    assert.equal(store.open().getSnapshot().canWrite, false);
    store.inject(disk);
    await library.remove(id);
    assert.equal(store.raw(), original);
  }
});

test('a new design applied to a photo survives work-file reopening without a library entry', async () => {
  const reusable = extractFrameStyle({ ...base, frame: 'split-signature', frameDesign: { background: 'ivory', fields: ['camera'] } });
  const before = { ...defaultAdjustments, ...base, caption: '이 사진의 문구', frameDesign: { author: '이 사진의 작가', positionY: 0 } };
  const edit = { ...before, ...frameStylePatch(reusable, before) };
  const metadata = { status: 'present' as const, camera: '원본 카메라' };
  const snapshot = { format: 'photoframe-workspace' as const, version: 36 as const, selectedId: 'one', photos: [{
    id: 'one', name: '사진', width: 640, height: 480, demoId: 'mountains' as const, engine: 'canvas' as const, edit, metadata,
  }] };
  const reopened = (await readWorkspaceFile(await writeWorkspaceFile(snapshot, new Map()))).snapshot;
  assert.deepEqual(reopened, JSON.parse(JSON.stringify(snapshot)));
  assert.equal(reopened.photos[0].edit.frameDesign?.positionY, 0);
  assert.equal(reopened.photos[0].edit.frameDesign?.frameMemory?.white?.design?.positionY, 0);
  assert.equal(Object.hasOwn(reopened, 'styles'), false);
});

test('a style changes only frame settings on another photo and undo is a single existing history step', () => {
  const a = { edit: { ...base, frame: 'instax-square' as const, caption: '첫 사진', filmName: '첫 필름',
    captureFields: ['lens'] as const, frameDesign: { background: 'black', logo: 'auto', fit: 'cover', author: '첫 작가',
      cameraLabel: '첫 카메라', positionX: .1, positionY: .2, fields: ['camera', 'film'], metadataOverrides: { camera: '첫 직접값', iso: 100 } } as FrameDesign, exposure: 1 },
  metadata: { camera: '원본 카메라 A' } };
  const b = { edit: { ...base, caption: '둘째 사진', filmName: '둘째 필름', captionAlign: 'center' as const,
    frameDesign: { background: 'ivory', logo: 'canon', author: '둘째 작가', cameraLabel: '둘째 카메라', positionX: .8, positionY: .9,
      metadataOverrides: { camera: '', iso: null, date: '2024-09-07' } } as FrameDesign,
    exposure: 2, crop: { x: .1, y: .2 }, native: { temperature: .5 } }, metadata: { camera: '원본 카메라 B' } };
  const source = { ...a.edit, captureFields: [...a.edit.captureFields] };
  const savedSource = structuredClone(source), savedTarget = structuredClone(b);
  const reusable = extractFrameStyle(source), patch = frameStylePatch(reusable, b.edit);
  assert.deepEqual(Object.keys(patch).sort(), ['captionAlign', 'captionFont', 'captionSize', 'captureFields', 'frame', 'frameDesign', 'frameWidth']);
  const after = { ...b.edit, ...patch };
  const applied = { ...b, edit: after };
  assert.equal(applied.metadata, b.metadata);
  for (const key of ['caption', 'filmName', 'exposure', 'crop', 'native'] as const) assert.equal(after[key], b.edit[key]);
  for (const key of ['author', 'cameraLabel', 'positionX', 'positionY'] as const) assert.equal(after.frameDesign![key], b.edit.frameDesign[key]);
  assert.equal(Object.hasOwn(reusable.frameDesign!, 'metadataOverrides'), false);
  assert.deepEqual(reusable.frameDesign!.fields, ['camera', 'film']);
  assert.deepEqual(after.frameDesign!.metadataOverrides, b.edit.frameDesign.metadataOverrides);
  assert.notEqual(after.frameDesign!.metadataOverrides, b.edit.frameDesign.metadataOverrides);
  assert.deepEqual(extractFrameStyle(after), reusable);
  assert.notEqual(source.captureFields, reusable.captureFields);
  assert.notEqual(source.frameDesign.fields, reusable.frameDesign!.fields);
  assert.notEqual(after.captureFields, reusable.captureFields);
  assert.notEqual(after.frameDesign!.fields, reusable.frameDesign!.fields);
  const history = recordEdit(emptyHistory<typeof after>(), b.edit, after);
  assert.equal(history.past.length, 1);
  const undo = travelHistory(history, after, 'undo');
  assert.deepEqual(undo.value, b.edit);
  assert.deepEqual(travelHistory(undo.history, undo.value, 'redo').value, after);
  assert.deepEqual(source, savedSource);
  assert.deepEqual(b, savedTarget);
});

test('legacy styles preserve absent or parked design settings and the v1–v3 work-file formats', async () => {
  for (const frame of ['none', 'white', 'instant'] as const) {
    const saved = extractFrameStyle({ ...base, frame, frameDesign: { author: '보관 중' } });
    assert.equal(Object.hasOwn(saved, 'frameDesign'), false);
    const parked = { author: '이름', cameraLabel: '카메라', footerLayout: { base: 'template' as const } };
    const target = { ...base, frameDesign: parked };
    const legacyPatch = frameStylePatch(saved, target);
    assert.equal(Object.hasOwn(legacyPatch, 'frameDesign'), false);
    assert.equal(({ ...target, ...legacyPatch }).frameDesign, parked);
    for (const version of [1, 2, 3] as const) {
      for (const native of version === 1 ? [false] : [false, true]) {
        const edit = { ...base, ...(native ? { native: initialNativeSettings() } : defaultAdjustments) };
        const changed = { ...edit, ...frameStylePatch(saved, edit) };
        assert.equal(Object.hasOwn(changed, 'frameDesign'), false);
        const snapshot = { format: 'photoframe-workspace', version, selectedId: 'one', photos: [{
          id: 'one', name: '사진', width: 640, height: 480, demoId: 'mountains',
          ...(version > 1 ? { engine: native ? 'lightcraft' : 'canvas' } : {}), edit: changed,
        }] };
        const reopened = (await readWorkspaceFile(await writeWorkspaceFile(snapshot as Parameters<typeof writeWorkspaceFile>[0], new Map()))).snapshot;
        assert.equal(reopened.version, version);
        assert.equal(reopened.photos[0].edit.frame, frame);
        assert.equal(Object.hasOwn(reopened.photos[0].edit, 'frameDesign'), false);
      }
    }
  }
});

test('version 1 rejects out-of-range values, inherited, sparse, accessor and unknown fields', () => {
  const design = extractFrameStyle({ ...base, frame: 'gallery' });
  const invalid: unknown[] = [
    { ...style, frame: 'other' }, { ...style, frameWidth: 15 }, { ...style, captionSize: NaN },
    { ...style, captionFont: 'system' }, { ...style, captionAlign: 'start' }, { ...style, caption: 'private' },
    { ...style, captureFields: new Array(1) }, { ...style, captureFields: ['camera', 'camera'] },
    { ...style, captureFields: ['iso'] }, { ...style, captureFields: Object.assign(['camera'], { extra: true }) },
    { ...style, frameDesign: undefined }, { ...design, frameDesign: {} }, { ...design, frameDesign: { ...design.frameDesign, logo: 'https://example.com' } },
    { ...design, frameDesign: { ...design.frameDesign, positionX: .5 } },
    { ...design, frameDesign: { ...design.frameDesign, author: 'private' } },
    { ...design, frameDesign: { ...design.frameDesign, separator: 'true' } },
    { ...design, frameDesign: { ...design.frameDesign, layout: undefined } },
    { ...design, frameDesign: { ...design.frameDesign, fields: new Array(2) } },
    { ...design, frameDesign: { ...design.frameDesign, fields: ['camera', 'camera'] } },
    { ...design, frameDesign: { ...design.frameDesign, footerHeight: 25 } },
    { ...style, [Symbol('unknown')]: true }, Object.assign(Object.create({ frame: 'white' }), style),
    JSON.parse(JSON.stringify(style).replace('{', '{"__proto__":{},')),
    Object.defineProperty({ ...style }, 'frameWidth', { enumerable: true, get() { assert.fail('getter ran'); } }),
    { ...style, captureFields: Object.defineProperty(['camera'], '0', { get() { assert.fail('array getter ran'); } }) },
  ];
  for (const item of invalid) assert.equal(validFrameStyle(item), false);
});

test('adds are serialized, refresh both subscribers and persist after the library is reopened', async () => {
  const store = sharedStorage(), a = store.open(), b = store.open();
  const notifiedA: number[] = [], notifiedB: number[] = [];
  const stopA = a.subscribe(() => notifiedA.push(a.getSnapshot().entries.length));
  const stopB = b.subscribe(() => notifiedB.push(b.getSnapshot().entries.length));
  const [first, second] = await Promise.all([a.add('첫 스타일', style), b.add('둘째 스타일', { ...style, frameWidth: 9 })]);
  assert.deepEqual(store.operations, ['lock', 'read', 'write', 'lock', 'read', 'write']);
  assert.notEqual(first, second);
  assert.equal(notifiedA.at(-1), 2);
  assert.equal(notifiedB.at(-1), 2);
  stopA(); stopB();
  const reopened = store.open();
  assert.deepEqual(reopened.getSnapshot().entries, [
    { id: first, name: '첫 스타일', style }, { id: second, name: '둘째 스타일', style: { ...style, frameWidth: 9 } },
  ]);
  assert.equal(reopened.getSnapshot(), reopened.getSnapshot(), 'unchanged snapshots retain identity for React');
  assert.equal(JSON.parse(store.raw()!).version, 1);
});

test('installed font styles upgrade the library while retaining older margin styles', async () => {
  const store = sharedStorage(), library = store.open();
  const margins = extractFrameStyle({ ...base, frameMargins: { top: 3, bottom: 8, left: 4, right: 4 } });
  await library.add('개별 여백', margins);
  assert.equal(JSON.parse(store.raw()!).version, 3);
  const installed = extractFrameStyle({ ...base, captionFont: 'windows:Batang' });
  await library.add('설치 글꼴', installed);
  const saved = JSON.parse(store.raw()!);
  assert.equal(saved.version, 4);
  assert.deepEqual(store.open().getSnapshot().entries.map(entry => entry.style), [margins, installed]);
  assert.equal(frameStylePatch(installed, base).captionFont, 'windows:Batang');
  const malformed = JSON.stringify({ ...saved, version: 3 });
  store.inject(malformed);
  assert.match(library.getSnapshot().error!, /데이터는 보존/);
  assert.equal(store.raw(), malformed);
});

test('only explicit overwrite updates a duplicate name, retaining id and name', async () => {
  const store = sharedStorage(), library = store.open();
  const id = await library.add('  야경  ', style);
  const raw = store.raw();
  await assert.rejects(library.add('야경', { ...style, frameWidth: 12 }), /같은 이름/);
  assert.equal(store.raw(), raw);
  await library.replace(id, { ...style, frameWidth: 12 });
  assert.deepEqual(library.getSnapshot().entries, [{ id, name: '야경', style: { ...style, frameWidth: 12 } }]);
  await assert.rejects(library.replace(idAt(999), style), /목록에 없습니다/);
  for (const name of ['　', 'A\u200bB', '\t아침', '줄\n바꿈', '가'.repeat(41)]) {
    assert.ok(styleNameError(name));
    await assert.rejects(library.add(name, style));
  }
  assert.equal(styleNameError('한글 이름'), '');
  assert.equal(styleNameError('가'.repeat(40)), '');
  assert.equal(store.writes(), 2);
});

test('photo fit upgrades the style library to v6 while preserving v5 entries', async () => {
  const store = sharedStorage(), library = store.open();
  const oldLayout = extractFrameStyle({ ...base, frame: 'gallery', frameDesign: { textPositionX: .3 } });
  await library.add('기존 배치', oldLayout);
  const original = store.raw();
  assert.equal(JSON.parse(original!).version, 5);
  const adaptive = extractFrameStyle({ ...base, frame: 'instax-wide', frameDesign: { fit: 'photo' } });
  const id = await library.add('사진에 맞춤', adaptive);
  const saved = JSON.parse(store.raw()!);
  assert.equal(saved.version, 6);
  assert.deepEqual(store.open().getSnapshot().entries.map(entry => entry.style), [oldLayout, adaptive]);
  assert.equal(frameStylePatch(adaptive, base).frameDesign?.fit, 'photo');
  await library.remove(id);
  assert.equal(store.raw(), original);
  await library.restore();
  assert.equal(JSON.parse(store.raw()!).version, 6);
  store.inject(JSON.stringify({ ...saved, version: 5 }));
  assert.equal(store.open().getSnapshot().canWrite, false);
});

test('an empty legacy footer uses v7 and older style lists reject the footer property', async () => {
  const store = sharedStorage(), library = store.open();
  const previous = extractFrameStyle({ ...base, frame: 'instax-wide', frameDesign: { fit: 'photo' } });
  await library.add('사진에 맞춤', previous);
  const original = store.raw();
  const optIn = extractFrameStyle({ ...base, frame: 'split-signature', frameDesign: { footerLayout: {} } });
  const id = await library.add('하단 띠 배치', optIn);
  const saved = JSON.parse(store.raw()!);
  assert.equal(saved.version, 7);
  assert.deepEqual(optIn.footerLayout, {});
  assert.deepEqual(store.open().getSnapshot().entries.map(entry => entry.style), [previous, optIn]);
  await library.remove(id);
  assert.equal(store.raw(), original);
  for (let version = 1; version <= 6; version++) {
    store.inject(JSON.stringify({ version, styles: [saved.styles[1]] }));
    assert.equal(store.open().getSnapshot().canWrite, false);
  }
});

test('template footer styles upgrade a mixed library to v8 and reject downgrade to v7', async () => {
  const store = sharedStorage(), library = store.open();
  const signature = { ...base, frame: 'split-signature' } as const;
  const legacy = extractFrameStyle({ ...signature, frameDesign: { footerLayout: {} } });
  await library.add('기존 하단 띠', legacy);
  const legacyRaw = store.raw();
  const layout = { base: 'template', positions: { capture: { x: 1, y: 0 } },
    styles: { caption: { font: 'serif', size: 125 }, camera: { size: 90 }, film: { size: 115 } } } as const;
  const tagged = extractFrameStyle({ ...signature, frameDesign: { footerLayout: layout } });
  const id = await library.add('템플릿 하단 띠', tagged);
  const saved = JSON.parse(store.raw()!);
  assert.equal(saved.version, 8);
  const restored = store.open().getSnapshot().entries.map(entry => entry.style);
  assert.deepEqual(restored, [legacy, tagged]);
  assert.deepEqual(tagged.footerLayout, layout);
  assert.notEqual(tagged.footerLayout?.positions?.capture, layout.positions.capture);
  const applied = frameStylePatch(restored[1], { ...signature, frameDesign: { footerLayout: {} } });
  assert.deepEqual(applied.frameDesign?.footerLayout, layout);
  assert.notEqual(applied.frameDesign?.footerLayout?.styles?.caption, restored[1].footerLayout?.styles?.caption);
  assert.deepEqual(frameStylePatch(legacy, { ...signature, ...applied }).frameDesign?.footerLayout, {});
  const gallery = extractFrameStyle({ ...signature, frame: 'gallery', frameDesign: { footerLayout: layout } });
  assert.equal(Object.hasOwn(gallery, 'footerLayout'), false);
  assert.deepEqual(frameStylePatch(gallery, { ...signature, ...applied }).frameDesign?.footerLayout, layout);

  await library.remove(id);
  assert.equal(store.raw(), legacyRaw);
  await library.restore();
  assert.deepEqual(JSON.parse(store.raw()!), saved);
  const mislabeled = JSON.stringify({ ...saved, version: 7 });
  store.inject(mislabeled);
  assert.equal(store.open().getSnapshot().canWrite, false);
  await assert.rejects(library.remove(id), /데이터는 보존/);
  assert.equal(store.raw(), mislabeled);
});

test('each independent capture field requires v9 and mixed styles keep their layouts across repeated application', async () => {
  const store = sharedStorage(), library = store.open();
  const signature = { ...base, frame: 'split-signature' } as const;
  const withFooter = (footerLayout: FooterLayout) => extractFrameStyle({ ...signature, frameDesign: { footerLayout } });
  const legacy = withFooter({}), template = withFooter({ base: 'template' });
  await library.add('기본 배치', legacy);
  await library.add('템플릿 배치', template);
  const previous = store.raw();
  const camera = { x: .1, y: .2 }, film = { x: .3, y: .4 }, captureDetails = { x: .5, y: .6 };
  const layouts: FooterLayout[] = [{ cameraFilmLinked: true }, { positions: { camera } },
    { positions: { film } }, { positions: { captureDetails } }];
  for (const layout of layouts) {
    const id = await library.add('이동 배치', withFooter(layout));
    const saved = JSON.parse(store.raw()!);
    assert.equal(saved.version, 9);
    assert.deepEqual(store.open().getSnapshot().entries.map(entry => entry.style.footerLayout), [{}, { base: 'template' }, layout]);
    await library.remove(id);
    assert.equal(store.raw(), previous);
    for (const version of [7, 8]) {
      const mislabeled = JSON.stringify({ version, styles: [saved.styles[2]] });
      store.inject(mislabeled);
      assert.equal(store.open().getSnapshot().canWrite, false);
      await assert.rejects(library.remove(id), /데이터는 보존/);
      assert.equal(store.raw(), mislabeled);
    }
    store.inject(previous);
  }

  const layout = { cameraFilmLinked: true, positions: { camera, film, captureDetails } } as const;
  await library.add('묶음 배치', withFooter(layout));
  const restored = store.open().getSnapshot().entries[2].style;
  const targets = ['카메라 A', '카메라 B'].map(cameraLabel => ({ ...signature, frameDesign: { cameraLabel } }));
  const applied = targets.map(target => ({ ...target, ...frameStylePatch(restored, target) }));
  const reapplied = applied.map(target => ({ ...target, ...frameStylePatch(restored, target) }));
  assert.deepEqual(reapplied, applied);
  assert.deepEqual(reapplied.map(target => target.frameDesign?.footerLayout), [layout, layout]);
  assert.deepEqual(reapplied.map(target => target.frameDesign?.cameraLabel), ['카메라 A', '카메라 B']);
  assert.notEqual(reapplied[0].frameDesign?.footerLayout?.positions?.camera, reapplied[1].frameDesign?.footerLayout?.positions?.camera);
  assert.notEqual(reapplied[0].frameDesign?.footerLayout?.positions?.film, restored.footerLayout?.positions?.film);
  assert.deepEqual(frameStylePatch(legacy, reapplied[0]).frameDesign?.footerLayout, {});
});

test('a mixed library uses v10 for rounded basic and designed styles and restores the exact v9 bytes on removal', async () => {
  const store = sharedStorage(), library = store.open();
  const designedEdit = { ...base, frame: 'split-signature', frameDesign: { footerLayout: { cameraFilmLinked: true } } } as const;
  const squareDesigned = extractFrameStyle(designedEdit);
  await library.add('기본', style);
  await library.add('하단 띠', squareDesigned);
  const before = store.raw();
  assert.equal(JSON.parse(before!).version, 9);

  for (const [edit, square] of [[base, style], [designedEdit, squareDesigned]] as const) {
    const rounded = extractFrameStyle({ ...edit, frameDesign: { ...edit.frameDesign, roundedCorners: true } });
    assert.deepEqual(rounded, { ...square, frameLayout: { roundedCorners: true } });
    const id = await library.add('둥근 모서리', rounded);
    const saved = JSON.parse(store.raw()!);
    assert.equal(saved.version, 10);
    const entries = store.open().getSnapshot().entries;
    assert.deepEqual(entries.map(entry => entry.style), [style, squareDesigned, rounded]);
    const target = { ...edit, caption: '사진 문구', filmName: '원필름', frameDesign: { ...edit.frameDesign,
      author: '사진 작가', cameraLabel: '사진 카메라', positionX: .7, metadataOverrides: { lens: '50mm' } } };
    const expected = { ...target, ...frameStylePatch(square, target) };
    const applied = { ...target, ...frameStylePatch(entries[2].style, target) };
    assert.deepEqual(applied, { ...expected, frameDesign: { ...expected.frameDesign, roundedCorners: true } });
    assert.deepEqual({ ...applied, ...frameStylePatch(square, applied) }, expected);
    assert.equal(Object.hasOwn(frameStylePatch(square, applied).frameDesign!, 'roundedCorners'), false);

    await library.remove(id);
    assert.equal(store.raw(), before);
    const downgraded = JSON.stringify({ ...saved, version: 9 });
    store.inject(downgraded);
    assert.equal(library.getSnapshot().canWrite, false);
    await assert.rejects(library.remove(id), /데이터는 보존/);
    assert.equal(store.raw(), downgraded);
    store.inject(before!);
  }
});

test('rounded corners accept only an enumerable own true value in the style layout', () => {
  const designed = extractFrameStyle({ ...base, frame: 'gallery' });
  const accessor = Object.defineProperty({}, 'roundedCorners', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const invalid of [{ roundedCorners: false }, { roundedCorners: undefined }, { roundedCorners: 'true' },
    Object.create({ roundedCorners: true }), Object.defineProperty({}, 'roundedCorners', { value: true }), accessor]) {
    assert.equal(validFrameDesign(invalid), false);
    assert.equal(validFrameStyle({ ...style, frameLayout: invalid }), false);
  }
  for (const frame of ['white', 'gallery'] as const) {
    for (const frameDesign of [{ roundedCorners: false }, { roundedCorners: undefined }, accessor]) {
      assert.throws(() => extractFrameStyle({ ...base, frame, frameDesign: frameDesign as FrameDesign }), /모서리 둥글기/);
    }
  }
  assert.equal(validFrameStyle({ ...designed, frameDesign: { ...designed.frameDesign, roundedCorners: true } }), false);
});

test('instant styles round trip their logo at v11 while legacy styles clear it and other frames keep it hidden', async () => {
  const store = sharedStorage(), library = store.open();
  const legacy = extractFrameStyle({ ...base, frame: 'instant' });
  await library.add('기존 즉석사진풍', legacy);
  const oldRaw = store.raw();
  const target: DesignFrameSettings = { ...base, caption: '사진 문구', filmName: '원필름', captureFields: ['camera'],
    frameDesign: { instantLogo: 'sony', logo: 'canon', author: '사진 작가', metadataOverrides: { lens: '50mm' } } };
  for (const instantLogo of ['auto', 'nikon'] as const) {
    const instant = extractFrameStyle({ ...target, frame: 'instant', frameDesign: { ...target.frameDesign, instantLogo } });
    assert.deepEqual(instant, { ...legacy, captureFields: ['camera'], frameLayout: { instantLogo } });
    const id = await library.add('로고 스타일', instant);
    const encoded = JSON.parse(store.raw()!);
    assert.equal(encoded.version, 11);
    const reopened = store.open().getSnapshot().entries[1].style;
    assert.deepEqual(reopened, instant);
    const applied = { ...target, ...frameStylePatch(reopened, target) };
    assert.deepEqual(applied, { ...target, frame: 'instant', captionFont: 'sans', captionSize: 100, captionAlign: undefined,
      frameDesign: { ...target.frameDesign, instantLogo, frameMemory: { white: { captureFields: ['camera'], design: { logo: 'canon' } } } } });

    for (const frame of ['white', 'gallery', 'instax-mini'] as const) {
      const other = extractFrameStyle({ ...applied, frame });
      assert.equal(other.frameLayout, undefined);
      assert.equal(Object.hasOwn(other.frameDesign ?? {}, 'instantLogo'), false);
      const changed = { ...applied, ...frameStylePatch(other, applied) };
      assert.equal(changed.frameDesign?.instantLogo, instantLogo);
    }
    const { instantLogo: _removed, ...kept } = applied.frameDesign!;
    assert.deepEqual(frameStylePatch(legacy, applied).frameDesign, kept);

    const downgraded = JSON.stringify({ ...encoded, version: 10 });
    store.inject(downgraded);
    assert.equal(library.getSnapshot().canWrite, false);
    await assert.rejects(library.remove(id), /데이터는 보존/);
    assert.equal(store.raw(), downgraded);
    store.inject(JSON.stringify(encoded));
    await library.remove(id);
    assert.equal(store.raw(), oldRaw);
  }
});

test('only instant style layouts accept allowlisted instant logos as own data', () => {
  const instant = extractFrameStyle({ ...base, frame: 'instant' });
  const accessor = Object.defineProperty({}, 'instantLogo', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const frameLayout of [{ instantLogo: 'none' }, { instantLogo: 'https://example.com/logo.svg' }, { instantLogo: undefined },
    Object.create({ instantLogo: 'canon' }), Object.defineProperty({}, 'instantLogo', { value: 'canon' }), accessor]) {
    assert.equal(validFrameDesign(frameLayout), false);
    assert.equal(validFrameStyle({ ...instant, frameLayout }), false);
  }
  assert.equal(validFrameStyle({ ...style, frameLayout: { instantLogo: 'canon' } }), false);
  assert.throws(() => extractFrameStyle({ ...base, frame: 'instant', frameDesign: accessor }), /즉석사진풍 로고/);
});

test('each decoration field upgrades a mixed library to v12 and removal restores its v11 bytes', async () => {
  const store = sharedStorage(), library = store.open();
  const legacy = extractFrameStyle({ ...base, frame: 'instant', frameDesign: { instantLogo: 'auto', logoSizePercent: 95 } });
  await library.add('기존 즉석사진풍', legacy);
  const oldRaw = store.raw();
  const fields: FrameDesign[] = [{ decorationPositions: { caption: { x: 0, y: 1 } } }, { basicLogoSizePercent: 50 }, { whiteLogo: 'auto' }];
  for (const field of fields) {
    const saved = extractFrameStyle({ ...base, frameDesign: field });
    assert.deepEqual(saved.frameLayout, field);
    const id = await library.add('새 장식', saved);
    const encoded = JSON.parse(store.raw()!);
    assert.equal(encoded.version, 12);
    assert.deepEqual(store.open().getSnapshot().entries.map(entry => entry.style), [legacy, saved]);
    const downgraded = JSON.stringify({ ...encoded, version: 11 });
    store.inject(downgraded);
    assert.equal(library.getSnapshot().canWrite, false);
    await assert.rejects(library.remove(id), /데이터는 보존/);
    assert.equal(store.raw(), downgraded);
    store.inject(JSON.stringify(encoded));
    await library.remove(id);
    assert.equal(store.raw(), oldRaw);
  }
});

test('an instant footer height of zero upgrades the library to v13 and removal restores its v12 bytes', async () => {
  const store = sharedStorage(), library = store.open();
  const legacy = extractFrameStyle({ ...base, frame: 'instant', frameDesign: { basicLogoSizePercent: 95 } });
  await library.add('기존 즉석사진풍', legacy);
  const oldRaw = store.raw();
  const saved = extractFrameStyle({ ...base, frame: 'instant', frameDesign: { instantFooterHeight: 0 } });
  assert.deepEqual(saved.frameLayout, { instantFooterHeight: 0 });
  const id = await library.add('하단 높이', saved);
  const encoded = JSON.parse(store.raw()!);
  assert.equal(encoded.version, 13);
  assert.deepEqual(store.open().getSnapshot().entries.map(entry => entry.style), [legacy, saved]);
  const downgraded = JSON.stringify({ ...encoded, version: 12 });
  store.inject(downgraded);
  assert.equal(library.getSnapshot().canWrite, false);
  await assert.rejects(library.remove(id), /데이터는 보존/);
  assert.equal(store.raw(), downgraded);
  store.inject(JSON.stringify(encoded));
  await library.remove(id);
  assert.equal(store.raw(), oldRaw);
});

test('instant footer styles enforce their frame, finite range and own data property', () => {
  const edit = { ...base, frame: 'instant' } as const;
  const instant = extractFrameStyle(edit);
  for (const instantFooterHeight of [0, 12.5, 40]) {
    const frameLayout = { instantFooterHeight };
    assert.equal(validFrameDesign(frameLayout), true);
    assert.equal(validFrameStyle({ ...instant, frameLayout }), true);
    assert.equal(validFrameStyle({ ...style, frameLayout }), false);
  }
  const invalid = [
    ...[undefined, null, '0', -0.1, 40.1, NaN, Infinity].map(instantFooterHeight => ({ instantFooterHeight })),
    Object.create({ instantFooterHeight: 0 }),
    Object.defineProperty({}, 'instantFooterHeight', { value: 0 }),
    Object.defineProperty({}, 'instantFooterHeight', { enumerable: true, get() { assert.fail('getter invoked'); } }),
  ];
  for (const frameLayout of invalid) {
    assert.equal(validFrameDesign(frameLayout), false);
    assert.equal(validFrameStyle({ ...instant, frameLayout }), false);
  }
  assert.throws(() => extractFrameStyle({ ...edit, frameDesign: { instantFooterHeight: undefined } }), /스타일/);
});

test('manual footer height is scoped to each frame and reset removes the map only when empty', () => {
  let edit: DesignFrameSettings = { ...base, frame: 'instant', frameDesign: { instantFooterHeight: 24, author: '작가' } };
  assert.equal(activeFrameFooterHeight(edit), undefined);
  const frames = ['instant', 'white', ...designedFrames.filter(frame => frame !== 'magazine')] as const;
  const heights = frames.map((_, index) => index * 100 / (frames.length - 1));
  for (const [index, frame] of frames.entries()) {
    edit = { ...edit, frame };
    const updated = { ...edit, ...footerHeightPatch(edit, heights[index]) };
    assert.notEqual(updated.frameDesign?.footerHeights, edit.frameDesign?.footerHeights);
    edit = updated;
  }
  for (const [index, frame] of frames.entries()) {
    assert.equal(activeFrameFooterHeight({ ...edit, frame }), heights[index]);
  }
  assert.equal(activeFrameFooterHeight({ ...edit, frame: 'none' }), undefined);
  assert.deepEqual(footerHeightPatch({ ...edit, frame: 'none' }, 40), {});
  assert.equal(activeFrameFooterHeight({ ...edit, frame: 'magazine' }), undefined);
  assert.equal(footerHeightPatch({ ...edit, frame: 'magazine' }, 40).frameDesign, edit.frameDesign);
  for (const frame of frames) {
    edit = { ...edit, frame };
    edit = { ...edit, ...footerHeightPatch(edit, undefined) };
    assert.equal(activeFrameFooterHeight(edit), undefined);
  }
  assert.deepEqual(edit.frameDesign, { author: '작가' });
});

test('v14 stores only the active height and round trips alongside v13 instant styles', async () => {
  const store = sharedStorage(), library = store.open();
  const instant = { ...base, frame: 'instant', frameDesign: { instantFooterHeight: 22 } } as const;
  const legacy = extractFrameStyle(instant);
  await library.add('기존 즉석사진풍', legacy);
  const v13 = store.raw();
  assert.equal(JSON.parse(v13!).version, 13);
  const current = extractFrameStyle({ ...instant, frameDesign: {
    ...instant.frameDesign, footerHeights: { instant: 0, white: 63, gallery: 100 },
  } });
  const id = await library.add('새 하단 높이', current);
  assert.deepEqual(current.frameLayout, { footerHeights: { instant: 0 } });
  const v14 = JSON.parse(store.raw()!);
  assert.equal(v14.version, 14);
  const [savedLegacy, savedCurrent] = store.open().getSnapshot().entries.map(entry => entry.style);
  assert.deepEqual([savedLegacy, savedCurrent], [legacy, current]);
  const target = { ...base, frame: 'gallery', caption: '사진별 문구', filmName: '사진별 필름', frameDesign: {
    footerHeights: { instant: 80, white: 40, 'instax-mini': 41 }, instantFooterHeight: 33,
    author: '사진별 작가', metadataOverrides: { lens: '50mm' },
  } } satisfies DesignFrameSettings;
  const currentEdit = { ...target, ...frameStylePatch(savedCurrent, target) };
  assert.deepEqual(currentEdit.frameDesign?.footerHeights, { instant: 0, white: 40, 'instax-mini': 41 });
  assert.notEqual(currentEdit.frameDesign?.footerHeights, savedCurrent.frameLayout?.footerHeights);
  assert.equal(activeFrameFooterHeight(currentEdit), 0);
  const legacyEdit = { ...currentEdit, ...frameStylePatch(savedLegacy, currentEdit) };
  assert.deepEqual(legacyEdit.frameDesign?.footerHeights, { white: 40, 'instax-mini': 41 });
  assert.equal(activeFrameFooterHeight(legacyEdit), undefined);
  assert.equal(legacyEdit.frameDesign?.instantFooterHeight, 22);
  const auto = { ...legacyEdit, ...frameStylePatch(extractFrameStyle({ ...base, frame: 'instant' }), legacyEdit) };
  assert.deepEqual(auto.frameDesign?.footerHeights, legacyEdit.frameDesign?.footerHeights);
  assert.equal(activeFrameFooterHeight(auto), undefined);
  assert.equal(auto.frameDesign?.instantFooterHeight, undefined);
  assert.equal(auto.caption, target.caption);
  assert.equal(auto.filmName, target.filmName);
  assert.equal(auto.frameDesign?.author, target.frameDesign.author);
  assert.deepEqual(auto.frameDesign?.metadataOverrides, target.frameDesign.metadataOverrides);
  const designed = extractFrameStyle({ ...base, frame: 'gallery', frameDesign: { footerHeights: { gallery: 100, white: 30 } } });
  const gallery = { ...auto, ...frameStylePatch(designed, auto) };
  assert.deepEqual(gallery.frameDesign?.footerHeights, { gallery: 100, white: 40, 'instax-mini': 41 });
  const reset = frameStylePatch(extractFrameStyle({ ...base, frame: 'gallery' }), gallery);
  assert.deepEqual(reset.frameDesign?.footerHeights, { white: 40, 'instax-mini': 41 });

  const downgrade = JSON.stringify({ ...v14, version: 13 });
  store.inject(downgrade);
  await assert.rejects(library.remove(id), /데이터는 보존/);
  assert.equal(store.raw(), downgrade);
  store.inject(JSON.stringify(v14));
  await library.remove(id);
  assert.equal(store.raw(), v13);
});

test('style footer maps enforce enumerable data, range and exactly the active frame', () => {
  const invalid = [undefined, null, [], {}, { white: undefined }, { none: 0 }, { unknown: 30 },
    { white: '20' }, { white: -0.01 }, { white: 100.01 }, { white: NaN }, { white: Infinity },
    { [Symbol()]: 20 }, Object.create({ white: 0 }), Object.defineProperty({}, 'white', { value: 0 }),
    Object.defineProperty({}, 'white', { enumerable: true, get() { assert.fail('getter invoked'); } })];
  for (const footerHeights of invalid) {
    const frameLayout = { footerHeights };
    assert.equal(validFrameDesign(frameLayout), false);
    assert.equal(validFrameStyle({ ...style, frameLayout }), false);
    assert.throws(() => extractFrameStyle({ ...base, frameDesign: frameLayout as FrameDesign }), /스타일/);
  }
  for (const footerHeights of [{ gallery: 40 }, { white: 0, gallery: 40 }]) {
    assert.equal(validFrameDesign({ footerHeights }), true);
    assert.equal(validFrameStyle({ ...style, frameLayout: { footerHeights } }), false);
  }
  const none = { ...base, frame: 'none', frameDesign: { footerHeights: { white: 0 } } } as const;
  assert.equal(extractFrameStyle(none).frameLayout, undefined);
  assert.equal(validFrameStyle({ ...extractFrameStyle(none), frameLayout: none.frameDesign }), false);
});

test('styles copy active decorations and clear only the applicable fields when applying a legacy style', () => {
  const decorationPositions = { caption: { x: .4, y: .7 }, logo: { x: 1, y: 0 } };
  const frameDesign = { decorationPositions, basicLogoSizePercent: 150, whiteLogo: 'sony', instantLogo: 'nikon', instantFooterHeight: 0,
    footerLayout: { positions: { caption: { x: .9, y: .3 } } } } as const;
  const target = { ...base, frameDesign };
  for (const frame of ['none', 'white', 'instant', ...designedFrames] as const) {
    const hasPositions = frame !== 'none' && frame !== 'split-signature' && frame !== 'magazine';
    const hasBasicSize = frame === 'white' || frame === 'instant';
    const active = {
      ...(hasPositions ? { decorationPositions } : {}),
      ...(hasBasicSize ? { basicLogoSizePercent: 150 } : {}),
      ...(frame === 'white' ? { whiteLogo: 'sony' } : {}),
      ...(frame === 'instant' ? { instantFooterHeight: 0, instantLogo: 'nikon' } : {}),
    };
    const saved = extractFrameStyle({ ...target, frame });
    assert.deepEqual(saved.frameLayout, hasPositions ? active : undefined, frame);
    const destination = frame === 'instant' ? { ...target, frameDesign: { ...frameDesign, instantFooterHeight: 18 } } : target;
    const applied = { ...destination, ...frameStylePatch(saved, destination) };
    for (const key of Object.keys(frameDesign) as (keyof FrameDesign & keyof typeof frameDesign)[]) {
      assert.deepEqual(applied.frameDesign[key], frameDesign[key], `${frame} ${key}`);
    }
    if (hasPositions) {
      assert.notEqual(saved.frameLayout?.decorationPositions?.caption, decorationPositions.caption);
      assert.notEqual(applied.frameDesign.decorationPositions, saved.frameLayout?.decorationPositions);
      assert.notEqual(applied.frameDesign.decorationPositions?.logo, saved.frameLayout?.decorationPositions?.logo);
    }
    const old = extractFrameStyle({ ...base, frame });
    const cleared = { ...applied, ...frameStylePatch(old, applied) }.frameDesign;
    assert.equal(Object.hasOwn(cleared, 'decorationPositions'), !hasPositions, frame);
    assert.equal(Object.hasOwn(cleared, 'basicLogoSizePercent'), !hasBasicSize, frame);
    assert.equal(Object.hasOwn(cleared, 'whiteLogo'), frame !== 'white', frame);
    assert.equal(Object.hasOwn(cleared, 'instantLogo'), frame !== 'instant', frame);
    assert.equal(Object.hasOwn(cleared, 'instantFooterHeight'), frame !== 'instant', frame);
    assert.equal(Object.hasOwn(cleared, 'footerLayout'), frame !== 'split-signature', frame);
  }
});

test('new decoration fields require enumerable own data and finite positions or sizes', () => {
  const white = extractFrameStyle(base);
  const position = { x: 0, y: 1 };
  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  const invalid = [
    {}, { caption: undefined }, { logo: { x: 0 } }, { logo: { ...position, extra: 1 } }, { footer: position },
    { caption: { ...position, y: NaN } }, { logo: { ...position, x: Infinity } }, { logo: { ...position, x: -.01 } },
    { logo: { ...position, y: 1.01 } }, { logo: { ...position, y: '1' } }, { logo: accessor('x') }, accessor('caption'),
    Object.create({ caption: position }), Object.defineProperty({}, 'logo', { value: position }), { [Symbol()]: position },
  ];
  for (const frameLayout of [
    ...invalid.map(decorationPositions => ({ decorationPositions })),
    { decorationPositions: undefined }, { whiteLogo: 'none' }, { whiteLogo: 'https://example.com/logo.svg' }, { whiteLogo: undefined },
    ...[undefined, 9, 401, NaN, Infinity, '100'].map(basicLogoSizePercent => ({ basicLogoSizePercent })),
    accessor('whiteLogo'), accessor('basicLogoSizePercent'), accessor('decorationPositions'),
  ]) {
    assert.equal(validFrameDesign(frameLayout), false);
    assert.equal(validFrameStyle({ ...white, frameLayout }), false);
    assert.throws(() => extractFrameStyle({ ...base, frameDesign: frameLayout as FrameDesign }), /스타일/);
  }
  for (const [frame, frameLayout] of [
    ['none', { decorationPositions: { logo: position } }],
    ['split-signature', { decorationPositions: { caption: position } }],
    ['gallery', { basicLogoSizePercent: 100 }], ['instant', { whiteLogo: 'canon' }],
  ] as const) {
    assert.equal(validFrameStyle({ ...extractFrameStyle({ ...base, frame }), frameLayout }), false);
  }
  assert.equal(extractFrameStyle({ ...base, frame: 'gallery', frameDesign: accessor('whiteLogo') }).frameLayout, undefined);
});

test('capture link and coordinates accept only enumerable own data properties', () => {
  const position = { x: 0, y: 1 };
  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  const saved = extractFrameStyle({ ...base, frame: 'split-signature' });
  for (const footerLayout of [{ cameraFilmLinked: false }, { cameraFilmLinked: undefined }, { cameraFilmLinked: 'true' },
    accessor('cameraFilmLinked'), accessor('positions'), Object.defineProperty({}, 'cameraFilmLinked', { value: true }),
    { positions: accessor('camera') },
    { positions: { film: Object.defineProperty({ y: 1 }, 'x', { enumerable: true, get() { assert.fail('getter invoked'); } }) } },
    { positions: { captureDetails: { x: Infinity, y: 1 } } },
    { positions: Object.create({ camera: position }) }, { positions: { captureDetails: { ...position, text: 'private' } } }]) {
    assert.equal(validFooterLayout(footerLayout), false);
    assert.equal(validFrameStyle({ ...saved, footerLayout }), false);
  }
  assert.equal(validFooterLayout({ cameraFilmLinked: true, positions: { camera: position, film: position, captureDetails: position } }), true);
});

test('the optional footer base accepts only the exact enumerable own data tag', () => {
  assert.equal(validFooterLayout({}), true);
  assert.equal(validFooterLayout({ base: 'template' }), true);
  for (const layout of [{ base: undefined }, { base: null }, { base: true }, { base: 'Template' },
    Object.create({ base: 'template' }), Object.defineProperty({}, 'base', { value: 'template' }),
    Object.defineProperty({}, 'base', { enumerable: true, get() { assert.fail('getter invoked'); } })]) {
    assert.equal(validFooterLayout(layout), false);
  }
});

test('footer style validates own layout data and preserves parked layouts for other frames', () => {
  const layout = { positions: { author: { x: .2, y: .6 } }, styles: { author: { font: 'windows:맑은 고딕', size: 175 } } } as const;
  const signature = { ...base, frame: 'split-signature', frameDesign: { footerLayout: layout } } as const;
  const copied = extractFrameStyle(signature);
  assert.deepEqual(copied.footerLayout, layout);
  assert.notEqual(copied.footerLayout?.positions?.author, layout.positions.author);
  for (const footerLayout of [undefined, Object.create(null), { [Symbol()]: {} }, { styles: { author: { size: Infinity } } },
    { styles: { author: { caption: 'private' } } }, { positions: { capture: { x: NaN, y: 1 } } },
    { positions: { logo: Object.defineProperty({ x: 0 }, 'y', { value: 0 }) } },
    { styles: { author: Object.defineProperty({}, 'size', { enumerable: true, get() { assert.fail('getter invoked'); } }) } }]) {
    assert.equal(validFrameStyle({ ...copied, footerLayout }), false);
  }
  assert.equal(validFrameStyle({ ...style, footerLayout: {} }), false);
  const other = extractFrameStyle({ ...signature, frame: 'gallery' });
  assert.equal(Object.hasOwn(other, 'footerLayout'), false);
  assert.deepEqual(frameStylePatch(other, signature).frameDesign?.footerLayout, layout);
  assert.deepEqual(frameStylePatch(extractFrameStyle({ ...signature, frameDesign: { footerLayout: {} } }), signature)
    .frameDesign?.footerLayout, {});
});

test('malformed, future and oversized lists are reported and never rewritten or salvaged', async () => {
  const entry = { id: idAt(1), name: '한국어', style };
  const raw = JSON.stringify({ version: 1, styles: [entry] });
  const pad = ' '.repeat(STYLE_BYTE_LIMIT - new TextEncoder().encode(raw).length);
  const cases: [string, RegExp][] = [
    ['{"version":1', /데이터는 보존/], [JSON.stringify({ version: 31, styles: [entry] }), /업데이트/],
    [JSON.stringify({ version: 0, styles: [] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [entry, null] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [entry, { ...entry, id: idAt(2) }] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [entry, { ...entry, name: '다른 이름' }] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [{ ...entry, extra: 1 }] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [{ ...entry, id: 'bad' }] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [{ ...entry, name: ' 공백 ' }] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [{ ...entry, name: '가'.repeat(41) }] }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: [entry], extra: true }), /데이터는 보존/],
    [JSON.stringify({ version: 1, styles: Array.from({ length: STYLE_LIMIT + 1 }, (_, i) =>
      ({ ...entry, id: idAt(i + 1), name: String(i) })) }), /데이터는 보존/],
    [raw + pad + ' ', /데이터는 보존/],
  ];
  assert.ok((raw + pad + ' ').length < STYLE_BYTE_LIMIT, 'byte limit is not a UTF-16 length check');
  assert.equal(sharedStorage(raw + pad).open().getSnapshot().entries.length, 1);
  for (const [before, error] of cases) {
    const store = sharedStorage(before), library = store.open();
    assert.match(library.getSnapshot().error!, error);
    assert.equal(library.getSnapshot().canWrite, false);
    await assert.rejects(library.add('새 스타일', style), error);
    assert.equal(store.raw(), before);
    assert.equal(store.writes(), 0);
  }
});

test('independent sides are detached, saved in v3, restored and cleared by a legacy style', async () => {
  const margins = { top: 0, right: 4, bottom: 30, left: 12 };
  const source = { ...base, frameMargins: margins, caption: '유지할 문구' };
  const independent = extractFrameStyle(source);
  margins.left = 40;
  assert.equal(independent.frameMargins!.left, 12);
  const store = sharedStorage(), library = store.open();
  await library.add('기존', style);
  const id = await library.add('네 변', independent);
  const encoded = JSON.parse(store.raw()!);
  assert.equal(encoded.version, 3);
  const reopened = store.open();
  assert.deepEqual(reopened.getSnapshot().entries, encoded.styles);
  const patch = frameStylePatch(independent, source);
  patch.frameMargins!.left = 5;
  assert.equal(independent.frameMargins!.left, 12);
  const legacy = { ...source, ...frameStylePatch(style, source) };
  assert.equal(legacy.frameMargins, undefined);
  assert.equal(legacy.caption, source.caption);
  for (const version of [1, 2]) {
    const bad = JSON.stringify({ ...encoded, version });
    store.inject(bad);
    assert.equal(reopened.getSnapshot().canWrite, false);
    await assert.rejects(reopened.remove(id));
    assert.equal(store.raw(), bad);
  }
  store.inject(JSON.stringify(encoded));
  await reopened.remove(id);
  assert.equal(JSON.parse(store.raw()!).version, 1);
  await reopened.restore();
  assert.equal(JSON.parse(store.raw()!).version, 3);
});

test('the film selection upgrades the library to v2; a v1 file claiming it stays untouched', async () => {
  const withFilm = extractFrameStyle({ ...base, frame: 'gallery', filmName: 'private', frameDesign: { fields: ['film'] } });
  const store = sharedStorage(), library = store.open();
  const first = await library.add('기존', style), second = await library.add('필름 스타일', withFilm);
  const v2 = JSON.parse(store.raw()!);
  assert.deepEqual(v2, { version: 2, styles: [{ id: first, name: '기존', style }, { id: second, name: '필름 스타일', style: withFilm }] });
  const reopened = store.open();
  assert.deepEqual(reopened.getSnapshot().entries, v2.styles);
  await reopened.remove(second);
  assert.equal(JSON.parse(store.raw()!).version, 1);
  const mismatched = JSON.stringify({ ...v2, version: 1 });
  store.inject(mismatched);
  assert.equal(reopened.getSnapshot().canWrite, false);
  await assert.rejects(reopened.remove(second), /데이터는 보존/);
  assert.equal(store.raw(), mismatched);
});

test('delete undo merges the latest list and preserves its one slot across a failed restore', async () => {
  const store = sharedStorage(), a = store.open(), b = store.open();
  const first = await a.add('첫 스타일', style), second = await a.add('둘째 스타일', style);
  await a.remove(first);
  await a.remove(second);
  const conflict = await b.add('둘째 스타일', { ...style, frameWidth: 3 });
  await assert.rejects(a.restore(), /같은 이름/);
  assert.equal(a.getSnapshot().deletedName, '둘째 스타일');
  await b.remove(conflict);
  const other = await b.add('다른 창에서 추가', style);
  await b.replace(other, { ...style, frameWidth: 10 });
  assert.equal(await a.restore(), second);
  assert.equal(a.getSnapshot().deletedName, undefined);
  assert.deepEqual(a.getSnapshot().entries.map(entry => [entry.id, entry.style.frameWidth]), [[other, 10], [second, 6]]);
  await assert.rejects(a.restore(), /복구할 스타일이 없습니다/);
});

test('the 20 entry limit and id conflicts are checked against the newest list at restore', async () => {
  const store = sharedStorage(), a = store.open(), b = store.open();
  const deleted = await a.add('되돌릴 스타일', style);
  await a.remove(deleted);
  const first = await b.add('기존 스타일', style);
  const encoded = JSON.parse(store.raw()!);
  encoded.styles[0].id = deleted;
  store.inject(JSON.stringify(encoded));
  await assert.rejects(a.restore(), /같은 식별자/);
  assert.equal(a.getSnapshot().deletedName, '되돌릴 스타일');
  encoded.styles[0].id = first;
  store.inject(JSON.stringify(encoded));
  for (let i = 1; i < STYLE_LIMIT; i++) await b.add(`스타일 ${i}`, style);
  const raw = store.raw();
  await assert.rejects(a.add('한도 초과', style), /최대 20개/);
  await assert.rejects(a.restore(), /최대 20개/);
  assert.equal(store.raw(), raw);
  await b.remove(first);
  assert.equal(await a.restore(), deleted);
});

test('quota, storage access and unavailable locks report failure while keeping data intact', async () => {
  const store = sharedStorage(), library = store.open();
  const id = await library.add('보존', style);
  const raw = store.raw();
  store.failQuota();
  await assert.rejects(library.replace(id, { ...style, frameWidth: 2 }), /저장 공간이 부족/);
  await assert.rejects(library.remove(id), /저장 공간이 부족/);
  assert.equal(library.getSnapshot().deletedName, undefined);
  const noLocks = store.open(false);
  assert.equal(noLocks.getSnapshot().entries.length, 1);
  assert.equal(noLocks.getSnapshot().canWrite, false);
  await assert.rejects(noLocks.add('잠금 없음', style), /영구 저장할 수 없습니다/);
  store.denyLock();
  await assert.rejects(library.add('잠금 오류', style), /저장을 시작할 수 없습니다/);
  const unreadable = sharedStorage(raw);
  const blocked = unreadable.open();
  unreadable.denyRead();
  assert.match(blocked.getSnapshot().error!, /접근할 수 없습니다/);
  await assert.rejects(blocked.remove(id), /접근할 수 없습니다/);
  assert.equal(store.raw(), raw);
  assert.equal(unreadable.raw(), raw);
});

test('v25 saves output and entered roll information without per-photo text, exposure or a link to a preset', async () => {
  const original: DesignFrameSettings = { ...base, frame: 'split-signature', caption: 'TOKYO', filmName: '500T',
    frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#000000' },
    frameDesign: { logo: 'nikon', author: 'y_stone02', fields: ['camera', 'lens', 'film'],
      metadataOverrides: { camera: 'Nikon F5', lens: '24-85mm', iso: 500, date: '2026-11-28', shutter: .008 } } };
  const full = extractRollStyle(original);
  const store = sharedStorage(), library = store.open();
  await library.add('기존', style);
  const id = await library.add('화이트 바', full);
  const data = JSON.parse(store.raw()!);
  assert.equal(data.version, 25);
  assert.deepEqual(data.styles[0].style, style);
  assert.deepEqual(full.roll, { output: original.frameOutput, values: { camera: 'Nikon F5', lens: '24-85mm', filmName: '500T', author: 'y_stone02' } });
  assert.ok(!store.raw()!.includes('TOKYO'));
  assert.equal(sharedStorage(JSON.stringify({ ...data, version: 24 })).open().getSnapshot().canWrite, false);
  const reopened = store.open();
  const saved = reopened.getSnapshot().entries[1].style;
  const other: DesignFrameSettings = { ...base, caption: '서울', filmName: 'old',
    frameDesign: { positionX: .3, author: '다른 작가', metadataOverrides: { camera: 'old', iso: 80, date: '2026-01-02' } } };
  const patch = frameStylePatch(saved, other);
  assert.equal('caption' in patch || 'roll' in patch || 'frameOutputColors' in patch, false);
  assert.deepEqual(patch.frameOutput, original.frameOutput);
  assert.notEqual(patch.frameOutput, saved.roll!.output);
  assert.equal(patch.frameDesign!.positionX, .3);
  assert.equal(patch.frameDesign!.logo, 'nikon');
  assert.equal(patch.filmName, '500T');
  assert.equal(patch.frameDesign!.author, 'y_stone02');
  assert.deepEqual(patch.frameDesign!.metadataOverrides, { camera: 'Nikon F5', lens: '24-85mm', iso: 80, date: '2026-01-02' });
  const applied = { ...other, ...patch };
  assert.equal(applied.caption, '서울');
  await reopened.remove(id);
  assert.equal(await reopened.restore(), id);
  assert.deepEqual(reopened.getSnapshot().entries[1].style, saved);
  await reopened.replace(id, extractFrameStyle(original));
  assert.equal(reopened.getSnapshot().entries[1].style.roll, undefined);
  assert.equal('frameOutput' in frameStylePatch(style, applied), false);
});

test('automatic size clears a prior ratio, blank fields keep each destination value and legacy basic visibility is reusable', () => {
  const other = { ...base, caption: '', filmName: '기존 필름', frameOutput: { mode: 'ratio' as const, width: 4, height: 5, color: '#000000' },
    frameDesign: { author: '작가', metadataOverrides: { camera: 'old', lens: '40mm', time: '01:02' } } };
  const preset = extractRollStyle({ ...base, filmName: ' ', frameDesign: { basicCapture: true, fields: ['camera', 'lens'],
    cameraLabel: 'MZ-7', author: '', metadataOverrides: { lens: '' } } });
  assert.deepEqual(preset.roll, { values: { camera: 'MZ-7' }, output: null, basicFields: ['camera', 'lens'] });
  const next = { ...other, ...frameStylePatch(preset, other) };
  assert.equal(next.caption, '');
  assert.equal(next.frameOutput, undefined);
  assert.equal(next.filmName, '기존 필름');
  assert.equal(next.frameDesign?.author, '작가');
  assert.deepEqual(next.frameDesign?.fields, ['camera', 'lens']);
  assert.deepEqual(next.frameDesign?.metadataOverrides, { camera: 'MZ-7', lens: '40mm', time: '01:02' });
  const print = { mode: 'print' as const, widthMm: 110, heightMm: 150, dpi: 300, borderColor: '#336699' };
  assert.deepEqual(frameStylePatch(extractRollStyle({ ...base, frameOutput: print }), next).frameOutput, print);
});

test('v25 rejects malformed output, unsupported private fields and implicit clearing without overwriting the list', async () => {
  const full = extractRollStyle({ ...base, frame: 'gallery' });
  const roll = full.roll!;
  for (const invalid of [null, {}, { ...roll, output: { mode: 'matte', width: 1, height: 1 } },
    { ...roll, output: { mode: 'ratio', width: 4, height: 0 } }, { ...roll, caption: 'secret' },
    ...[{ camera: '' }, { author: ' ' }, { lens: 'a\nb' }, { filmName: 42 }, { iso: 200 }, { caption: 'secret' },
      { get camera() { throw Error('must not read accessor'); } }].map(values => ({ ...roll, values }))]) {
    assert.equal(validFrameStyle({ ...full, roll: invalid }), false);
  }
  assert.equal(validFrameStyle({ ...full, frameOutputColors: { color: '#000000' } }), false);
  const store = sharedStorage(), lib = store.open();
  const id = await lib.add('원래 스타일', style), before = store.raw();
  store.failQuota();
  await assert.rejects(lib.replace(id, full), /공간/);
  assert.equal(store.raw(), before);
});
