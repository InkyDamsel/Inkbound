// Development-only, synthetic local storage. Never use this adapter for actual Inkbound account data.
export const FIXTURE_KEY='inkbound:dev:journal-fixture:v1';
export function validateSnapshot(s){
 if(!s||s.version!==1||!Array.isArray(s.journals)||!s.remembered||typeof s.remembered!=='object'||Array.isArray(s.remembered))throw Error('Unsupported or damaged journal snapshot');
 const ids=new Set();
 for(const j of s.journals){
  if(!j||typeof j.id!=='string'||!j.id||ids.has(j.id)||typeof j.title!=='string'||!Number.isInteger(j.year)||j.year<1900||j.year>2100||!['gothic','academia'].includes(j.theme)||!Array.isArray(j.pages))throw Error('Invalid journal record');
  ids.add(j.id);const pids=new Set();
  for(const p of j.pages){
   if(!p||typeof p.id!=='string'||!p.id||pids.has(p.id)||typeof p.title!=='string'||p.templateVersion!==1||!['coloring-shelf','reflection','book-journal'].includes(p.template)||!Number.isInteger(p.goal)||p.goal<6||p.goal>120||!p.colors||typeof p.colors!=='object'||Array.isArray(p.colors))throw Error('Invalid journal page');
   pids.add(p.id);
   if(p.template==='book-journal'&&(!(p.bookId===null||typeof p.bookId==='string'&&p.bookId.length>0)||!['text','characters','favoriteQuote','notes'].every(k=>typeof p[k]==='string')||p.text.length>4000||p.characters.length>1000||p.favoriteQuote.length>1500||p.notes.length>4000))throw Error('Invalid book journal entry');
   for(const [k,v] of Object.entries(p.colors))if(!/^(0|[1-9]\d*)$/.test(k)||Number(k)>=120||typeof v!=='string'||!/^#[0-9a-f]{6}$/i.test(v))throw Error('Invalid journal color');
   if(p.text!==undefined&&typeof p.text!=='string'||p.bookmarked!==undefined&&typeof p.bookmarked!=='boolean'||p.paper!==undefined&&!['lined','dotted','blank'].includes(p.paper)||p.font!==undefined&&!['serif','classic','sans'].includes(p.font)||p.ink!==undefined&&(typeof p.ink!=='string'||!/^#[0-9a-f]{6}$/i.test(p.ink)))throw Error('Invalid journal customization');
  }
 }
 for(const v of Object.values(s.remembered))if(v!==null&&typeof v!=='string')throw Error('Invalid page position');
 return s;
}

export function loadFixture(storage,key,starter){
 let raw=null;
 try{raw=storage.getItem(key);const snapshot=raw===null?{version:1,journals:[starter],remembered:{}}:validateSnapshot(JSON.parse(raw));return {snapshot,raw,error:null}}
 catch(e){return {snapshot:null,raw,error:e.message||'Journal storage is unavailable'}}
}

export function saveFixture(storage,key,expectedRaw,snapshot){
 const raw=JSON.stringify(validateSnapshot(snapshot));
 if(storage.getItem(key)!==expectedRaw)throw Error('Saved journal changed in another tab or was removed. Reload before editing.');
 storage.setItem(key,raw);
 if(storage.getItem(key)!==raw)throw Error('Journal write could not be verified. Reload before editing.');
 return raw;
}
