import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import assert from 'node:assert/strict';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
const all=args.length === 1 && args[0] === '--all';
const portfolioPaths=[
  'README.md','README.en.md','README.ja.md','THIRD_PARTY_NOTICES.md','GLOSSARY.md',
  ...readdirSync(join(root,'docs')).filter(name=>name.endsWith('.md')).map(name=>'docs/'+name),
];
const paths=args.length ? args : portfolioPaths;
const markdown=[];
const ignoredDirectories=new Set(['.git','.agents','vendor','node_modules','dist','work','outputs']);
function walk(folder){
  for(const entry of readdirSync(folder,{withFileTypes:true})){
    if(entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const path=join(folder,entry.name);
    if(entry.isDirectory()) walk(path);
    else if(entry.name.endsWith('.md')) markdown.push(path);
  }
}
if(all){
  walk(root);
}else{
  for(const path of paths){
    const file=resolve(root,path);
    assert.ok(file.endsWith('.md') && statSync(file,{throwIfNoEntry:false})?.isFile(),`Expected a Markdown file: ${path}`);
    markdown.push(file);
  }
}
let links=0;
for(const file of markdown){
  const body=readFileSync(file,'utf8');
  for (const [,target] of body.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (/^(?:[a-z]+:|#)/i.test(target)) continue;
    assert.ok(existsSync(resolve(dirname(file),decodeURIComponent(target.split('#')[0]))),`Broken HTML link in ${relative(root,file)}: ${target}`);
    links++;
  }
  for(const match of body.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)){
    const target=match[1].replace(/^<|>$/g,'').split('#')[0];
    if(!target || /^[a-z]+:/i.test(target)) continue;
    assert.ok(existsSync(resolve(dirname(file),decodeURIComponent(target))),`Broken link in ${relative(root,file)}: ${target}`);
    links++;
  }
  assert.ok(!/C:\\Users\\|C:\/Users\//i.test(body),`Local machine path in ${relative(root,file)}`);
}
if(args.length && !all){
  console.log(`Documentation checks passed: ${markdown.length} Markdown files, ${links} local links.`);
}else{
  const html=readFileSync(join(root,'docs/architecture/interactive.html'),'utf8');
  const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length>0);
  for(const [index,script] of scripts.entries()) new Script(script[1],{filename:`diagram-inline-${index}.js`});
  assert.ok(!/<(?:script|link)\b[^>]*(?:src|href)\s*=\s*["']https?:/i.test(html));
  assert.ok(html.includes('Copyright (c) 2026 Ryan'));
  assert.ok(statSync(join(root,'docs/assets/architecture-overview.png')).size>1000);
  console.log(`Documentation checks passed: ${markdown.length} Markdown files, ${links} local links, diagram script syntax and offline dependencies.`);
}
