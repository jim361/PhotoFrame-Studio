import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as k from './vendor/anatomy/iso-kit.mjs';
import { drawPhotoLab } from './scene.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const destination = join(here, '../../docs/architecture/interactive.html');
const read = name => readFileSync(join(here,name),'utf8');
const revision = '1482e8469b0a9e0d8cc18ea2740a01423d29ae80';
const notice = `Built with wheresryan22/anatomy @ ${revision}\n${read('vendor/anatomy/LICENSE')}`;
const kit = read('vendor/anatomy/iso-kit.mjs').split('export function figureSvg')[0].replace(/^export /gm,'');
const scene = read('scene.mjs').replace(/^export /gm,'');
const art = drawPhotoLab(k,736,{platform:'pc',input:'raw',stage:'overview'});
if(art.partCount<40 || /NaN|undefined|Infinity/.test(art.svg)) throw new Error('Invalid diagram geometry');
const figure = read('figure.template.html')
  .replace('<!-- ANATOMY upstream attribution is inserted by build.mjs. -->',`<!-- ${notice}\n-->`)
  .replace('<!--__ART__-->',art.svg)
  .replace('/*__ANATOMY_KIT__*/',kit)
  .replace('/*__SCENE_SOURCE__*/',scene)
  .replace('/*__INTERACTION__*/',read('interaction.js'));
const document = read('standalone.template.html').replace('<!--__FIGURE__-->',figure);
if(/__FIGURE__|__ART__|__INTERACTION__/.test(document)) throw new Error('Unreplaced diagram placeholder');
if(/<(?:script|link)\b[^>]*(?:src|href)\s*=\s*["']https?:/i.test(document)) throw new Error('Diagram must not load external scripts or styles');
mkdirSync(dirname(destination),{recursive:true});
writeFileSync(destination,document);
console.log(`Generated docs/architecture/interactive.html (${Buffer.byteLength(document)} bytes, ${art.partCount} solids)`);
