import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createPage,createJournal,createNotePage,editPage,setGoal,colorSlot,countColors,movePage,duplicatePage,removePage,spreadFor,nextPageId} from './journal-model.mjs';
import './journal-visuals.css';
if(!import.meta.env.DEV || ['VITE_FIREBASE_API_KEY','VITE_FIREBASE_PROJECT_ID','VITE_FIREBASE_AUTH_DOMAIN','VITE_FIREBASE_APP_ID'].some(k=>Boolean(import.meta.env[k]))) throw new Error('Journal fixture requires development mode with Firebase configuration disabled.');
const themes={gothic:{label:'Midnight Library',palette:['#573c64','#395269','#a67649','#577064','#914a55','#bdac81']},academia:{label:'Old Library',palette:['#7e4737','#47614b','#a47a47','#374d63','#80665a','#bda68a']}};
const uid=()=>crypto.randomUUID();
const starter=createJournal('demo',2026,'Between the Pages','gothic','page-demo');
starter.pages[0]={...starter.pages[0],title:'A year of stories',goal:36,colors:{0:'#573c64',1:'#395269',4:'#a67649',7:'#577064',8:'#914a55',12:'#bdac81',15:'#395269'}};
starter.pages.push({...createNotePage('reflection-demo','Between the lines'),text:'Some stories stay with us long after the last page.\n\nThis year, I want to make more time for the books that make me forget the world outside.'});
function Page({page,index,journal,active,activate,update,color}){
 const tracking=page.template==='coloring-shelf';
 return <article className={'leaf '+(active?'active':'')} aria-label={'Journal page '+(index+1)}>
 <div className="leaf-inner">
 <div className="running-head"><span>{journal.title||'My journal'}</span><span>{journal.year}</span></div>
 <div className="page-heading"><div className="kicker">{tracking?'READING CHALLENGE':'PERSONAL REFLECTIONS'}</div><h2>{page.title||'Untitled page'}</h2><div className="rule"><span>◆</span></div></div>
 {tracking?<><p className="page-intro">One small mark for every story you make your own.</p><div className="tracker"><strong>{countColors(page)}</strong><span>of {page.goal} colored</span></div><div className="slots">{Array.from({length:page.goal},(_,n)=><button type="button" key={n} className={'slot '+(page.colors[n]?'filled':'')} style={page.colors[n]?{background:page.colors[n]}:undefined} onClick={()=>{activate();update(p=>colorSlot(p,n,color))}} aria-label={'Color slot '+(n+1)+(page.colors[n]?' (colored)':'')}><span>{String(n+1).padStart(2,'0')}</span></button>)}</div><p className="page-note">A creative record, separate from your reading history.</p></>:<><p className="page-intro">Thoughts, favorite moments, and things worth remembering.</p><textarea className="writing" aria-label={page.title||'Reading reflections'} placeholder="Begin writing here…" value={page.text||''} maxLength={4000} onFocus={activate} onChange={e=>update(p=>({...p,text:e.target.value}))}/></>}
 <div className="leaf-footer"><button className="edit-leaf" type="button" onClick={activate}>{active?'Editing this page':'Edit page'}</button><span>{String(index+1).padStart(2,'0')}</span></div>
 </div></article>
}
function JournalApp(){
 const [history,setHistory]=useState({past:[],present:[starter],future:[]});
 const [journalId,setJournalId]=useState('demo'),[pageId,setPageId]=useState('page-demo'),[color,setColor]=useState(themes.gothic.palette[0]),[view,setView]=useState('spread'),[settings,setSettings]=useState(false);
 const journals=history.present,journal=journals.find(j=>j.id===journalId),page=journal?.pages.find(p=>p.id===pageId)||journal?.pages[0],theme=themes[journal?.theme]||themes.gothic;
 const commit=fn=>setHistory(h=>({past:[...h.past.slice(-49),h.present],present:fn(h.present),future:[]}));
 const change=fn=>commit(js=>js.map(j=>j.id===journalId?fn(j):j));
 const update=(id,fn)=>change(j=>editPage(j,id,fn));
 const open=j=>{setJournalId(j.id);setPageId(j.pages[0]?.id||'');setColor(themes[j.theme].palette[0])};
 const addJournal=()=>{const j=createJournal(uid(),new Date().getFullYear(),'Untitled reading journal','gothic',uid());j.pages[0].title='A year of stories';j.pages.push(createNotePage(uid()));commit(js=>[...js,j]);open(j)};
 const addPage=kind=>{const p=kind==='reflection'?createNotePage(uid()):createPage(uid(),'A year of stories');change(j=>({...j,pages:[...j.pages,p]}));setPageId(p.id)};
 const copyPage=()=>{const id=uid();change(j=>duplicatePage(j,page.id,id));setPageId(id)};
 const undo=()=>setHistory(h=>h.past.length?{past:h.past.slice(0,-1),present:h.past.at(-1),future:[h.present,...h.future]}:h);
 const redo=()=>setHistory(h=>h.future.length?{past:[...h.past,h.present],present:h.future[0],future:h.future.slice(1)}:h);
 const shown=journal&&page?spreadFor(journal.pages,page.id,view==='single'):[];
 const first=journal&&shown.length?journal.pages.findIndex(p=>p.id===shown[0].id):0;
 const canNext=journal&&first+shown.length<journal.pages.length;
 return <main className={'journal-app '+(journal?.theme||'gothic')}>
 <header className="top"><div><div className="brand">INKBOUND <span>+</span> / THE READING JOURNAL</div><h1>{journal?journal.title||'Untitled journal':'Your journals'}</h1><p>{journal?'A private place for the stories that stay with you.':'A collection of years, memories and stories.'}</p></div><button onClick={()=>setJournalId('')}>My journals</button></header>
 <p className="notice">Design prototype · fictional entries · changes reset on refresh · no account connection</p>
 {!journal?<section className="covers">{journals.map(j=><button className={'journal-cover '+j.theme} key={j.id} onClick={()=>open(j)}><span className="cover-line">INKBOUND / {j.year}</span><strong>{j.title}</strong><small>{j.pages.length} pages</small></button>)}<button className="journal-cover new" onClick={addJournal}>＋<br/>New journal</button></section>:
 <><nav className="book-nav" aria-label="Journal controls"><div className="nav-group"><button onClick={()=>setPageId(nextPageId(journal.pages,page.id,-1,view==='single'))} disabled={!page||first===0}>‹ Previous</button><span aria-live="polite">{shown.length?'Pages '+(first+1)+(shown.length>1?'–'+(first+shown.length):'')+' of '+journal.pages.length:'No pages'}</span><button onClick={()=>setPageId(nextPageId(journal.pages,page.id,1,view==='single'))} disabled={!canNext}>Next ›</button></div><div className="nav-group"><button aria-pressed={view==='spread'} onClick={()=>setView('spread')}>Open book</button><button aria-pressed={view==='single'} onClick={()=>setView('single')}>Single page</button><button aria-expanded={settings} onClick={()=>setSettings(v=>!v)}>Journal settings</button></div></nav>
 <div className={'desk '+(view==='single'?'single':'spread')}>
 {shown.length?<div className="bound-book">{shown.map(p=><Page key={p.id} page={p} index={journal.pages.indexOf(p)} journal={journal} active={page?.id===p.id} activate={()=>setPageId(p.id)} update={fn=>update(p.id,fn)} color={color}/>)}{view==='spread'&&shown.length===1&&<article className="leaf blank"><div className="leaf-inner"><p>More stories await.</p><button onClick={()=>addPage('reflection')}>Add a page</button></div></article>}</div>:<div className="empty"><h2>A blank journal awaits</h2><button onClick={()=>addPage('reflection')}>Add a page</button></div>}
 </div>
 <div className="under-book"><div className="palette"><span>Ink palette</span>{theme.palette.map(c=><button className="swatch" key={c} style={{background:c}} aria-label={'Select ink '+c} aria-pressed={color===c} onClick={()=>setColor(c)}/>)}<label className="custom-color">Custom<input type="color" aria-label="Custom ink" value={color||'#ffffff'} onChange={e=>setColor(e.target.value)}/></label><button aria-pressed={color===null} onClick={()=>setColor(null)}>Eraser</button></div><div className="nav-group"><button disabled={!history.past.length} onClick={undo}>Undo</button><button disabled={!history.future.length} onClick={redo}>Redo</button></div></div>
 {settings&&<section className="settings"><div><h2>Journal details</h2><label>Journal title<input value={journal.title} maxLength={70} onChange={e=>change(j=>({...j,title:e.target.value}))}/></label><label>Year<input type="number" min="1900" max="2100" value={journal.year} onChange={e=>{const n=Number(e.target.value);if(n>=1900&&n<=2100)change(j=>({...j,year:n}))}}/></label><label>Theme<select value={journal.theme} onChange={e=>{const t=e.target.value;setColor(themes[t].palette[0]);change(j=>({...j,theme:t}))}}>{Object.entries(themes).map(([k,t])=><option key={k} value={k}>{t.label}</option>)}</select></label></div><div><h2>Contents</h2><ol className="page-list">{journal.pages.map((p,i)=><li key={p.id}><button aria-current={page?.id===p.id?'page':undefined} onClick={()=>setPageId(p.id)}>{String(i+1).padStart(2,'0')} · {p.title||'Untitled'}</button></li>)}</ol><div className="nav-group"><button onClick={()=>addPage('tracker')}>+ Reading tracker</button><button onClick={()=>addPage('reflection')}>+ Reflection</button></div></div>{page&&<div><h2>Selected page</h2><label>Page title<input value={page.title} maxLength={80} onChange={e=>update(page.id,p=>({...p,title:e.target.value}))}/></label>{page.template==='coloring-shelf'&&<label>Tracker size<select value={page.goal} onChange={e=>update(page.id,p=>setGoal(p,Number(e.target.value)))}>{[6,12,24,36,48,60,96,120].map(n=><option key={n}>{n}</option>)}</select></label>}<div className="nav-group"><button onClick={copyPage}>Duplicate</button><button disabled={journal.pages[0]?.id===page.id} onClick={()=>change(j=>movePage(j,page.id,-1))}>Move up</button><button disabled={journal.pages.at(-1)?.id===page.id} onClick={()=>change(j=>movePage(j,page.id,1))}>Move down</button><button onClick={()=>{if(confirm('Remove this prototype page? You can undo.'))change(j=>removePage(j,page.id))}}>Remove</button></div></div>}</section>}
 <footer className="help">Color the tracker or write directly on the paper. Open Journal settings to personalize or organize pages.</footer></>}
 </main>;
}
createRoot(document.getElementById('root')).render(<JournalApp/>);
