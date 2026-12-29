import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const sourceUrl = new URL('../../apps/editor/src/filmLook.ts', import.meta.url);
const sizeDeclaration = 'export const gold200LutSize = 33;';
let copyNumber = 0;

export async function loadFilmLookKernel(size) {
  if (!Number.isSafeInteger(size) || size < 2) throw new RangeError(`잘못된 LUT 크기: ${size}`);
  const source = await readFile(sourceUrl, 'utf8');
  const pieces = source.split(sizeDeclaration);
  if (pieces.length !== 2) throw new Error('제품 LUT 크기 선언이 바뀌었습니다. film-look-source.mjs를 확인하세요.');

  const patched = pieces.join(sizeDeclaration.replace('33', String(size)))
    + '\nexport function setTable(id, table) { tables.set(id, table); }\n';
  const code = Buffer.from(stripTypeScriptTypes(patched), 'utf8').toString('base64');
  const { applyFilmLook, setTable, gold200 } = await import(`data:text/javascript;base64,${code}#${++copyNumber}`);
  return { applyFilmLook, setTable, gold200 };
}
