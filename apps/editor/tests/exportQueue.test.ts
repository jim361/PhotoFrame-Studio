import test from 'node:test';
import assert from 'node:assert/strict';
import { createExportJobs, executeExportQueue, exportCancelled, validateExportSettings } from '../src/exportQueue.ts';
import * as queue from '../src/exportQueue.ts';
import { initialEdit } from '../src/editor.ts';
import { checkRetry, trackRetry } from '../src/useExportRetry.ts';
import type { Photo } from '../src/editor';
import type { ExportJob, ExportSettings } from '../src/exportQueue';

const settings: ExportSettings = { format: 'frame-png', maxEdge: 2048, quality: 95 };
const photo = (id: string, name = id): Photo => ({ id, name, src: `blob:${id}`, width: 1, height: 1, edit: { caption: '처음 문구', frame: 'white', frameWidth: 6 } as Photo['edit'] } as Photo);
const result = (job: ExportJob) => ({ name: job.filename, width: 1, height: 1, bytes: 128 });

test('a saved frame can exceed the input limits even when it compresses well', () => {
  const source = { name: 'photo.png', width: 10000, height: 6400, bytes: 128 * 1024 ** 2 };
  assert.equal(queue.exceedsImportLimits(source), false);
  assert.equal(queue.exceedsImportLimits({ ...source, bytes: source.bytes + 1 }), true);
  assert.equal(queue.exceedsImportLimits({ ...source, width: 10768, height: 7168, bytes: 1000 }), true);
  assert.equal(queue.exceedsImportLimits({ ...source, width: 12289, height: 2000 }), true);
  assert.equal(queue.exceedsImportLimits({ ...source, name: 'a.tif', bytes: 1000 }), true);
  assert.equal(queue.exceedsImportLimits({ name: 'b.TIFF', width: 4000, height: 3000, bytes: 20 * 1024 ** 2 }), false);
});

test('queue snapshots preserve photo edits and use stable safe filenames even for duplicate/device names', () => {
  const photos = [photo('1', 'CON.jpg'), photo('2', 'CON.jpg'), photo('3', '../한글\0:.png')];
  const jobs = createExportJobs(photos, settings);
  photos[0].edit.caption = '나중 문구';
  assert.equal(jobs[0].photo.edit.caption, '처음 문구');
  assert.equal(jobs[0].filename, '01-CON-웜 화이트.png');
  assert.equal(jobs[1].filename, '02-CON-웜 화이트.png');
  assert.doesNotMatch(jobs[2].filename, /[\x00-\x1f<>:"/\\|?*]/);
});
test('one photo exported separately uses its current frame name and keeps photo-only names stable', () => {
  const source = { ...photo('1', '여행.jpg'), engine: 'lightcraft' as const };
  const exportName = (format: ExportSettings['format']) => createExportJobs([source], { ...settings, format })[0].filename;
  assert.equal(exportName('frame-png'), '01-여행-웜 화이트.png');
  source.edit.frame = 'magazine';
  assert.equal(exportName('frame-png'), '01-여행-잡지 표지.png');
  source.edit.frame = 'none';
  assert.equal(exportName('frame-png'), '01-여행-프레임 없음.png');
  assert.equal(exportName('jpeg'), '01-여행-jpeg.jpg');
});
test('a job copies current render settings and leaves undo history with the source photo', () => {
  const source = { ...photo('1'), engine: 'canvas' as const,
    edit: { ...initialEdit, caption: '현재' }, history: { past: [{ ...initialEdit, caption: '이전' }], future: [] } };
  const [job] = createExportJobs([source], settings);
  source.edit.caption = '다음';
  assert.equal(job.photo.edit.caption, '현재');
  assert.equal(job.photo.history, undefined);
  assert.equal(source.history.past[0].caption, '이전');
});
test('input boundaries reject unsupported formats, unsafe sizes/quality, duplicate selection and implicit engine conversion', () => {
  for (const maxEdge of [0, -1, 16385, 1.2, NaN, Infinity]) assert.throws(() => validateExportSettings({ ...settings, maxEdge }));
  for (const quality of [0, 101, .5, NaN]) assert.throws(() => validateExportSettings({ ...settings, quality }));
  for (const maxEdge of [undefined, 1, 4096, 16384]) assert.deepEqual(validateExportSettings({ ...settings, maxEdge }), { ...settings, maxEdge });
  assert.throws(() => createExportJobs([], settings));
  assert.throws(() => createExportJobs([photo('1'), photo('1')], settings));
  assert.throws(() => createExportJobs([photo('1')], { ...settings, format: 'jpeg' }), /정밀/);
});
test('the export queue accepts 48 distinct photos and rejects 49', () => {
  const photos = Array.from({ length: 49 }, (_, i) => photo(`photo-${i + 1}`));
  const jobs = createExportJobs(photos.slice(0, 48), settings);
  assert.equal(jobs.length, 48);
  assert.equal(jobs.at(-1)?.filename, '48-photo-48-웜 화이트.png');
  assert.throws(() => createExportJobs(photos, settings), /1~48장/);
});
test('frame JPEG accepts mixed engines and uses jpg names without widening photo-only formats', () => {
  const photos = [Object.assign(photo('1', 'native.png'), { engine: 'lightcraft' as const }),
    Object.assign(photo('2', 'canvas.png'), { engine: 'canvas' as const })];
  for (const quality of [1, 95, 100]) {
    const jobs = createExportJobs(photos, { ...settings, format: 'frame-jpeg', quality });
    assert.deepEqual(jobs.map(job => job.filename), ['01-native-웜 화이트.jpg', '02-canvas-웜 화이트.jpg']);
  }
  for (const format of ['jpeg', 'png16', 'tiff16'] as const)
    assert.throws(() => createExportJobs(photos, { ...settings, format }), /정밀/);
  for (const quality of [0, 101, 1.5])
    assert.throws(() => createExportJobs(photos, { ...settings, format: 'frame-jpeg', quality }), /1~100/);
});
test('16-bit frame formats keep PNG/TIFF extensions, frame size boundaries and precision-only eligibility', () => {
  const precise = { ...photo('1', 'original.jpg'), engine: 'lightcraft' as const };
  const canvas = { ...photo('2'), engine: 'canvas' as const };
  for (const [format, extension] of [['frame-png16', 'png'], ['frame-tiff16', 'tif']] as const) {
    for (const maxEdge of [undefined, 1, 16384]) {
      const options = { ...settings, format, maxEdge };
      assert.deepEqual(validateExportSettings(options), options);
      assert.equal(createExportJobs([precise], options)[0].filename, `01-original-웜 화이트-16bit.${extension}`);
    }
    for (const maxEdge of [0, 1.5, 16385]) assert.throws(() => validateExportSettings({ ...settings, format, maxEdge }), /1~16384/);
    assert.equal(queue.exportPixelLimit(format), 128_000_000);
    assert.throws(() => createExportJobs([precise, canvas], { ...settings, format }), /정밀/);
    assert.equal(queue.isFrameExport(format), true);
    assert.equal(queue.isFrame16Export(format), true);
  }
  for (const format of ['frame-png', 'frame-jpeg', 'jpeg', 'png16', 'tiff16'] as const)
    assert.equal(queue.isFrame16Export(format), false);
});
test('photo-only formats use their own edge and pixel limits', () => {
  for (const format of ['jpeg', 'png16', 'tiff16'] as const) {
    assert.equal(queue.exportEdgeLimit(format), 12288);
    assert.equal(queue.exportPixelLimit(format), 64_000_000);
    assert.doesNotThrow(() => validateExportSettings({ ...settings, format, maxEdge: 12288 }));
    assert.throws(() => validateExportSettings({ ...settings, format, maxEdge: 12289 }), /1~12288/);
  }
});
test('original capture metadata is opt-in for 16-bit frames and invalid policies are rejected', () => {
  for (const format of ['frame-png16', 'frame-tiff16'] as const) {
    const options: ExportSettings = { ...settings, format };
    assert.deepEqual(validateExportSettings(options), options);
    for (const metadataPolicy of ['omit', 'original-capture'] as const) {
      const explicit = { ...options, metadataPolicy };
      assert.deepEqual(validateExportSettings(explicit), explicit);
    }
    assert.throws(() => validateExportSettings({ ...options, metadataPolicy: 'keep-all' as never }), /촬영 정보/);
  }
  for (const format of ['frame-png', 'frame-jpeg', 'jpeg', 'png16', 'tiff16'] as const) {
    const omitted: ExportSettings = { ...settings, format, metadataPolicy: 'omit' };
    assert.deepEqual(validateExportSettings(omitted), omitted);
    assert.throws(() => validateExportSettings({ ...omitted, metadataPolicy: 'original-capture' }), /16비트 프레임/);
  }
});
test('16-bit frame queue holds after a fatal error, keeps committed files on cancel and retries only unfinished jobs', async () => {
  const jobs = createExportJobs(['1', '2', '3'].map(id => ({ ...photo(id), engine: 'lightcraft' as const })),
    { ...settings, format: 'frame-tiff16', metadataPolicy: 'original-capture' });
  const first = await executeExportQueue(jobs, new AbortController().signal, async job => {
    if (job.id === '2') throw Object.assign(new Error('정리 실패'), { fatal: true });
    assert.equal(job.id, '1');
    return result(job);
  }, () => {});
  assert.deepEqual(first.map(job => job.status), ['saved', 'failed', 'held']);
  const abort = new AbortController();
  const second = await executeExportQueue(first, abort.signal, async (job, saving) => {
    assert.equal(job.id, '2'); saving(); abort.abort(); return result(job);
  }, () => {});
  assert.deepEqual(second.map(job => job.status), ['saved', 'saved', 'cancelled']);
  assert.equal(second[0], first[0]);
  const retry = await executeExportQueue(second, new AbortController().signal, async job => {
    assert.equal(job.id, '3');
    return result(job);
  }, () => {});
  assert.deepEqual(retry.map(job => job.status), ['saved', 'saved', 'saved']);
  assert.equal(retry[1], second[1]);
});
test('완료 기록은 원본 제거 뒤에도 남고 편집한 미완료만 제외하며 순서가 바뀌어도 원래 번호로 복구한다', async () => {
  const photos = ['a', 'b', 'c', 'd'].map(id => photo(id, '같은 이름.jpg'));
  const jobs = await executeExportQueue(createExportJobs(photos, settings), new AbortController().signal, async job => {
    if (job.id !== 'a') throw new Error('저장 실패');
    return { ...result(job), name: '01-같은 이름-웜 화이트 (2).png', folder: { name: '처음', round: 1 } };
  }, () => {});
  const tracked = trackRetry('one', photos, { jobs, settings, outerRatio: '' });
  assert.equal(tracked.originals.has('a'), false);
  const edited = { ...photos[1], name: '변경.jpg' };
  const now = [photos[3], edited, photos[2]];
  const retry = checkRetry(tracked, 'one', now)!;
  assert.equal(retry.data.excluded, 1);
  assert.equal(retry.data.jobs[0], jobs[0]);
  assert.equal(checkRetry(retry, 'two', now), null);
  assert.equal(checkRetry(retry, 'one', [edited]), null);
  const changed = { ...settings, format: 'frame-jpeg', maxEdge: 1024 } as const;
  assert.throws(() => createExportJobs(now, changed, retry.data.jobs), /미완료 사진/);
  assert.throws(() => createExportJobs([photos[3]], changed, retry.data.jobs), /미완료 사진/);
  const next = createExportJobs([photos[3], photos[2]], changed, retry.data.jobs);
  assert.equal(next[0], jobs[0]);
  assert.deepEqual(next.slice(1).map(job => [job.id, job.filename]), [
    ['c', '03-같은 이름-웜 화이트.jpg'], ['d', '04-같은 이름-웜 화이트.jpg'],
  ]);
  const legacy = { ...jobs[2], sequence: undefined };
  assert.equal(createExportJobs([photos[2]], changed, [legacy])[0].sequence, 3);
  assert.throws(() => createExportJobs([photos[2]], changed, [{ ...legacy, filename: '../x.png' }]), /출력 번호/);
  const abort = new AbortController();
  const stopped = await executeExportQueue(next, abort.signal, async job => {
    abort.abort();
    return { ...result(job), folder: { name: '처음', round: 2 } };
  }, () => {});
  assert.deepEqual(stopped.map(job => job.status), ['saved', 'saved', 'cancelled']);
  assert.equal(stopped[0].result?.folder?.round, 1);
  assert.equal(stopped[1].result?.folder?.round, 2);
  assert.equal(createExportJobs([photos[3]], settings, stopped)[2].filename, '04-같은 이름-웜 화이트.png');
});
test('one job at a time; an item failure continues, and retry never repeats committed outputs', async () => {
  const abort = new AbortController(), visited: string[] = [];
  let busy = false;
  const first = await executeExportQueue(createExportJobs(['1', '2', '3'].map(id => photo(id)), settings), abort.signal, async (job, saving) => {
    assert.equal(busy, false); busy = true; visited.push(job.id); saving();
    await new Promise(resolve => setImmediate(resolve)); busy = false;
    if (job.id === '2') throw new Error('기존 파일');
    return result(job);
  }, () => {});
  assert.deepEqual(first.map(job => job.status), ['saved', 'failed', 'saved']);
  const retry = await executeExportQueue(first, abort.signal, async job => { visited.push(job.id); return result(job); }, () => {});
  assert.deepEqual(visited, ['1', '2', '3', '2']);
  assert.ok(retry.every(job => job.status === 'saved'));
  assert.equal(retry[0], first[0]);
});
test('cancel before execution starts no renderer and marks all pending jobs', async () => {
  const abort = new AbortController(); abort.abort();
  const jobs = await executeExportQueue(createExportJobs([photo('1')], settings), abort.signal, async () => assert.fail('must not run'), () => {});
  assert.equal(jobs[0].status, 'cancelled');
});
test('render cancellation retains the first committed file and does not start later photos', async () => {
  const abort = new AbortController(), visited: string[] = [];
  const jobs = await executeExportQueue(createExportJobs(['1', '2', '3'].map(id => photo(id)), settings), abort.signal, async job => {
    visited.push(job.id);
    if (job.id === '2') { abort.abort(); throw exportCancelled(); }
    return result(job);
  }, () => {});
  assert.deepEqual(visited, ['1', '2']);
  assert.deepEqual(jobs.map(job => job.status), ['saved', 'cancelled', 'cancelled']);
});
test('successful commit wins cancellation during commit and remaining jobs are cancelled', async () => {
  const abort = new AbortController();
  const jobs = await executeExportQueue(createExportJobs([photo('1'), photo('2')], settings), abort.signal, async job => { abort.abort(); return result(job); }, () => {});
  assert.deepEqual(jobs.map(job => job.status), ['saved', 'cancelled']);
  assert.equal(jobs[0].result?.name, jobs[0].filename);
});
test('fatal IO or cleanup errors remain failures and hold the rest even if cancel was requested', async () => {
  const abort = new AbortController();
  const jobs = await executeExportQueue(createExportJobs([photo('1'), photo('2')], settings), abort.signal, async () => {
    abort.abort(); throw Object.assign(new Error('임시 파일 정리 실패'), { fatal: true });
  }, () => {});
  assert.deepEqual(jobs.map(job => job.status), ['failed', 'held']);
  assert.match(jobs[0].error!, /정리 실패/);
});
