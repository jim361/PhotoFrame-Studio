import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as externalLut from '../src/externalLut.ts';
import { filmCatalog } from '../src/filmCatalog.ts';

test('작업 PNG 백업 안내는 강도가 0인 누락 LUT와 해당 사진도 알리고 연결한 파일과 내장 룩을 제외한다', () => {
  const source = readFileSync(new URL('../src/WorkspaceMenu.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const modules: Record<string, unknown> = { 'react/jsx-runtime': jsx, react: {}, 'lucide-react': {},
    './workspaceStorage': {}, './desktopIO': {}, './externalLut.ts': externalLut };
  const api: any = {};
  vm.compileFunction(code, ['require', 'exports'])((id: string) => { assert.ok(id in modules); return modules[id]; }, api);
  const missing = { name: 'lost.cube', sha256: 'c'.repeat(64), strength: 100 };
  const photos = [missing, { ...missing, strength: 0 },
    { name: filmCatalog[0].filename, sha256: filmCatalog[0].sha256, strength: 50 }, undefined]
    .map((cubeLook, i) => ({ id: String(i), name: 'photo' + i + '.png', engine: 'lightcraft', edit: { cubeLook } }));
  const notice = () => renderToStaticMarkup(jsx.jsx(api.BackupLutNotice, { photos }));
  const html = notice();
  assert.match(html, /photo0.png.*lost.cube.*photo1.png.*lost.cube/);
  assert.doesNotMatch(html, /photo[23].png|c{64}/);
  externalLut.registerPortableLuts([{ sha256: missing.sha256, file: new File(['fixture'], missing.name) }]);
  assert.equal(notice(), '');
});
