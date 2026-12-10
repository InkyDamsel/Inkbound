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
