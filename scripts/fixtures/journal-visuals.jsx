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
// Original, deterministic vector illustrations. Each book remains an independent
// accessible button; decorations have no effect on reading or coloring totals.
function Spine({slot,color,onClick}){
 const height=72+(slot*17%31),width=26+(slot*11%19),variant=slot%7;
 const ink=color?'#f2e2c3':'#79664f';
 const x=(48-width)/2,y=106-height;
 const lean=slot%8===5?-7:slot%8===7?5:0;
 return <button className="spine" type="button" style={{flex:width, '--lean':lean+'deg'}} aria-label={'Book '+(slot+1)+(color?' colored':' uncolored')} onClick={onClick} title={'Color book '+(slot+1)}>
 <svg viewBox="0 0 48 110" aria-hidden="true">
 <g transform={'rotate('+lean+' 24 106)'}>
 <rect x={x} y={y} width={width} height={height} rx="2" fill={color||'var(--blank-book)'} stroke="var(--book-line)" strokeWidth="1.3"/>
 <rect x={x+3} y={y+3} width={width-6} height={height-6} rx="1" fill="none" stroke={ink} strokeWidth=".6" opacity=".8"/>
 <path d={'M'+(x+1)+' '+(y+9)+' H'+(x+width-1)+' M'+(x+1)+' '+(y+13)+' H'+(x+width-1)+' M'+(x+1)+' 96 H'+(x+width-1)+' M'+(x+1)+' 100 H'+(x+width-1)} stroke={ink} strokeWidth="1.3"/>
 <path d={'M'+(x+4)+' '+(y+15)+' V94'} stroke={ink} strokeWidth=".6" opacity=".6"/>
 <g stroke={ink} fill="none" strokeWidth="1.05" transform="translate(24 58)">
 {variant===0?<><path d="M0-14 8 0 0 14-8 0Z M0-9 5 0 0 9-5 0Z"/><circle r="2"/></>:variant===1?<><path d="M0 16V-17 M0-7Q-14-16-9-2Q-4 2 0 0 M0 2Q14-9 9 5Q4 9 0 9 M0 10Q-12 0-8 11Q-4 15 0 13"/><path d="M-5-18Q0-24 5-18"/></>:variant===2?<><circle r="8"/><path d="M0-13V13 M-13 0H13 M-6-6 6 6 M6-6-6 6"/></>:variant===3?<><path d="M-9-14H9V14H-9Z M-6-10H6 M-6-6H6 M-5 4H5 M-7 8H7"/><path d="M-3 0 0-3 3 0 0 3Z"/></>:variant===4?<><path d="M4-13A13 13 0 1 0 4 13A10 10 0 0 1 4-13Z"/><path d="M5-8V0 M1-4H9 M4 7h5"/></>:variant===5?<><path d="M-9 11Q-14-2 0-13Q14-2 9 11Z M-6 7Q0-3 6 7 M0-13V15"/><circle cy="0" r="2"/></>:<><path d="M-8-14Q0-7 8-14V14Q0 7-8 14Z M-5-8 5 8 M5-8-5 8"/><circle r="3"/></>}
 </g>
 <path d={'M'+(x+5)+' '+(y+18)+' V90'} stroke="#fff" strokeWidth=".8" opacity=".22"/>
 </g></svg></button>
}
function ShelfAccent({kind}){
 return <svg className="shelf-accent" viewBox="0 0 56 110" aria-hidden="true" stroke="var(--illustration-ink)" strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round">
 {kind==='plant'?<><path d="M19 80H45L41 106H23Z" fill="var(--accent-fill)"/><path d="M17 80H47V85H17Z" fill="var(--decor-light)"/><path d="M32 80V31 M32 60Q7 34 11 57Q19 70 32 68 M32 49Q51 21 51 45Q45 60 32 59 M32 39Q16 14 19 34Q22 44 32 48 M32 36Q36 6 43 22Q43 34 32 44" fill="var(--leaf-fill)"/></>:kind==='candle'?<><path d="M9 105H46 M15 105Q27 96 29 89Q31 96 41 105" fill="var(--accent-fill)"/><rect x="20" y="51" width="17" height="39" rx="3" fill="var(--decor-light)"/><path d="M20 57Q26 69 28 57Q32 51 37 61" fill="none"/><path d="M28 51V43 M29 43Q16 32 30 17Q42 34 29 43Z" fill="#d0a05a"/></>:kind==='bottle'?<><path d="M19 42H37V54Q50 66 46 102Q28 110 10 102Q6 66 19 54Z" fill="var(--leaf-fill)"/><path d="M19 42V33H37V42Z" fill="var(--accent-fill)"/><path d="M16 72H40V92H16Z" fill="var(--decor-light)"/><path d="M28 75L34 82 28 89 22 82Z" fill="none"/></>:<><path d="M7 104H49V98H7Z" fill="var(--accent-fill)"/><path d="M15 98V48Q28 26 41 48V98Z" fill="var(--decor-light)"/><circle cx="28" cy="59" r="10" fill="none"/><path d="M28 52V59L33 62 M19 83H37 M23 88H33" fill="none"/></>}
 </svg>
}
function Bookcase({page,theme,update,color}){
 const kinds=theme==='gothic'?['candle','bottle','plant','clock']:['plant','clock','candle','bottle'];
 return <div className="bookcase">
 <svg className="case-crest" viewBox="0 0 600 64" aria-hidden="true"><path d="M3 62V45Q115 44 190 25Q250 10 300 3Q350 10 410 25Q485 44 597 45V62Z" fill="var(--case-wood)" stroke="var(--illustration-ink)" strokeWidth="2"/><path d="M14 54Q130 52 202 34Q260 18 300 12Q340 18 398 34Q470 52 586 54" fill="none" stroke="var(--case-gold)" strokeWidth="1.5"/><g fill="none" stroke="var(--case-gold)" strokeWidth="1.7"><path d="M300 25L310 39 300 53 290 39Z M283 40Q259 25 235 39Q264 54 283 40 M317 40Q341 25 365 39Q336 54 317 40"/><circle cx="300" cy="39" r="3"/></g></svg>
 <div className="case-body"><div className="case-post left"/><div className="case-post right"/>
 {Array.from({length:Math.ceil(page.goal/8)},(_,row)=><div className="shelf" key={row}>
 <div className="shelf-interior"><div className="books">
 {row%2===0&&<ShelfAccent kind={kinds[row%4]}/>}
 {Array.from({length:Math.min(8,page.goal-row*8)},(_,i)=>{const n=row*8+i;return <Spine key={n} slot={n} color={page.colors[n]} onClick={()=>update(p=>colorSlot(p,n,color))}/>})}
 {row%2===1&&<ShelfAccent kind={kinds[row%4]}/>}
 </div></div><div className="ledge"/></div>)}</div>
 <div className="case-plinth"/><div className="case-feet"><span/><span/></div></div>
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
 <Bookcase page={page} theme={journal.theme} update={update} color={color}/><div className="paper-footer">INKBOUND · A little more magic on every page.</div></div></article>
 <p className="help">Color any spine with your chosen ink, or erase it. Changing the slot count preserves hidden colors. This is creative progress, not recorded reading progress.</p></>:<div className="empty"><h2>A blank journal awaits</h2><button onClick={addPage}>Add a coloring bookshelf</button><button onClick={undo} disabled={!history.past.length}>Undo</button></div>}
 </section></div>}
 </main>;
}
createRoot(document.getElementById('root')).render(<JournalApp/>);
