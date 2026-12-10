import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createPage,createJournal,editPage,setGoal,colorSlot,countColors,movePage,duplicatePage,removePage} from './journal-model.mjs';
import './journal-visuals.css';

// This fixture cannot be served as a production application and never imports Firebase,
// Inkbound storage, library records, or the main application.
if(!import.meta.env.DEV || ['VITE_FIREBASE_API_KEY','VITE_FIREBASE_PROJECT_ID','VITE_FIREBASE_AUTH_DOMAIN','VITE_FIREBASE_APP_ID'].some(k=>Boolean(import.meta.env[k]))) {
  throw new Error('Journal fixture requires development mode with Firebase configuration disabled.');
}
const themes={
  gothic:{label:'Midnight Library',symbol:'☾',palette:['#573c64','#395269','#a67649','#577064','#914a55','#bdac81']},
  academia:{label:'Old Library',symbol:'✧',palette:['#7e4737','#47614b','#a47a47','#374d63','#80665a','#bda68a']}
};
const uid=()=>crypto.randomUUID();
const starter=createJournal('demo',2026,'Between the Pages','gothic','page-demo');
starter.pages[0].colors={0:'#573c64',1:'#395269',4:'#a67649',7:'#577064',8:'#914a55',12:'#bdac81',15:'#395269'};
function Spine({slot,color,onClick}){
 const height=74+(slot*17%23),width=30+(slot*7%8),variant=slot%4;
 const ink=color?'#f5e7cd':'#77634b';
 return <button className="spine" type="button" aria-label={'Book '+(slot+1)+(color?' colored':' uncolored')} onClick={onClick} title={'Color book '+(slot+1)}>
 <svg viewBox="0 0 44 104" aria-hidden="true">
 <rect x={(44-width)/2} y={100-height} width={width} height={height} rx="2.5" fill={color||'#f7edda'} stroke="#695640" strokeWidth="1.3"/>
 <path d={'M'+((44-width)/2+4)+' '+(108-height)+' H'+((44+width)/2-4)+' M'+((44-width)/2+4)+' 91 H'+((44+width)/2-4)} stroke={ink} strokeWidth="1.4" opacity=".9"/>
 {variant===0?<path d="M22 40l6 9-6 9-6-9z M22 37v-4 M22 65v-4" stroke={ink} fill="none"/>:variant===1?<path d="M22 36c-8 7-9 14 0 23 9-9 8-16 0-23z M22 36v23" stroke={ink} fill="none"/>:variant===2?<><circle cx="22" cy="49" r="7" fill="none" stroke={ink}/><path d="M22 39v20 M12 49h20" stroke={ink}/></>:<path d="M16 38h12 M16 42h12 M16 48h12 M16 52h12 M16 58h12" stroke={ink}/>}
 </svg></button>
}
function JournalApp(){
 const [history,setHistory]=useState({past:[],present:[starter],future:[]});
 const [journalId,setJournalId]=useState('demo'),[pageId,setPageId]=useState('page-demo');
 const [color,setColor]=useState(themes.gothic.palette[0]);
 const journals=history.present,journal=journals.find(j=>j.id===journalId),page=journal?.pages.find(p=>p.id===pageId)||journal?.pages[0];
 const theme=themes[journal?.theme]||themes.gothic;
 const commit=fn=>setHistory(h=>({past:[...h.past.slice(-49),h.present],present:fn(h.present),future:[]}));
 const change=fn=>commit(js=>js.map(j=>j.id===journalId?fn(j):j));
 const update=fn=>page&&change(j=>editPage(j,page.id,fn));
 const open=j=>{setJournalId(j.id);setPageId(j.pages[0]?.id||'');setColor(themes[j.theme].palette[0])};
 const addJournal=()=>{const j=createJournal(uid(),new Date().getFullYear(),'Untitled reading journal','gothic',uid());commit(js=>[...js,j]);open(j)};
 const addPage=()=>{const p=createPage(uid());change(j=>({...j,pages:[...j.pages,p]}));setPageId(p.id)};
 const copyPage=()=>{const id=uid();change(j=>duplicatePage(j,page.id,id));setPageId(id)};
 const undo=()=>setHistory(h=>h.past.length?{past:h.past.slice(0,-1),present:h.past.at(-1),future:[h.present,...h.future]}:h);
 const redo=()=>setHistory(h=>h.future.length?{past:[...h.past,h.present],present:h.future[0],future:h.future.slice(1)}:h);
 return <main className={'journal-app '+(journal?.theme||'gothic')}>
 <header className="top"><div><div className="brand">INKBOUND <span>+</span></div><h1>Reading Journal</h1><p>Every story leaves a little magic behind.</p></div><button onClick={()=>setJournalId('')}>My journals</button></header>
 <p className="notice" role="status">Design prototype · synthetic data only · edits reset on refresh · no account connection</p>
 {!journal?<section className="journal-collection"><h2>Your journals</h2><div className="covers">{journals.map(j=><button className={'journal-cover '+j.theme} key={j.id} onClick={()=>open(j)}><span className="cover-symbol">{themes[j.theme].symbol}</span><strong>{j.title}</strong><span>{j.year}</span><small>{j.pages.length} pages</small></button>)}<button className="journal-cover new" onClick={addJournal}>＋<br/>New journal</button></div></section>:
 <div className="workspace">
 <aside className="sidebar"><h2>Journal</h2><label>Title<input value={journal.title} maxLength={70} onChange={e=>change(j=>({...j,title:e.target.value}))}/></label><label>Year<input type="number" min="1900" max="2100" value={journal.year} onChange={e=>{const n=Number(e.target.value);if(n>=1900&&n<=2100)change(j=>({...j,year:n}))}}/></label><label>Theme<select value={journal.theme} onChange={e=>{const t=e.target.value;setColor(themes[t].palette[0]);change(j=>({...j,theme:t}))}}>{Object.entries(themes).map(([k,t])=><option value={k} key={k}>{t.label}</option>)}</select></label><div className="section-head"><h2>Pages</h2><button onClick={addPage}>+ Add</button></div><ol className="page-list">{journal.pages.map((p,i)=><li key={p.id}><button aria-current={p.id===page?.id?'page':undefined} onClick={()=>setPageId(p.id)}><span>{String(i+1).padStart(2,'0')}</span>{p.title||'Untitled page'}</button></li>)}</ol></aside>
 <section className="editor">
 {page?<><div className="toolbar"><label>Page title<input value={page.title} maxLength={80} onChange={e=>update(p=>({...p,title:e.target.value}))}/></label><label>Book slots<select value={page.goal} onChange={e=>update(p=>setGoal(p,Number(e.target.value)))}>{[6,12,24,36,48,60,96,120].map(n=><option key={n}>{n}</option>)}</select></label><div className="actions"><button onClick={undo} disabled={!history.past.length}>Undo</button><button onClick={redo} disabled={!history.future.length}>Redo</button><button onClick={copyPage}>Duplicate</button><button disabled={journal.pages[0]?.id===page.id} onClick={()=>change(j=>movePage(j,page.id,-1))}>Move up</button><button disabled={journal.pages.at(-1)?.id===page.id} onClick={()=>change(j=>movePage(j,page.id,1))}>Move down</button><button onClick={()=>{if(confirm('Remove this prototype page? You can undo.'))change(j=>removePage(j,page.id))}}>Remove</button></div></div>
 <div className="palette"><span>Ink palette</span>{theme.palette.map(c=><button key={c} className="swatch" style={{background:c}} aria-label={'Select color '+c} aria-pressed={color===c} onClick={()=>setColor(c)}/>)}<label className="custom-color">Custom<input type="color" aria-label="Custom color" value={color||'#ffffff'} onChange={e=>setColor(e.target.value)}/></label><button aria-pressed={color===null} onClick={()=>setColor(null)}>Eraser</button></div>
 <article className="paper"><div className="paper-border"><div className="ornament">{theme.symbol} ─── ✧ ─── {theme.symbol}</div><div className="year">{journal.year} · READING JOURNAL</div><h2>{page.title||'Coloring bookshelf'}</h2><p className="subtitle">A shelf full of stories, one color at a time.</p><div className="progress"><strong>{countColors(page)}</strong> / {page.goal} books colored <span className="progress-track"><span style={{width:countColors(page)/page.goal*100+'%'}}/></span></div>
 <div className="shelves">{Array.from({length:Math.ceil(page.goal/8)},(_,row)=><div className="shelf" key={row}><div className="books">{Array.from({length:Math.min(8,page.goal-row*8)},(_,i)=>{const n=row*8+i;return <Spine key={n} slot={n} color={page.colors[n]} onClick={()=>update(p=>colorSlot(p,n,color))}/>})}</div><div className="ledge"/></div>)}</div><div className="paper-footer">INKBOUND · A little more magic on every page.</div></div></article>
 <p className="help">Color any spine with your chosen ink, or erase it. Changing the slot count preserves hidden colors. This is creative progress, not recorded reading progress.</p></>:<div className="empty"><h2>A blank journal awaits</h2><button onClick={addPage}>Add a coloring bookshelf</button><button onClick={undo} disabled={!history.past.length}>Undo</button></div>}
 </section></div>}
 </main>;
}
createRoot(document.getElementById('root')).render(<JournalApp/>);
