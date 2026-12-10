// Synthetic, in-memory journal fixture only. No reader data or persistence.
export function createPage(id, title="Coloring bookshelf", goal=36){return {id,title,template:"coloring-shelf",templateVersion:1,goal,colors:{}}}

export function createJournal(id,year,title,theme,pageId){return {id,year,title,theme,pages:[createPage(pageId)]}}

export function editPage(journal,id,edit){return {...journal,pages:journal.pages.map(p=>p.id===id?edit(p):p)}}

export function setGoal(page,goal){return Number.isInteger(goal)&&goal>=6&&goal<=120?{...page,goal}:page}

export function colorSlot(page,slot,color){if(!Number.isInteger(slot)||slot<0||slot>=page.goal||!(color===null||/^#[0-9a-f]{6}$/i.test(color)))return page;const colors={...page.colors};if(color===null)delete colors[slot];else colors[slot]=color;return {...page,colors}}

export function countColors(page){return Object.keys(page.colors).filter(k=>Number(k)>=0&&Number(k)<page.goal).length}

export function movePage(journal,id,direction){const i=journal.pages.findIndex(p=>p.id===id),j=i+direction;if(i<0||j<0||j>=journal.pages.length)return journal;const pages=[...journal.pages];[pages[i],pages[j]]=[pages[j],pages[i]];return {...journal,pages}}

export function duplicatePage(journal,id,newId){const i=journal.pages.findIndex(p=>p.id===id);if(i<0||journal.pages.some(p=>p.id===newId))return journal;const page=journal.pages[i],pages=[...journal.pages];pages.splice(i+1,0,{...page,id:newId,title:page.title+" copy",colors:{...page.colors}});return {...journal,pages}}

export function removePage(journal,id){return {...journal,pages:journal.pages.filter(p=>p.id!==id)}}

// Facing pages are derived from stable page IDs, never stored as separate data.
export function spreadFor(pages,activeId,single=false){
 if(!pages.length)return [];
 const i=Math.max(0,pages.findIndex(p=>p.id===activeId));
 const start=single?i:Math.floor(i/2)*2;
 return pages.slice(start,start+(single?1:2));
}
export function nextPageId(pages,activeId,direction,single=false){
 if(!pages.length)return null;
 const i=Math.max(0,pages.findIndex(p=>p.id===activeId));
 const start=single?i:Math.floor(i/2)*2;
 const target=start+direction*(single?1:2);
 return pages[Math.min(pages.length-1,Math.max(0,target))].id;
}
export function createNotePage(id,title="Reading reflections"){
 return {id,title,template:"reflection",templateVersion:1,goal:36,colors:{},text:""};
}

// View preferences are in-memory for the fixture, independent of journal content.
export function resumePageId(pages,rememberedId){
 return pages.find(p=>p.id===rememberedId)?.id ?? pages[0]?.id ?? null;
}
export function toggleBookmark(page){return {...page,bookmarked:!page.bookmarked}}
export function setPaper(page,paper){
 return ['lined','dotted','blank'].includes(paper)?{...page,paper}:page;
}
export function createTemplatePage(id,kind){
 if(kind==='reflection')return createNotePage(id);
 if(kind==='blank')return {...createNotePage(id,'Untitled page'),paper:'blank'};
 if(kind==='tracker')return createPage(id,'A year of stories');
 if(kind==='book')return createBookPage(id);
 throw new RangeError('Unknown journal template');
}

export function createBookPage(id){return {id,title:"Book journal",template:"book-journal",templateVersion:1,goal:36,colors:{},bookId:null,text:"",characters:"",favoriteQuote:"",notes:""}}

export function linkBook(page,bookId){if(page.template!=="book-journal"||!(bookId===null||typeof bookId==="string"&&bookId.length>0))return page;return {...page,bookId}}

export function editBookJournalField(page,field,value){const limits={text:4000,characters:1000,favoriteQuote:1500,notes:4000};if(page.template!=="book-journal"||!Object.hasOwn(limits,field)||typeof value!=="string"||value.length>limits[field])return page;return {...page,[field]:value}}

// Explicit owner action only; never infer journal removal from missing data.
export function removeJournal(journals,id){
 return journals.some(j=>j.id===id)?journals.filter(j=>j.id!==id):journals;
}
