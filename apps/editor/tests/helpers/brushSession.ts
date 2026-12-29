import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as documents from '../../src/workspaceDocument.ts';
import * as frameSettings from '../../src/frame-ui/settings.ts';
import * as imageFormat from '../../src/imageFormat.ts';
import * as frameText from '../../src/frameText.ts';
import * as nativeSettings from '../../src/nativeSettings.ts';
import * as externalLut from '../../src/externalLut.ts';
import * as preflight from '../../src/imagePreflight.ts';
import { WorkspaceSaveQueue } from '../../src/workspaceSaveQueue.ts';

/** Real session with injectable storage and a header-only image decoder. */
export function brushSession(storage: Partial<typeof import('../../src/workspaceStorage')> = {}, workspaceId?: string) {
  const code = ts.transpileModule(readFileSync(new URL('../../src/workspaceSession.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const modules: Record<string, unknown> = { './editor': { demoPhotos: [] }, './workspaceDocument': documents, './frameText.ts': frameText, './nativeSettings': nativeSettings,
    './workspaceSaveQueue': { WorkspaceSaveQueue }, './workspaceStorage': storage, './imagePreflight': preflight, './imageFormat.ts': imageFormat,
    './frame-ui/settings.ts': frameSettings, './desktopIO': { isDesktop: () => false }, './externalLut.ts': externalLut };
  const module = { exports: {} as any };
  vm.compileFunction(code, ['require', 'module', 'exports', 'location', 'sessionStorage', 'fetch', 'createImageBitmap'])(
    (id: string) => { if (!(id in modules)) throw new Error(id); return modules[id]; }, module, module.exports,
    { search: '', href: 'https://app.test/', origin: 'https://app.test' }, { getItem() { return workspaceId ?? null; }, setItem() {} },
    () => { throw new Error('preflight must not fetch assets'); },
    async (blob: Blob) => ({ ...preflight.encodedDimensions(new Uint8Array(await blob.arrayBuffer())), close() {} }));
  return (module.exports as typeof import('../../src/workspaceSession')).workspaceSession;
}
