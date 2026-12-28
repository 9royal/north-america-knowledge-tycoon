// Zero-dependency build of this project's small, known ESM module graph for
// native Cloudflare Pages Advanced Mode dashboard uploads. Fail on unexpected
// import/export forms instead of guessing. Does not bundle environment values.
import { readFile, writeFile, cp, mkdir, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT=fileURLToPath(new URL('../',import.meta.url));
const graph=[
  ['groups','server/groups.mjs'],
  ['hints','server/character-hints.json'],
  ['abilities','server/character-abilities.mjs'],
  ['properties','server/property-economy.mjs'],
  ['cards','server/classroom-cards.mjs'],
  ['recess','server/recess-service.mjs'],
  ['legacyBank','server/question-bank-v0.10.json'],
  ['notify','server/turn-notify.mjs'],
  ['classroom','server/classroom-service.mjs'],
  ['bank','server/question-bank.json'],
  ['google','server/google-identity.mjs'],
  ['schema','server/schema.json'],
  ['settings','server/database-settings.mjs'],
  ['entry','functions/api/[[path]].js'],
];
const vars=new Map(graph.map(([id,path])=>[resolve(ROOT,path),id]));
const compiled=[];
for(const [id,path] of graph){
  const source=await readFile(resolve(ROOT,path),'utf8');
  if(path.endsWith('.json')){
    compiled.push('const __na_module_'+id+' = '+JSON.stringify(JSON.parse(source))+';');
    continue;
  }
  const imports=[];
  let code=source.replace(/^import\s+(.+?)\s+from\s+['"]([^'"]+)['"](?:\s+with\s+\{\s*type:\s*['"]json['"]\s*\})?;\s*$/gm,(_,names,from)=>{
    const dep=vars.get(resolve(ROOT,dirname(path),from));
    if(!dep||!graph.slice(0,graph.findIndex(([name])=>name===id)).some(([name])=>name===dep))throw Error('Unexpected dependency '+from+' in '+path);
    if(!/^(?:[A-Za-z_$][\w$]*|\{\s*[\w$\s,]+\})$/.test(names))throw Error('Unsupported import: '+names);
    imports.push('const '+names+' = __na_module_'+dep+';');
    return '';
  });
  const exported=[];
  code=code.replace(/^export\s+((?:async\s+)?function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm,(_,kind,name)=>{exported.push(name);return kind+' '+name;});
  if(/^\s*(?:import|export)\b/m.test(code))throw Error('Unbundled module syntax in '+path);
  compiled.push('const __na_module_'+id+' = (()=>{\n'+imports.join('\n')+'\n'+code+'\nreturn { '+exported.join(', ')+' };\n})();');
}
const worker='// Generated from source by scripts/build-pages.mjs; no secrets.\n'+compiled.join('\n')+
  '\nexport default { async fetch(request,env,ctx){const path=new URL(request.url).pathname;return path.startsWith("/api/")?__na_module_entry.onRequest({request,env,waitUntil:p=>ctx.waitUntil(p)}):env.ASSETS.fetch(request); } };\n';
const out=resolve(ROOT,'dist-pages');
await rm(out,{recursive:true,force:true});
await mkdir(out,{recursive:true});
await cp(resolve(ROOT,'public'),out,{recursive:true});
await writeFile(resolve(out,'_worker.js'),worker,'utf8');
console.log('Built Pages Advanced Mode output: dist-pages/ ('+Buffer.byteLength(worker)+' bytes Worker source)');
