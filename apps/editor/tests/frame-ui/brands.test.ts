import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { brandCatalog, brandIds, logoId, missingLogo, replaceBrands, resolveBrand, resolveCaptureBrand } from '../../src/frame-ui/brandCatalog.ts';
import { validFrameDesign } from '../../src/frame-ui/settings.ts';

test('a fresh installation contains no manufacturer artwork and retains historical identifiers', () => {
  assert.deepEqual(brandCatalog, []);
  assert.equal(existsSync(new URL('../../src/frame-ui/brands/', import.meta.url)), false);
  for (const logo of brandIds) {
    assert.equal(validFrameDesign({ logo }), true);
    assert.ok(missingLogo(logo));
  }
});

test('local manufacturer names are stable across refresh, missing files and workspace reads', () => {
  assert.equal(logoId('NIKON'), 'nikon');
  assert.equal(logoId('OM System'), 'om-system');
  const id = logoId('새 카메라')!;
  assert.equal(id, 'local:새 카메라');
  assert.equal(logoId('새  카메라'.normalize('NFD')), id);
  replaceBrands([{ id, label: '새 카메라', url: 'mock:logo', width: 80, height: 40,
    monochrome: false, neutralMonochrome: false }]);
  try {
    assert.equal(resolveBrand('새 카메라', 'A1'), id);
    assert.equal(resolveCaptureBrand(undefined, false, '새 카메라 A1'), id);
    assert.equal(resolveCaptureBrand(undefined, false, '새 카메라 A1', []), undefined);
    assert.equal(resolveCaptureBrand(undefined, false, '새 카메라 A1', ['lens']), undefined);
    assert.equal(resolveCaptureBrand(undefined, false, '새 카메라 A1', ['camera']), id);
    assert.equal(resolveBrand('새 카메라들'), undefined);
    assert.equal(missingLogo(id), undefined);
  } finally { replaceBrands([]); }
  assert.equal(resolveBrand('새 카메라'), undefined);
  assert.equal(missingLogo(id), '새 카메라');
  for (const field of ['logo', 'whiteLogo', 'instantLogo']) {
    assert.equal(validFrameDesign({ [field]: id }), true);
    for (const bad of ['local:../test', 'local:..', 'local:', 'local:nikon', 'local:http://test', 'local:x\\y',
      'local:a\u202e', 'local:' + 'x'.repeat(65), 'file:///logo.png', 'https://test/logo.png']) {
      assert.equal(validFrameDesign({ [field]: bad }), false, bad);
    }
  }
});

test('manufacturer spelling, punctuation and case variants identify unambiguous brands', () => {
  for (const [make, model, expected] of [
    ['Canon', 'Canon EOS R6', 'canon'], ['CANON INC.', 'EOS R5', 'canon'],
    ['NIKON CORPORATION', 'NIKON Z 6_3', 'nikon'], [' Nikon ', 'Z 8', 'nikon'],
    ['SONY', 'ILCE-7M4', 'sony'], ['Sony Corporation', 'ILCE-7RM5', 'sony'],
    ['FUJIFILM', 'X-T5', 'fujifilm'], ['FUJI PHOTO FILM CO., LTD.', 'FinePix X100', 'fujifilm'],
    ['LEICA CAMERA AG', 'LEICA Q3', 'leica'], ['Leica', 'M11', 'leica'],
    ['Victor Hasselblad AB', 'X2D 100C', 'hasselblad'], ['Hasselblad', 'X1D II 50C', 'hasselblad'],
    ['SIGMA CORPORATION', 'SIGMA fp', 'sigma'], ['sigma', 'dp2 Quattro', 'sigma'],
  ]) assert.equal(resolveBrand(make, model), expected, `${make} / ${model}`);
  assert.equal(resolveBrand('Canon'), 'canon');
});

test('RICOH manufacturer preserves the actual RICOH/PENTAX model brand', () => {
  assert.equal(resolveBrand('RICOH IMAGING COMPANY, LTD.', 'GR III'), 'ricoh');
  assert.equal(resolveBrand('RICOH', 'RICOH GR IIIx'), 'ricoh');
  assert.equal(resolveBrand('RICOH IMAGING COMPANY, LTD.', 'PENTAX K-1 Mark II'), 'pentax');
  assert.equal(resolveBrand('PENTAX RICOH IMAGING CO., LTD.', 'K-3 Mark III'), 'pentax');
  assert.equal(resolveBrand('PENTAX Corporation', 'PENTAX K-1 Mark II'), 'pentax');
  for (const make of ['RICOH', 'RICOH IMAGING COMPANY, LTD.', 'PENTAX']) {
    assert.equal(resolveBrand(make), undefined);
    assert.equal(resolveBrand(make, 'UNKNOWN'), undefined);
    assert.equal(resolveBrand(make, 'GR III experimental'), undefined);
  }
});

test('Panasonic distinguishes evidenced LUMIX models from Panasonic equipment', () => {
  assert.equal(resolveBrand('Panasonic', 'DC-S5M2'), 'lumix');
  assert.equal(resolveBrand('Panasonic Corporation', 'LUMIX DC-S5M2X'), 'lumix');
  assert.equal(resolveBrand('Matsushita Electric Industrial Co., Ltd.', 'DC-S5'), 'lumix');
  assert.equal(resolveBrand('Panasonic', 'AJ-PX270'), 'panasonic');
  for (const make of ['Panasonic', 'LUMIX']) {
    assert.equal(resolveBrand(make), undefined);
    assert.equal(resolveBrand(make, 'DC-UNKNOWN'), undefined);
    assert.equal(resolveBrand(make, 'DC-S5M2-prototype'), undefined);
  }
});

test('OM Digital Solutions does not relabel older OLYMPUS models wholesale', () => {
  assert.equal(resolveBrand('OM Digital Solutions', 'OM-1'), 'om-system');
  assert.equal(resolveBrand('OM Digital Solutions Corporation', 'OM-1MarkII'), 'om-system');
  assert.equal(resolveBrand('OM SYSTEM', 'OM SYSTEM OM-5'), 'om-system');
  assert.equal(resolveBrand('OM Digital Solutions', 'E-M1MarkIII'), 'olympus');
  assert.equal(resolveBrand('OLYMPUS IMAGING CORP.', 'E-M5MarkIII'), 'olympus');
  assert.equal(resolveBrand('OLYMPUS CORPORATION', 'OLYMPUS E-M1X'), 'olympus');
  for (const make of ['OLYMPUS', 'OM Digital Solutions', 'OM SYSTEM']) {
    assert.equal(resolveBrand(make), undefined);
    assert.equal(resolveBrand(make, 'UNKNOWN'), undefined);
    assert.equal(resolveBrand(make, 'OM-1 Mark III'), undefined);
  }
});

test('missing, unrelated or partial manufacturer strings never guess a brand', () => {
  for (const make of [undefined, '', ' ', 'Unknown', 'Canonic', 'Not Sony', 'SIGMA lens on Canon', 'RICOH-ish', 'OM']) {
    assert.equal(resolveBrand(make, 'GR III'), undefined, make);
  }
  assert.equal(resolveBrand(undefined, 'Canon EOS R6'), undefined);
  assert.equal(resolveBrand('Canon\0'), undefined);
  assert.equal(resolveBrand('Panasonic', 'PENTAX K-1 Mark II'), undefined);
});
