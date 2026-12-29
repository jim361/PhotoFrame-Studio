import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsxRuntime from 'react/jsx-runtime';
import * as rangeApi from '../src/nativeMaskRange.ts';

function nodes(node: any): any[] { return Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : []; }
const scalar = () => null;
const source = readFileSync(new URL('../src/NativeMaskRangeControls.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const module = { exports: {} as any };
const dependencies: Record<string, any> = { 'react/jsx-runtime': jsxRuntime, './AdvancedControls': { ScalarControl: scalar }, './nativeMaskRange': rangeApi };
vm.compileFunction(code, ['require', 'module', 'exports'])((name: string) => { assert.ok(name in dependencies, name); return dependencies[name]; }, module, module.exports);
function render(value?: rangeApi.NativeMaskRange) {
  const changes: any[] = [];
  const tree = module.exports.NativeMaskRangeControls({ value, onChange: (next: any) => changes.push(next) });
  return { nodes: nodes(tree), changes };
}
test('range selector has explicit off and valid luminance/color defaults; removing sends undefined', () => {
  const view = render();
  const select = view.nodes.find(node => node.type === 'select');
  assert.equal(select.props.value, 'off');
  for (const kind of ['luminance', 'color', 'off']) select.props.onChange({ target: { value: kind } });
  view.changes.slice(0, 2).forEach(rangeApi.validateNativeMaskRange);
  assert.equal(view.changes[0].kind, 'luminance'); assert.equal(view.changes[1].kind, 'color');
  assert.equal(view.changes[2], undefined);
});
test('luminance control boundaries and callbacks retain the other values and previous edit', () => {
  const value = { kind: 'luminance' as const, min: .2, max: .8, feather: .1 }, before = structuredClone(value);
  const view = render(value), controls = view.nodes.filter(node => node.type === scalar);
  assert.equal(controls.length, 3);
  assert.equal(controls[0].props.max, 80); assert.equal(controls[1].props.min, 20);
  assert.equal(controls[2].props.min, .1);
  controls[0].props.onChange(40); controls[1].props.onChange(60); controls[2].props.onChange(.1);
  assert.deepEqual(view.changes, [{ ...value, min: .4 }, { ...value, max: .6 }, { ...value, feather: .001 }]);
  assert.deepEqual(value, before);
});
test('color swatch callback stores encoded RGB and tolerance does not change the sample', () => {
  const value = { kind: 'color' as const, sample: { r: 1, g: 0, b: 0 }, tolerance: 50 }, before = structuredClone(value);
  const view = render(value), input = view.nodes.find(node => node.type === 'input');
  assert.equal(input.props.value, '#ff0000');
  input.props.onChange({ target: { value: '#00ff80' } });
  view.nodes.find(node => node.type === scalar).props.onChange(100);
  assert.deepEqual(view.changes[0], { ...value, sample: { r: 0, g: 1, b: 128 / 255 } });
  assert.deepEqual(view.changes[1], { ...value, tolerance: 100 });
  assert.deepEqual(value, before);
});
