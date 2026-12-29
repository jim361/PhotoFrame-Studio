import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeFrame16 } from '../src/frame16Encoding.ts';
import { renderEncodedFrame16 } from '../src/frame16Export.ts';
import { frame16SrgbProfile } from '../src/frame16Profile.ts';
import type { Frame16BufferObserver } from '../src/frame16Resources.ts';
import { installCanvas } from './fixtures/frame16Canvas.mjs';

type Event = Parameters<Frame16BufferObserver>;
const width = 8, height = 4;
const samples = Uint16Array.from({ length: width * height * 3 }, (_, i) => 513 * i + 3);
const fixture = await encodeFrame16({ width, height, samples }, 'frame-png16');
const bytes = new Uint8Array(await fixture.arrayBuffer());
const encoded = () => ({ width, height, buffer: bytes.slice().buffer });
const produce = async () => encoded();
const frame = { frame: 'white', frameWidth: 25, caption: '' } as const;
const options = { format: 'frame-png16' } as const;
const producerEvents: Event[] = [['producer', 'start', 0], ['producer', 'end', 0]];
const encodedIn: Event = ['encoded', 'acquire', bytes.byteLength], encodedOut: Event = ['encoded', 'release', bytes.byteLength];
const iccEvents: Event[] = [
  ['inflate-icc', 'acquire', frame16SrgbProfile.byteLength], ['inflate-icc', 'release', frame16SrgbProfile.byteLength],
];
const rawBytes = (width * 6 + 1) * height;
const rawIn: Event = ['inflate-raw', 'acquire', rawBytes], rawOut: Event = ['inflate-raw', 'release', rawBytes];
const samplesIn: Event = ['decoded-samples', 'acquire', samples.byteLength];
const samplesOut: Event = ['decoded-samples', 'release', samples.byteLength];
const decodeStart = [...producerEvents, encodedIn, ...iccEvents, rawIn, samplesIn];
const successEvents = [...decodeStart, rawOut, ['decoded-samples', 'transfer', samples.byteLength], encodedOut, samplesOut];

function throwingObserver(events: Event[], onEvent?: (event: Event) => void): Frame16BufferObserver {
  return (...event) => {
    events.push(event);
    onEvent?.(event);
    throw new Error('observer failure');
  };
}

test('primitive lifetime events and a throwing observer preserve the PNG result', async () => {
  installCanvas();
  const events: Event[] = [];
  const plain = await renderEncodedFrame16(produce, frame, undefined, options);
  const observed = await renderEncodedFrame16(produce, frame, undefined, options, undefined, throwingObserver(events));
  const { blob: plainBlob, ...plainResult } = plain, { blob, ...observedResult } = observed;
  assert.deepEqual(observedResult, plainResult);
  assert.equal(blob.type, 'image/png');
  assert.deepEqual(await blob.arrayBuffer(), await plainBlob.arrayBuffer());
  assert.deepEqual(events, successEvents);
});

test('producer rejection preserves the original error through cancellation and observer exceptions', async () => {
  const controller = new AbortController(), error = new Error('producer failure'), events: Event[] = [];
  await assert.rejects(renderEncodedFrame16(async () => {
    controller.abort(new Error('abort'));
    throw error;
  }, frame, undefined, options, controller.signal, throwingObserver(events)), reason => reason === error);
  assert.deepEqual(events, producerEvents);
});

test('producer completion after cancellation accounts for its late buffer and preserves the abort reason', async () => {
  const controller = new AbortController(), error = new Error('late result cancelled'), events: Event[] = [];
  let finish!: (value: ReturnType<typeof encoded>) => void;
  const result = new Promise<ReturnType<typeof encoded>>(resolve => { finish = resolve; });
  const pending = renderEncodedFrame16(() => result, frame, undefined, options, controller.signal, throwingObserver(events));
  const rejected = assert.rejects(pending, reason => reason === error);
  controller.abort(error);
  finish(encoded());
  await rejected;
  assert.deepEqual(events, [...producerEvents, encodedIn, encodedOut]);
});

test('cancellation after sample allocation releases decoder buffers without a transfer', async () => {
  const controller = new AbortController(), error = new Error('sample allocation cancelled'), events: Event[] = [];
  await assert.rejects(renderEncodedFrame16(produce, frame, undefined, options, controller.signal,
    throwingObserver(events, ([label, boundary]) => {
      if (label === 'decoded-samples' && boundary === 'acquire') controller.abort(error);
    })), reason => reason === error);
  assert.deepEqual(events, [...decodeStart, samplesOut, rawOut, encodedOut]);
});

test('reported-size mismatch preserves the error and releases transferred samples and encoded bytes', async () => {
  const events: Event[] = [];
  await assert.rejects(renderEncodedFrame16(async () => ({ ...encoded(), width: width + 1 }), frame, undefined, options,
    undefined, throwingObserver(events)), /보고 크기와 PNG 크기/);
  assert.deepEqual(events, successEvents);
});
