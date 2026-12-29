import { readXmlSubset } from './xmlSubset.ts';
import type { XmlNode } from './xmlSubset.ts';
import { applyNativeColorPatch } from './nativeColorPatch.ts';
import type { NativeColorPatch } from './nativeColorPatch.ts';
import { initialNativeSettings } from './nativeSettings.ts';

const CRS = 'http://ns.adobe.com/camera-raw-settings/1.0/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XML = 'http://www.w3.org/XML/1998/namespace';
const XMP = 'adobe:ns:meta/';
export type XmpReport = {
  kind: 'preset' | 'sidecar' | 'profile' | 'unknown'; name: string; group: string; processVersion: string | null;
  requiredProfiles: string[]; blockers: string[]; warnings: string[];
  entries: { tag: string; value: string; status: 'metadata' | 'candidate' | 'unsupported'; reason: string }[];
  patch: NativeColorPatch;
};
const same = (node: XmlNode, uri: string, local: string) => node.uri === uri && node.local === local;
const invalid = (): never => { throw new Error('XMP 프리셋 구조 또는 중복된 설정을 확인해 주세요.'); };
const metadata = new Set(['PresetType', 'UUID', 'Name', 'Group', 'Description', 'Copyright', 'Version', 'ProcessVersion', 'Cluster', 'HasSettings']);
const numeric = (value: string, min: number, max: number, integer = false) => {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return invalid();
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max || integer && !Number.isInteger(number)) return invalid();
  return number;
};
function scalar(node: XmlNode): string | null {
  if (node.children.length || node.attributes.length) return null;
  return node.text.trim();
}
function label(node: XmlNode): string | null {
  const direct = scalar(node); if (direct !== null) return direct;
  if (node.text.trim() || node.attributes.length || node.children.length !== 1) return null;
  const alt = node.children[0];
  if (!same(alt, RDF, 'Alt') || alt.text.trim() || alt.attributes.length || !alt.children.length) return null;
  const languages = new Set<string>(), labels: { language: string; text: string }[] = [];
  for (const item of alt.children) {
    if (!same(item, RDF, 'li') || item.children.length || item.attributes.length !== 1 || item.attributes[0].uri !== XML || item.attributes[0].local !== 'lang') return null;
    const language = item.attributes[0].value;
    if (languages.has(language)) return invalid(); languages.add(language);
    labels.push({ language, text: item.text.trim() });
  }
  return (labels.find(item => item.language === 'x-default') ?? labels[0]).text;
}
export function readXmpPreset(text: string): XmpReport {
  const root = readXmlSubset(text);
  const report: XmpReport = { kind: 'unknown', name: '이름 없는 XMP', group: '', processVersion: null, requiredProfiles: [], blockers: [],
    warnings: ['Lightroom 기준 출력과의 색·계조 재현 유사성은 미검증입니다. 강도는 PhotoFrame 방식이며 Lightroom Amount와 다를 수 있습니다.'],
    entries: [], patch: { format: 'photoframe-color-patch', version: 1, controls: {} } };
  const all: XmlNode[] = [];
  const walk = (node: XmlNode) => {
    all.push(node);
    for (const attr of node.attributes) {
      if (attr.uri === RDF && ['resource', 'nodeID', 'ID', 'datatype'].includes(attr.local) || attr.uri === XML && attr.local === 'base' ||
          ['href', 'src'].includes(attr.local)) throw new Error('XMP의 외부·경로·간접 참조는 읽지 않습니다.');
      if (attr.uri === RDF && attr.local === 'about' && attr.value) report.blockers.push('다른 리소스를 가리키는 XMP는 적용하지 않습니다.');
    }
    node.children.forEach(walk);
  };
  walk(root);
  let rdf = root;
  if (same(root, XMP, 'xmpmeta')) {
    if (root.text.trim() || root.children.length !== 1 || root.attributes.some(a => a.uri !== XMP || a.local !== 'xmptk')) invalid();
    rdf = root.children[0];
  }
  if (!same(rdf, RDF, 'RDF') || rdf.text.trim() || rdf.attributes.length || rdf.children.length !== 1 || !same(rdf.children[0], RDF, 'Description')) invalid();
  const description = rdf.children[0]; if (description.text.trim()) invalid();
  const properties = new Map<string, { value: string; node?: XmlNode }>();
  const add = (uri: string, local: string, value: string, node?: XmlNode) => {
    const key = `${uri}\0${local}`; if (properties.has(key)) invalid();
    properties.set(key, { value, node });
  };
  for (const a of description.attributes) {
    if (a.uri === RDF && a.local === 'about') continue;
    add(a.uri, a.local, a.value.trim());
  }
  for (const child of description.children) add(child.uri, child.local, scalar(child) ?? '[복합 설정]', child);
  const get = (tag: string) => properties.get(`${CRS}\0${tag}`)?.value;
  const has = (tag: string) => properties.has(`${CRS}\0${tag}`);
  const profile = all.some(node => node.uri === CRS && /^(?:Profile|LookTable|RGBTable|HueSatDeltas)/.test(node.local) ||
    node.attributes.some(a => a.uri === CRS && /^(?:Profile|LookTable|RGBTable|HueSatDeltas)/.test(a.local)));
  const sidecar = has('RawFileName') || all.some(node => node.uri.startsWith('http://ns.adobe.com/exif/') || node.uri === 'http://ns.adobe.com/tiff/1.0/' ||
    node.attributes.some(a => a.uri.startsWith('http://ns.adobe.com/exif/') || a.uri === 'http://ns.adobe.com/tiff/1.0/'));
  report.kind = profile || get('PresetType') === 'Look' ? 'profile' : sidecar ? 'sidecar' : get('PresetType') === 'Normal' ? 'preset' : 'unknown';
  if (report.kind !== 'preset') report.blockers.push('일반 보정 프리셋으로 식별되지 않았습니다. sidecar·프로파일은 적용하지 않습니다.');
  for (const [key, property] of properties) {
    const [uri, tag] = key.split('\0');
    let value = property.value, status: XmpReport['entries'][number]['status'] = 'unsupported';
    let reason = '지원하지 않는 설정입니다. 부분 적용 시 제외됩니다.';
    if (uri !== CRS) {
      report.entries.push({ tag: `{${uri}}${tag}`, value, status, reason }); continue;
    }
    if (['Name', 'Group', 'Description', 'Copyright'].includes(tag) && property.node) value = label(property.node) ?? invalid();
    if (metadata.has(tag)) {
      if (value === '[복합 설정]') invalid();
      status = 'metadata'; reason = '식별·설명 정보이며 색 보정값이 아닙니다.';
      if (tag === 'Name' && value) report.name = value;
      if (tag === 'Group') report.group = value;
      if (tag === 'ProcessVersion') report.processVersion = value;
    } else if (tag === 'Exposure2012' || tag === 'Saturation') {
      const n = tag === 'Exposure2012' ? numeric(value, -5, 5) : numeric(value, -100, 100, true);
      report.patch.controls[tag === 'Exposure2012' ? 'light.exposure' : 'color.saturation'] = n;
      status = 'candidate'; reason = 'PhotoFrame 수치 변환 후보입니다. Lightroom과 동일한 연산·색 재현은 미검증입니다.';
    }
    if (tag === 'LensProfileEnable') {
      if (value !== '0' && value !== '1') invalid();
      reason = value === '0' ? '꺼진 렌즈 프로파일 설정입니다. 색감 변환에는 적용하지 않습니다.' : '활성 렌즈 프로파일 보정은 지원하지 않습니다.';
      if (value === '1') report.blockers.push('활성 렌즈 프로파일 보정은 지원하지 않아 현재 편집을 유지합니다.');
    } else if (/Profile|^Look$|Table/.test(tag) && value !== '') {
      report.requiredProfiles.push(`${tag}: ${value}`);
      report.blockers.push('필수 프로파일·Look 데이터를 이 엔진에서 해석하지 못하므로 현재 편집을 유지합니다.');
    }
    if (tag === 'CameraModelRestriction' && value || tag === 'SupportsNonRaw' && value !== 'True')
      report.blockers.push('카메라·RAW 전용 적용 조건을 확인할 수 없어 적용하지 않습니다.');
    report.entries.push({ tag, value, status, reason });
  }
  // shortcut: only this explicit ProcessVersion has synthetic mapping fixtures; expand with version-specific evidence.
  if (report.processVersion !== '6.7') report.blockers.push(`ProcessVersion ${report.processVersion ?? '(없음)'}의 변환은 미검증이므로 적용하지 않습니다.`);
  if (!Object.keys(report.patch.controls).length) report.blockers.push('현재 변환할 수 있는 노출·채도 설정이 없습니다.');
  report.blockers = [...new Set(report.blockers)];
  if (report.entries.some(entry => entry.status === 'unsupported')) report.warnings.push('미지원 설정은 적용되지 않습니다. 전체 목록을 확인한 뒤 부분 적용을 선택해 주세요.');
  applyNativeColorPatch(initialNativeSettings(), report.patch, 100);
  return report;
}
export function xmpPresetPatch(report: XmpReport, acknowledgeUnverified: boolean): NativeColorPatch {
  if (report.kind !== 'preset' || report.blockers.length || !Object.keys(report.patch.controls).length)
    throw new Error('이 XMP는 적용할 수 없습니다. 호환 보고를 확인해 주세요.');
  if (acknowledgeUnverified !== true) throw new Error('미검증 변환과 제외되는 항목을 확인하고 부분 적용을 선택해 주세요.');
  applyNativeColorPatch(initialNativeSettings(), report.patch, 100);
  return structuredClone(report.patch);
}
