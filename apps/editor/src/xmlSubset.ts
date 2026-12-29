// Deliberately bounded XML data subset: no DTD, entity definitions, CDATA or resource loading.
export type XmlValue = { uri: string; local: string; value: string };
export type XmlNode = { uri: string; local: string; attributes: XmlValue[]; children: XmlNode[]; text: string };
const XML = 'http://www.w3.org/XML/1998/namespace';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
const fail = (): never => { throw new Error('XMP XML이 손상되었거나 지원하지 않는 구조·참조가 있습니다.'); };
const validChar = (n: number) => n === 9 || n === 10 || n === 13 || n >= 32 && n <= 0xd7ff || n >= 0xe000 && n <= 0xfffd || n >= 0x10000 && n <= 0x10ffff;
function decode(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
  const chunks: string[] = [];
  let literal = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '&') continue;
    chunks.push(text.slice(literal, i));
    const start = ++i;
    // Stop at the next '&': a malformed entity must not repeatedly search the remaining suffix.
    while (i < text.length && text[i] !== ';' && text[i] !== '&') i++;
    if (text[i] !== ';') return fail();
    const entity = text.slice(start, i);
    if (Object.hasOwn(named, entity)) chunks.push(named[entity]);
    else {
      if (!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(entity)) return fail();
      const n = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (!validChar(n)) return fail();
      chunks.push(String.fromCodePoint(n));
    }
    literal = i + 1;
  }
  chunks.push(text.slice(literal));
  return chunks.join('');
}
export function readXmlSubset(input: string): XmlNode {
  if (typeof input !== 'string' || input.length > 100_000 || new TextEncoder().encode(input).length > 100_000)
    throw new Error('XMP는 UTF-8 기준 100KB 이하만 읽을 수 있습니다.');
  for (const c of input) if (!validChar(c.codePointAt(0)!)) fail();
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let pos = 0, count = 0, root: XmlNode | undefined, declaration = false;
  const stack: { node: XmlNode; name: string; namespaces: Map<string, string> }[] = [];
  const whitespace = () => { const start = pos; while (/[ \t\n]/.test(text[pos] ?? '') && pos < text.length) pos++; return pos > start; };
  const name = () => {
    const match = /^[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?/.exec(text.slice(pos));
    if (!match) return fail(); pos += match[0].length; return match[0];
  };
  while (pos < text.length) {
    if (text[pos] !== '<') {
      const end = text.indexOf('<', pos), raw = text.slice(pos, end < 0 ? text.length : end);
      if (raw.includes(']]>')) fail();
      const value = decode(raw), current = stack.at(-1);
      if (!current && value.trim()) fail();
      if (current) { current.node.text += value; if (current.node.text.length > 8192) fail(); }
      pos += raw.length; continue;
    }
    if (text.startsWith('<!--', pos)) {
      const end = text.indexOf('-->', pos + 4);
      if (end < 0 || text.slice(pos + 4, end).includes('--') || text[end - 1] === '-') fail();
      pos = end + 3; continue;
    }
    if (text.startsWith('<?', pos)) {
      const start = pos, end = text.indexOf('?>', pos + 2);
      if (end < 0 || stack.length) fail();
      const instruction = text.slice(pos + 2, end);
      if (/^xml\s/.test(instruction)) {
        if (start !== 0 || declaration || !/^xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?(?:\s+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?\s*$/i.test(instruction)) fail();
        declaration = true;
      } else if (!/^xpacket\s+(?:begin=(?:"\uFEFF?"|'\uFEFF?')\s+id=(?:"W5M0MpCehiHzreSzNTczkc9d"|'W5M0MpCehiHzreSzNTczkc9d')|end=(?:"[wr]"|'[wr]'))\s*$/.test(instruction)) fail();
      pos = end + 2; continue;
    }
    if (text.startsWith('<!', pos)) fail();
    if (text.startsWith('</', pos)) {
      pos += 2; const close = name(); whitespace();
      if (text[pos++] !== '>' || stack.pop()?.name !== close) fail();
      continue;
    }
    pos++; const elementName = name(), rawAttrs = new Map<string, string>();
    while (true) {
      const spaced = whitespace();
      if (text[pos] === '>' || text.startsWith('/>', pos)) break;
      if (!spaced || rawAttrs.size >= 256) fail();
      const key = name(); whitespace(); if (text[pos++] !== '=') fail(); whitespace();
      const quote = text[pos++]; if (quote !== '"' && quote !== "'") fail();
      const end = text.indexOf(quote, pos); if (end < 0) fail();
      const raw = text.slice(pos, end); if (raw.includes('<') || raw.length > 8192 || rawAttrs.has(key)) fail();
      rawAttrs.set(key, decode(raw.replace(/[\t\n]/g, ' '))); pos = end + 1;
    }
    const namespaces = new Map(stack.at(-1)?.namespaces ?? [['xml', XML]]);
    for (const [key, value] of rawAttrs) {
      if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
      const prefix = key === 'xmlns' ? '' : key.slice(6);
      if (prefix === 'xmlns' || value === XMLNS || (prefix === 'xml') !== (value === XML) || prefix && !value) fail();
      namespaces.set(prefix, value);
    }
    const resolve = (qname: string, attribute = false) => {
      const parts = qname.split(':'), prefix = parts.length === 2 ? parts[0] : '';
      if (prefix && !namespaces.has(prefix)) fail();
      return { uri: !prefix && attribute ? '' : namespaces.get(prefix) ?? '', local: parts.at(-1)! };
    };
    const node: XmlNode = { ...resolve(elementName), attributes: [], children: [], text: '' }, keys = new Set<string>();
    for (const [key, value] of rawAttrs) {
      if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
      const resolved = resolve(key, true), expanded = `${resolved.uri}\0${resolved.local}`;
      if (keys.has(expanded)) fail(); keys.add(expanded); node.attributes.push({ ...resolved, value });
    }
    if (++count > 2048 || stack.length >= 16) fail();
    const parent = stack.at(-1);
    if (parent) parent.node.children.push(node);
    else { if (root) fail(); root = node; }
    if (text.startsWith('/>', pos)) pos += 2;
    else { pos++; stack.push({ node, name: elementName, namespaces }); }
  }
  if (!root || stack.length) return fail();
  return root;
}
