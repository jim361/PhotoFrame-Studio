const assert = require('node:assert/strict');
const { resolveObjectURL } = require('node:buffer');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

assert.ok(process.argv[2], 'Pass workspaceSession.ts as the fixture argument');
const path = resolve(process.argv[2]);
const code = ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

async function verifyBlobLifetime() {
  assert.equal(typeof global.gc, 'function', 'Run with node --expose-gc');
  const oldBlobs = [], opened = [], urls = new Set();
  const gcControl = new WeakRef(new Blob(['unretained control']));
  let activeOriginal;
  class ObjectURLs extends URL {
    static createObjectURL(blob) {
      const url = URL.createObjectURL(blob);
      urls.add(url);
      return url;
    }
    static revokeObjectURL(url) {
      urls.delete(url);
      URL.revokeObjectURL(url);
    }
  }
  const deps = {
    './editor': { demoPhotos: [] },
    './desktopIO': { isDesktop: () => true },
    './workspaceSaveQueue': { WorkspaceSaveQueue: class {} },
    './workspaceStorage': {
      async openWorkspace(id) {
        opened.push(id);
        const preview = new Blob([id + ':preview'], { type: 'image/png' });
        const original = new Blob([id + ':original'], { type: 'image/tiff' });
        if (id === 'boot') oldBlobs.push(new WeakRef(preview), new WeakRef(original));
        else activeOriginal = new WeakRef(original);
        const photo = { id, name: id, width: 2, height: 1, engine: 'lightcraft', edit: { native: {} },
          assetKey: 'preview', original: { assetKey: 'original', width: 2, height: 1 } };
        return { id, revision: 1, snapshot: { selectedId: id, photos: [photo] },
          assets: new Map([['preview', preview], ['original', original]]), luts: new Map() };
      },
    },
    './workspaceDocument': {
      validateWorkspaceSnapshot: value => value,
      workspaceLimits: { photos: 48 },
      validateWorkspaceAssets: async () => new Map(),
      workspaceAssetKeys: () => new Set(['preview', 'original']),
    },
    './imagePreflight': { preflightImage: async () => {} },
    './imageFormat.ts': {},
    './frameText.ts': {},
    './frame-ui/settings.ts': {},
    './nativeSettings': {},
    './externalLut.ts': { replaceWorkspaceLuts() {} },
  };
  const globals = {
    URL: ObjectURLs, location: { search: '' },
    localStorage: { getItem: () => 'boot', setItem() {} },
    createImageBitmap: async () => ({ width: 2, height: 1, close() {} }),
  };
  const module = { exports: {} };
  compileFunction(code, ['require', 'module', 'exports', ...Object.keys(globals)], { filename: path })(
    name => { assert.ok(name in deps, name); return deps[name]; }, module, module.exports, ...Object.values(globals),
  );
  const session = module.exports.workspaceSession;
  session.setNativeSourceValidator(async () => ({ orientedWidth: 2, orientedHeight: 1 }));

  async function bootAndSwitch() {
    const [first, concurrent] = await Promise.all([session.boot(), session.boot()]);
    assert.equal(first, concurrent);
    assert.equal(await (await session.sourceBlob(first.photos[0].original.src)).text(), 'boot:original');
    assert.equal(await session.boot(), null);
    const next = await session.open('next');
    for (const url of first.urls) {
      ObjectURLs.revokeObjectURL(url); // App.restoreWorkspace / SourceLifetime.retire
      assert.equal(resolveObjectURL(url), undefined);
    }
    assert.equal(await session.boot(), null);
    assert.deepEqual(opened, ['boot', 'next']);
    assert.equal(urls.size, 2);
    return next.photos[0];
  }

  try {
    const active = await bootAndSwitch();
    assert.equal(oldBlobs.length, 2);
    // WeakRef targets are kept alive until the job that touched them finishes.
    for (let i = 0; i < 6; i++) { await nextTurn(); global.gc(); }
    assert.equal(gcControl.deref(), undefined, 'GC control was not collected; Blob retention result is inconclusive');
    assert.deepEqual(oldBlobs.map(ref => ref.deref() === undefined), [true, true], 'retired boot Blobs remain reachable');
    const original = activeOriginal?.deref();
    assert.ok(original, 'the active original must remain reachable');
    assert.equal(await session.sourceBlob(active.original.src), original);
    assert.equal(await original.text(), 'next:original');
  } finally {
    for (const url of urls) ObjectURLs.revokeObjectURL(url);
  }
}

verifyBlobLifetime().then(() => console.log('workspace Blob lifetime verified'), error => {
  console.error(error);
  process.exitCode = 1;
});
