import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { registerPortableLuts } from '../src/externalLut.ts';
import { writeWorkspaceFile } from '../src/workspaceDocument.ts';
import type { WorkspaceSnapshot } from '../src/workspaceDocument.ts';
import type { FooterLayout } from '../src/frame-ui/settings';
import { readPortableWorkspace, writeWorkspacePng } from '../src/workspacePng.ts';

const cover = new Blob([readFileSync(new URL('./fixtures/base.png', import.meta.url))], { type: 'image/png' });
const original = new Blob([readFileSync(new URL('./fixtures/base.jpg', import.meta.url))], { type: 'image/jpeg' });
const MiB = 1024 * 1024, partBytes = 4 * MiB, fourGiB = 4096 * MiB;

function pngChunk(tag: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(tag, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function layout(version: 1 | 2, documentSize: bigint, manifestSize = 2) {
  const bytes = Buffer.alloc(version === 1 ? 8 : 12);
  if (version === 1) bytes.writeUInt32BE(Number(documentSize));
  else bytes.writeBigUInt64BE(documentSize);
  bytes.writeUInt32BE(manifestSize, bytes.length - 4);
  return bytes;
}

function footer(version: 1 | 2, count: number, size: bigint, hash: Buffer) {
  const data = Buffer.alloc(version === 1 ? 44 : 48);
  data.writeUInt32BE(version);
  data.writeUInt32BE(count, 4);
  if (version === 1) data.writeUInt32BE(Number(size), 8);
  else data.writeBigUInt64BE(size, 8);
  hash.copy(data, data.length - 32);
  return data;
}

function demoWorkspace(entries: { file: File; sha256: string }[]): WorkspaceSnapshot {
  return { format: 'photoframe-workspace', version: 11, selectedId: 'photo-1',
    photos: entries.map(({ file, sha256 }, i) => ({ id: `photo-${i + 1}`, name: 'demo.jpg', width: 640, height: 480,
      engine: 'lightcraft', demoId: 'mountains', edit: { frame: 'white', frameWidth: 6, caption: '', native: initialNativeSettings(),
        cubeLook: { name: file.name, sha256, strength: 100 } } })) };
}

test('36 selected and unselected photos survive backup together, while the plain cover has no workspace', async () => {
  const snapshot: WorkspaceSnapshot = { format: 'photoframe-workspace', version: 11, selectedId: 'shot-4',
    photos: Array.from({ length: 36 }, (_, i) => ({ id: 'shot-' + i, name: i + '.jpg', engine: 'lightcraft',
      width: 640, height: 480, assetKey: 'work-' + i, original: { assetKey: 'raw-' + i, width: 640, height: 480 },
      edit: { frame: 'white', frameWidth: i < 12 ? 12 : 6, caption: 'spot ' + i, native: initialNativeSettings() } })) };
  const assets = new Map<string, Blob>();
  for (let i = 0; i < 36; i++) { assets.set('work-' + i, cover); assets.set('raw-' + i, original); }
  const progress: number[] = [];
  const backup = await writeWorkspacePng(cover, await writeWorkspaceFile(snapshot, assets), snapshot, n => progress.push(n));
  assert.equal(progress.at(-1), 100);
  const restored = await readPortableWorkspace(backup);
  assert.deepEqual(restored.document.snapshot, snapshot);
  assert.equal(restored.document.assets.size, 72);
  await assert.rejects(readPortableWorkspace(cover), /편집 정보가 없습니다/);
});

test('editable PNG preserves its visible image, photo order, selection, byte assets and embedded external LUT', async () => {
  const file = new File(['LUT_3D_SIZE 65\n', '0.000 0.000 0.000\n'.repeat(65 ** 3)], 'portable-fixture.cube');
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())).toString('hex');
  const ref = { name: file.name, sha256: hash, strength: 67 };
  const snapshot: WorkspaceSnapshot = { format: 'photoframe-workspace', version: 11, selectedId: 'second',
    photos: ['first', 'second'].map(id => ({ id, name: id + '.jpg', width: 640, height: 480, engine: 'lightcraft',
      assetKey: 'working', original: { assetKey: 'original', width: 640, height: 480 },
      edit: { frame: 'white', frameWidth: 6, caption: id, native: initialNativeSettings(), cubeLook: ref },
    })) };
  const assets = new Map([['working', cover], ['original', original]]);
  const legacy = await writeWorkspaceFile(snapshot, assets);
  const readLegacy = await readPortableWorkspace(legacy);
  assert.deepEqual(readLegacy.document.snapshot, snapshot);
  assert.equal(readLegacy.luts.length, 0);

  await assert.rejects(writeWorkspacePng(cover, legacy, snapshot), /LUT/);
  registerPortableLuts([{ sha256: hash, file }]);
  const project = await writeWorkspacePng(cover, legacy, snapshot);
  assert.equal(project.type, 'image/png');
  const restored = await readPortableWorkspace(project);
  assert.deepEqual(restored.document.snapshot, snapshot);
  for (const [key, input] of assets) {
    assert.deepEqual(await restored.document.assets.get(key)!.arrayBuffer(), await input.arrayBuffer());
  }
  assert.equal(restored.luts.length, 1);
  assert.deepEqual(await restored.luts[0].file.arrayBuffer(), await file.arrayBuffer());

  const originalPng = Buffer.from(await cover.arrayBuffer());
  const projectPng = Buffer.from(await project.arrayBuffer());
  const chunks: Buffer[] = [projectPng.subarray(0, 8)];
  let split = 0, corruption = 0;
  for (let offset = 8; offset < projectPng.length;) {
    const length = projectPng.readUInt32BE(offset) + 12, tag = projectPng.toString('ascii', offset + 4, offset + 8);
    if (tag === 'pfWS') {
      if (!split) assert.deepEqual(projectPng.subarray(offset + 12, offset + 20), layout(1, BigInt(legacy.size),
        Buffer.byteLength(JSON.stringify([{ name: ref.name, sha256: hash, bytes: file.size }]))));
      split++; corruption = offset + 12;
    } else if (tag === 'pfWH') {
      assert.equal(length, 56);
      assert.equal(projectPng.readUInt32BE(offset + 8), 1);
    } else chunks.push(projectPng.subarray(offset, offset + length));
    offset += length;
  }
  assert.equal(split, 2);
  assert.deepEqual(Buffer.concat(chunks), originalPng);
  projectPng[corruption] ^= 1;
  await assert.rejects(readPortableWorkspace(new Blob([projectPng])), /손상/);
  await assert.rejects(readPortableWorkspace(cover), /편집 정보가 없습니다/);
});

test('independent v1 and v2 files restore and reject corrupted sizes, order, CRCs and hashes', async () => {
  const snapshot = { ...demoWorkspace([]), selectedId: null };
  const legacy = Buffer.from(await (await writeWorkspaceFile(snapshot, new Map())).arrayBuffer());
  const maxU64 = (1n << 64n) - 1n;
  for (const version of [1, 2] as const) {
    const payload = Buffer.concat([layout(version, BigInt(legacy.length)), Buffer.from('[]'), legacy]);
    const partData = Buffer.concat([Buffer.alloc(4), payload]);
    const part = pngChunk('pfWS', partData);
    const hash = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest();
    const manifest = footer(version, 1, BigInt(payload.length), hash);
    const project = (...work: Buffer[]) => new Blob([cover.slice(0, -12), ...work, cover.slice(-12)]);
    const goodFooter = pngChunk('pfWH', manifest);
    const restored = await readPortableWorkspace(project(part, goodFooter));
    assert.deepEqual(restored.document.snapshot, snapshot);

    const wrongVersion = Buffer.from(manifest);
    wrongVersion.writeUInt32BE(version === 1 ? 2 : 1);
    const wrongIndex = Buffer.from(partData);
    wrongIndex.writeUInt32BE(1);
    const wrongCrc = Buffer.from(part);
    wrongCrc[wrongCrc.length - 1] ^= 1;
    const invalid = [
      project(part, pngChunk('pfWH', wrongVersion)),
      project(part, pngChunk('pfWH', footer(version, 2, BigInt(payload.length), hash))),
      project(part, pngChunk('pfWH', footer(version, 1, BigInt(payload.length + 1), hash))),
      project(part, pngChunk('pfWH', footer(version, 1, BigInt(payload.length), Buffer.alloc(32)))),
      project(pngChunk('pfWS', wrongIndex), goodFooter), project(wrongCrc, goodFooter),
      project(part, part, goodFooter), project(part, goodFooter, goodFooter),
      project(goodFooter, part), project(part),
    ];
    if (version === 2) {
      for (const badSize of [BigInt(payload.length) + (1n << 32n), maxU64]) {
        invalid.push(project(part, pngChunk('pfWH', footer(2, 1, badSize, hash))));
      }
      for (const badSize of [BigInt(legacy.length) + (1n << 32n), maxU64]) {
        const data = Buffer.concat([Buffer.alloc(4), layout(2, badSize), Buffer.from('[]'), legacy]);
        const root = createHash('sha256').update(createHash('sha256').update(data.subarray(4)).digest()).digest();
        invalid.push(project(pngChunk('pfWS', data), pngChunk('pfWH', footer(2, 1, BigInt(payload.length), root))));
      }
    }
    for (const damaged of invalid) await assert.rejects(readPortableWorkspace(damaged), /손상/);
  }
});

test('the writer switches to v2 when even the v1 layout would cross uint32', async t => {
  const block = new Blob([new Uint8Array(partBytes)]);
  const snapshot = { ...demoWorkspace([]), selectedId: null };
  const probe = new Error('first payload part inspected');
  const arrayBuffer = Blob.prototype.arrayBuffer;
  const prefixes: Buffer[] = [];
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    if (this.size !== partBytes) return arrayBuffer.call(this);
    prefixes.push(Buffer.from(await arrayBuffer.call(this.slice(0, 12))));
    throw probe;
  });
  // Reuse a single backing block. The probe reads the actual prefix and stops before bulk hashing.
  for (const [size, version] of [[fourGiB - 11, 1], [fourGiB - 10, 2], [fourGiB - 9, 2],
    [fourGiB - 1, 2], [fourGiB, 2], [fourGiB + 1, 2]] as const) {
    const legacy = new Blob([...Array<Blob>(Math.floor(size / partBytes)).fill(block), block.slice(0, size % partBytes)]);
    assert.equal(legacy.size, size);
    await assert.rejects(writeWorkspacePng(cover, legacy, snapshot), error => error === probe);
    assert.deepEqual(prefixes.pop()?.subarray(0, version === 1 ? 8 : 12), layout(version, BigInt(size)));
  }
});

test('the reader validates 4 GiB payload boundaries and the 1121-part limit before bulk hashing', async () => {
  const image = Buffer.from(await cover.arrayBuffer());
  const probe = new Error('well-formed envelope reached the first CRC check');
  const project = (size: number, docSize: number, reportedSize = size) => {
    const count = Math.ceil(size / partBytes);
    const segments = [{ offset: 0, bytes: image.subarray(0, -12) }];
    let offset = image.length - 12;
    for (let index = 0; index < count; index++) {
      const bytes = Math.min(partBytes, size - index * partBytes);
      const prefix = Buffer.alloc(index === 0 ? 24 : 12);
      prefix.writeUInt32BE(bytes + 4);
      prefix.write('pfWS', 4);
      prefix.writeUInt32BE(index, 8);
      if (index === 0) layout(2, BigInt(docSize)).copy(prefix, 12);
      segments.push({ offset, bytes: prefix });
      offset += bytes + 16;
    }
    const trailer = Buffer.concat([pngChunk('pfWH', footer(2, count, BigInt(reportedSize), Buffer.alloc(32))), image.subarray(-12)]);
    segments.push({ offset, bytes: trailer });
    // Model large offsets without asking Node's Blob implementation to slice past uint32.
    return { size: offset + trailer.length, slice(start: number, end: number) {
      if (end - start === partBytes + 12) return { arrayBuffer: async () => { throw probe; } };
      const segment = segments.find(({ offset, bytes }) => start >= offset && end <= offset + bytes.length);
      assert.ok(segment, `unexpected fixture read at ${start}..${end}`);
      return new Blob([segment.bytes.subarray(start - segment.offset, end - segment.offset)]);
    } } as Blob;
  };
  for (const size of [fourGiB - 1, fourGiB, fourGiB + 1]) {
    await assert.rejects(readPortableWorkspace(project(size, size - 14)), error => error === probe);
    await assert.rejects(readPortableWorkspace(project(size, size - 14, size - 1)), /손상/);
  }
  const maxDocument = fourGiB + MiB + 12;
  const maxLayout = 14 + maxDocument + 384 * MiB;
  assert.equal(Math.ceil(maxLayout / partBytes), 1121);
  await assert.rejects(readPortableWorkspace(project(maxLayout, maxDocument)), error => error === probe);
  await assert.rejects(readPortableWorkspace(project(maxLayout, maxDocument + 1)), /손상/);
  await assert.rejects(readPortableWorkspace(project(1121 * partBytes + 1, maxDocument)), /손상/);
});

test('a workspace PNG round trips 48 photos with 48 unique LUT digests and rejects a 49th photo', async () => {
  const entries = Array.from({ length: 49 }, (_, i) => {
    const cube = `LUT_3D_SIZE 2\n${i / 48} 0 0\n${'0 0 0\n'.repeat(7)}`;
    return { sha256: createHash('sha256').update(cube).digest('hex'), file: new File([cube], `48-boundary-${i}.cube`) };
  });
  const snapshot = demoWorkspace(entries.slice(0, 48));
  const legacy = await writeWorkspaceFile(snapshot, new Map());
  registerPortableLuts(entries);
  const restored = await readPortableWorkspace(await writeWorkspacePng(cover, legacy, snapshot));
  assert.deepEqual(restored.document.snapshot, snapshot);
  assert.deepEqual(restored.luts.map(({ sha256 }) => sha256), entries.slice(0, 48).map(({ sha256 }) => sha256));
  await assert.rejects(writeWorkspacePng(cover, legacy, demoWorkspace(entries)), /48장/);
});

for (const version of [24, 26] as const) test(`editable PNG v${version} preserves frame data and original photo bytes`, async () => {
  const point = { x: 0, y: 1 };
  const snapshot: WorkspaceSnapshot = { format: 'photoframe-workspace', version, selectedId: 'one', photos: [{
    id: 'one', name: 'demo.jpg', width: 1, height: 1, engine: 'lightcraft', assetKey: 'working',
    original: { assetKey: 'original', width: 1, height: 1 },
    edit: { frame: version === 26 ? 'magazine' : 'instant', frameWidth: 6, caption: '문구', native: initialNativeSettings(),
      frameDesign: { moveGroups: { instant: [], white: ['film'], gallery: ['author', 'logo'] },
        decorationPositions: { author: point, camera: point, film: point, logo: { ...point, keepReserve: true } },
        slotPositions: { camera: { ...point, keepRowSize: true }, filmName: point },
        ...(version === 26 && { regionPositions: { magazine: { caption: point }, white: { logo: point } } }) } },
  }] };
  const assets = new Map([['working', cover], ['original', original]]);
  const document = await writeWorkspaceFile(snapshot, assets);
  const png = await writeWorkspacePng(cover, document, snapshot);
  const restored = (await readPortableWorkspace(png)).document;
  assert.deepEqual(restored.snapshot, snapshot);
  for (const [key, blob] of assets) assert.deepEqual(await restored.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
});

test('portable workspace PNG preserves v15 to v18 frame data and rejects downgraded payloads', async () => {
  const layouts: Record<15 | 16 | 17, FooterLayout> = {
    15: {}, 16: { base: 'template', styles: { caption: { size: 125 } } },
    17: { cameraFilmLinked: true, positions: { camera: { x: 0, y: 1 }, film: { x: 1, y: 0 }, captureDetails: { x: .5, y: .6 } } },
  };
  for (const version of [15, 16, 17, 18] as const) {
    const snapshot: WorkspaceSnapshot = { format: 'photoframe-workspace', version, selectedId: 'one', photos: ['one', 'two'].map(id => ({
      id, name: 'demo.jpg', width: 640, height: 480, engine: 'lightcraft', demoId: 'mountains',
      edit: { frame: 'split-signature', frameWidth: 6, caption: '', native: initialNativeSettings(),
        frameDesign: id === 'one' ? { footerLayout: version === 18 ? layouts[17] : layouts[version],
          ...(version === 18 ? { roundedCorners: true } : {}) } : { footerLayout: {} } },
    })) };

    const document = await writeWorkspaceFile(snapshot, new Map());
    const png = await writeWorkspacePng(cover, document, snapshot);
    assert.deepEqual((await readPortableWorkspace(png)).document.snapshot, snapshot);
    for (let older = 15; older < version; older++) {
      const raw = Buffer.from(await document.arrayBuffer());
      const marker = `"version":${version}`;
      const offset = raw.indexOf(marker);
      assert.ok(offset >= 12);
      raw.write(`"version":${older}`, offset, marker.length, 'ascii');
      const downgraded = new Blob([raw]);
      await assert.rejects(readPortableWorkspace(downgraded), /작업 데이터/);
      await assert.rejects(readPortableWorkspace(await writeWorkspacePng(cover, downgraded, snapshot)), /작업 데이터/);
    }
  }
});

test('the workspace PNG writer and reader enforce the independent 384 MiB LUT budget', async () => {
  const padding = Buffer.alloc(32 * MiB - 1), shared = new Blob([padding]);
  const commonHash = createHash('sha256').update(padding);
  const entries = Array.from({ length: 13 }, (_, i) => {
    const byte = Uint8Array.of(i), large = i < 12;
    const sha256 = (large ? commonHash.copy() : createHash('sha256')).update(byte).digest('hex');
    return { sha256, file: new File(large ? [shared, byte] : [byte], `lut-budget-${i}.cube`) };
  });
  const snapshot = demoWorkspace(entries), legacy = await writeWorkspaceFile(snapshot, new Map());
  registerPortableLuts(entries);
  await assert.rejects(writeWorkspacePng(cover, legacy, snapshot), /384MiB/);

  // Encode the over-budget payload independently with valid part CRCs and hashes.
  const manifest = Buffer.from(JSON.stringify(entries.map(({ file, sha256 }) => ({ name: file.name, sha256, bytes: file.size }))));
  const layout = Buffer.alloc(8);
  layout.writeUInt32BE(legacy.size);
  layout.writeUInt32BE(manifest.length, 4);
  const payload = new Blob([layout, manifest, legacy, ...entries.map(({ file }) => file)]);
  const png = [cover.slice(0, -12)], hashes = createHash('sha256');
  const count = Math.ceil(payload.size / partBytes);
  for (let index = 0; index < count; index++) {
    const piece = payload.slice(index * partBytes, (index + 1) * partBytes);
    const bytes = new Uint8Array(await piece.arrayBuffer());
    hashes.update(createHash('sha256').update(bytes).digest());
    const header = Buffer.alloc(12), crc = Buffer.alloc(4);
    header.writeUInt32BE(bytes.length + 4);
    header.write('pfWS', 4);
    header.writeUInt32BE(index, 8);
    crc.writeUInt32BE(crc32(bytes, crc32(header.subarray(4))));
    png.push(new Blob([header, piece, crc]));
  }
  const trailer = pngChunk('pfWH', footer(1, count, BigInt(payload.size), hashes.digest()));
  await assert.rejects(readPortableWorkspace(new Blob([...png, trailer, cover.slice(-12)])), /384MiB/);
});

test('최대 길이의 한글 LUT 이름 48개를 작업 PNG에서 그대로 복원한다', async () => {
  const entries = Array.from({ length: 48 }, (_, i) => {
    const cube = 'LUT_3D_SIZE 2\n' + i / 48 + ' 0 0\n' + '0 0 0\n'.repeat(7);
    const name = '한'.repeat(248) + String(i).padStart(2, '0') + '.cube';
    return { sha256: createHash('sha256').update(cube).digest('hex'), file: new File([cube], name) };
  });
  registerPortableLuts(entries);
  const snapshot = demoWorkspace(entries);
  const portable = await writeWorkspacePng(cover, await writeWorkspaceFile(snapshot, new Map()), snapshot);
  const restored = await readPortableWorkspace(portable);
  assert.deepEqual(restored.luts.map(entry => entry.file.name), entries.map(entry => entry.file.name));
  assert.deepEqual(restored.document.snapshot, snapshot);
});

test('대표 이미지의 크기 제한과 입력 PNG 손상을 구분한다', async () => {
  await assert.rejects(writeWorkspacePng(new Blob(), original, demoWorkspace([])), /대표 이미지.*20MiB/);
  await assert.rejects(readPortableWorkspace(cover.slice(0, 22)), /손상/);
});
