import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePhotoEncoding } from '../src/photoEncoding.ts';
import type { PhotoEncodingOptions } from '../src/photoEncoding.ts';

test('encoding options preserve explicit sizing and JPEG quality without mutating callers', () => {
  for (const format of ['jpeg', 'png16', 'tiff16'] as const) {
    assert.deepEqual(validatePhotoEncoding({ format }), { format });
    for (const maxEdge of [1, 2048, 4096, 8192]) {
      const options = Object.freeze({ format, maxEdge });
      assert.deepEqual(validatePhotoEncoding(options), options);
      assert.notEqual(validatePhotoEncoding(options), options);
    }
  }
  for (const quality of [1, 50, 95, 100]) assert.deepEqual(validatePhotoEncoding({ format: 'jpeg', quality }), { format: 'jpeg', quality });
});

test('strict options reject unsupported keys, format, non-finite, null, strings and ranges before JSON transport', () => {
  const invalid: unknown[] = [undefined, null, [], 'jpeg', {}, new Date(), { format: 'jpg' },
    { format: 'jpeg', extra: 1 }, { format: 'jpeg', [Symbol('extra')]: true }, Object.create({ format: 'jpeg' })];
  for (const field of ['maxEdge', 'quality']) {
    for (const value of [undefined, null, '95', true, {}, [], NaN, Infinity, -Infinity, -1, 0, .5, field === 'quality' ? 101 : 8193]) {
      invalid.push({ format: 'jpeg', [field]: value });
    }
  }
  for (const format of ['png16', 'tiff16']) for (const quality of [undefined, 1, 95, null]) invalid.push({ format, quality });
  for (const options of invalid) assert.throws(() => validatePhotoEncoding(options), String(options));
  const supported: PhotoEncodingOptions = validatePhotoEncoding({ format: 'jpeg', maxEdge: 4096, quality: 95 });
  assert.equal(JSON.stringify(supported), '{"format":"jpeg","maxEdge":4096,"quality":95}');
});
