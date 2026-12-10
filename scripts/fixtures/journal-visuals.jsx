import React,{useState,useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {createPage,createJournal,createNotePage,editPage,setGoal,colorSlot,countColors,movePage,duplicatePage,removePage,spreadFor,nextPageId,resumePageId,toggleBookmark,setPaper,createTemplatePage,linkBook,editBookJournalField,removeJournal} from './journal-model.mjs';
import './journal-visuals.css';
import {demoBooks,getDemoBook} from './journal-demo-books.mjs';
import {FIXTURE_KEY,loadFixture,saveFixture} from './journal-fixture-storage.mjs';
if(!import.meta.env.DEV || ['VITE_FIREBASE_API_KEY','VITE_FIREBASE_PROJECT_ID','VITE_FIREBASE_AUTH_DOMAIN','VITE_FIREBASE_APP_ID'].some(k=>Boolean(import.meta.env[k]))) throw new Error('Journal fixture requires development mode with Firebase configuration disabled.');
const themes={gothic:{label:'Midnight Library',palette:['#573c64','#395269','#a67649','#577064','#914a55','#bdac81']},academia:{label:'Old Library',palette:['#7e4737','#47614b','#a47a47','#374d63','#80665a','#bda68a']}};
const uid=()=>crypto.randomUUID();
const templates=[
 {id:'book',title:'Book journal',description:'A book record with your own thoughts and favorite moments.'},
 {id:'reflection',title:'Reading reflections',description:'Lined pages for thoughts, quotes and memories.'},
 {id:'tracker',title:'Reading tracker',description:'A numbered, colorable reading challenge.'},
 {id:'blank',title:'Blank page',description:'An unruled page for your own words.'}
];
const fonts={serif:'Georgia, serif',classic:'Palatino, Georgia, serif',sans:'system-ui, sans-serif'};
const starter=createJournal('demo',2026,'Between the Pages','gothic','page-demo');
starter.pages[0]={...starter.pages[0],title:'A year of stories',goal:36,colors:{0:'#573c64',1:'#395269',4:'#a67649',7:'#577064',8:'#914a55',12:'#bdac81',15:'#395269'}};
starter.pages.push({...createNotePage('reflection-demo','Between the lines'),text:'Some stories stay with us long after the last page.\n\nThis year, I want to make more time for the books that make me forget the world outside.'});
function formatDate(value){return value?new Date(value+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}):'Not recorded'}
function BookJournal({page,update,activate}){
 const book=getDemoBook(page.bookId);
 const select=e=>{const id=e.target.value||null;if(id===page.bookId)return;if(page.bookId&&[page.text,page.characters,page.favoriteQuote,page.notes].some(Boolean)&&!confirm('Change the linked book? Your journal writing will be kept.'))return;activate();update(p=>linkBook(p,id))};
 const fields=[['text','My reflections','What stayed with you?',4000],['characters','Favorite characters','Names, moments, reasons…',1000],['favoriteQuote','A quote to remember','Write a favorite passage…',1500],['notes','Notes in the margins','Anything else worth keeping…',4000]];
 return <div className="book-entry">
 <label className="book-select">Choose a book from the demo library<select aria-label="Choose a demo book" value={page.bookId||''} onChange={select}><option value="">Choose a book</option>{page.bookId&&!book&&<option value={page.bookId}>Previously linked book (unavailable)</option>}{demoBooks.map(b=><option key={b.id} value={b.id}>{b.title} — {b.author}</option>)}</select></label>
 {book?<><div className="book-record"><div className="book-cover" style={{background:book.cover}} aria-label={'Decorative sample cover for '+book.title}><span>FICTIONAL EDITION</span><strong>{book.title}</strong><small>{book.author}</small></div><div className="book-facts"><h3>{book.title}</h3><p>{book.author}</p><div className="book-rating" aria-label={book.rating===null?'Not rated':book.rating+' out of 5 stars'}>{book.rating===null?'Not rated':<><span aria-hidden="true">{'★'.repeat(Math.floor(book.rating))}{book.rating%1?'½':''}</span> <small>{book.rating}/5</small></>}</div><dl><div><dt>Started</dt><dd>{formatDate(book.start)}</dd></div><div><dt>Finished</dt><dd>{formatDate(book.finish)}</dd></div><div><dt>Format</dt><dd>{book.format}</dd></div></dl></div></div>{(book.review||book.quote)&&<details className="library-excerpts"><summary>From your library · read only</summary>{book.review&&<p><strong>Review:</strong> {book.review}</p>}{book.quote&&<p><strong>Saved quote:</strong> “{book.quote}”</p>}</details>}</>:<p className="book-unlinked">{page.bookId?'The linked book is unavailable. Your writing remains here.':'Choose a book above to bring its reading details into this page.'}</p>}
 <div className="book-writing">{fields.map(([key,label,placeholder,max])=><label key={key}>{label}<textarea aria-label={label} placeholder={placeholder} value={page[key]} maxLength={max} onFocus={activate} onChange={e=>update(p=>editBookJournalField(p,key,e.target.value))} style={{fontFamily:fonts[page.font]||fonts.serif}} className={'entry-writing paper-'+(page.paper||'lined')} rows={key==='text'?4:2}/></label>)}</div><p className="entry-footnote">Library details are read-only. Your writing belongs to this journal page.</p>
 </div>
}
function Page({page,index,journal,active,activate,update,color}){
 const tracking=page.template==='coloring-shelf',bookEntry=page.template==='book-journal';
 return <article className={'leaf '+(active?'active':'')} aria-label={'Journal page '+(index+1)}>
 <div className="leaf-inner">
 <button type="button" className={"ribbon "+(page.bookmarked?"marked":"")} aria-label={(page.bookmarked?"Remove bookmark from page ":"Bookmark page ")+(index+1)} aria-pressed={Boolean(page.bookmarked)} onClick={()=>update(toggleBookmark)} title={page.bookmarked?"Remove bookmark":"Bookmark this page"}/>
 <div className="running-head"><span>{journal.title||'My journal'}</span><span>{journal.year}</span></div>
 <div className="page-heading"><div className="kicker">{tracking?'READING CHALLENGE':bookEntry?'A BOOK REMEMBERED':'PERSONAL REFLECTIONS'}</div><h2>{page.title||'Untitled page'}</h2><div className="rule"><span>◆</span></div></div>
 {tracking?<><p className="page-intro">One small mark for every story you make your own.</p><div className="tracker"><strong>{countColors(page)}</strong><span>of {page.goal} colored</span></div><div className="slots">{Array.from({length:page.goal},(_,n)=><button type="button" key={n} className={'slot '+(page.colors[n]?'filled':'')} style={page.colors[n]?{background:page.colors[n]}:undefined} onClick={()=>{activate();update(p=>colorSlot(p,n,color))}} aria-label={'Color slot '+(n+1)+(page.colors[n]?' (colored)':'')}><span>{String(n+1).padStart(2,'0')}</span></button>)}</div><p className="page-note">A creative record, separate from your reading history.</p></>:bookEntry?<BookJournal page={page} update={update} activate={activate}/>:<><p className="page-intro">Thoughts, favorite moments, and things worth remembering.</p><textarea className={'writing paper-'+(page.paper||'lined')} style={{fontFamily:fonts[page.font]||fonts.serif}} aria-label={page.title||'Reading reflections'} placeholder="Begin writing here…" value={page.text||''} maxLength={4000} onFocus={activate} onChange={e=>update(p=>({...p,text:e.target.value}))}/></>}
 <div className="leaf-footer"><button className="edit-leaf" type="button" onClick={activate}>{active?'Editing this page':'Edit page'}</button><span>{String(index+1).padStart(2,'0')}</span></div>
 </div></article>
}
// Storage access can itself throw (private mode or browser policy).
const storage={getItem:key=>window.localStorage.getItem(key),setItem:(key,value)=>window.localStorage.setItem(key,value)};
function JournalApp(){
 const [boot]=useState(()=>loadFixture(storage,FIXTURE_KEY,starter));
 const [history,setHistory]=useState(()=>({past:[],present:boot.snapshot?.journals||[],future:[]}));
 const historyRef=useRef(history),rawRef=useRef(boot.raw),rememberedRef=useRef(boot.snapshot?.remembered||{});
 const [saveState,setSaveState]=useState(boot.error?'blocked':boot.raw===null?'new':'saved');
 const [saveError,setSaveError]=useState(boot.error||'');
 const blockedRef=useRef(Boolean(boot.error));
 const [remembered,setRemembered]=useState(rememberedRef.current);
 useEffect(()=>{const changed=e=>{if(e.key===FIXTURE_KEY||e.key===null){blockedRef.current=true;setSaveState('blocked');setSaveError('Journal storage changed in another tab. Reload to continue.')}};window.addEventListener('storage',changed);return()=>window.removeEventListener('storage',changed)},[]);
 const persist=(h,r)=>{
  if(blockedRef.current)return false;
  try{rawRef.current=saveFixture(storage,FIXTURE_KEY,rawRef.current,{version:1,journals:h.present,remembered:r});historyRef.current=h;rememberedRef.current=r;setHistory(h);setRemembered(r);setSaveState('saved');setSaveError('');return true}
  catch(e){blockedRef.current=true;setSaveState('blocked');setSaveError(e.message||'Unable to save journal. Changes were not applied. Reload to continue.');return false}
 };
 const [journalId,setJournalId]=useState(''),[pageId,setPageId]=useState('page-demo'),[color,setColor]=useState(themes.gothic.palette[0]),[view,setView]=useState('spread'),[settings,setSettings]=useState(false);
 const [picker,setPicker]=useState(false),[turn,setTurn]=useState(0);
 const [narrow,setNarrow]=useState(()=>window.matchMedia('(max-width:800px)').matches);
 useEffect(()=>{const mq=window.matchMedia('(max-width:800px)');const change=()=>setNarrow(mq.matches);mq.addEventListener('change',change);return()=>mq.removeEventListener('change',change)},[]);
 const single=view==='single'||narrow;
 const journals=history.present,journal=journals.find(j=>j.id===journalId),page=journal?.pages.find(p=>p.id===pageId)||journal?.pages[0],theme=themes[journal?.theme]||themes.gothic;
 const commit=fn=>{const h=historyRef.current;return persist({past:[...h.past.slice(-49),h.present],present:fn(h.present),future:[]},rememberedRef.current)};
 const remember=(jid,id)=>{if(!jid||rememberedRef.current[jid]===id)return true;return persist(historyRef.current,{...rememberedRef.current,[jid]:id??null})};
 const change=fn=>commit(js=>js.map(j=>j.id===journalId?fn(j):j));
 const update=(id,fn)=>change(j=>editPage(j,id,fn));
 const open=j=>{const id=resumePageId(j.pages,rememberedRef.current[j.id]);if(!remember(j.id,id))return;setJournalId(j.id);setPageId(id||'');setColor(themes[j.theme].palette[0]);setSettings(false);setPicker(false)};
 const close=()=>{if(journal)remember(journal.id,page?.id??null);setJournalId('');setSettings(false);setPicker(false)};
 const turnTo=(id)=>{if(id&&remember(journalId,id)){setPageId(id);setTurn(t=>t+1)}};
 const turnBy=(direction)=>{if(page)turnTo(nextPageId(journal.pages,page.id,direction,single))};
 const deleteJournal=j=>{
  if(!confirm('Delete "'+(j.title||'Untitled journal')+'" and its '+j.pages.length+' page(s)? You can undo until this browser session is reloaded.'))return;
  if(commit(js=>removeJournal(js,j.id))&&journalId===j.id){setJournalId('');setSettings(false);setPicker(false)}
 };
 const addJournal=()=>{const j=createJournal(uid(),new Date().getFullYear(),'Untitled reading journal','gothic',uid());j.pages[0].title='A year of stories';j.pages.push(createNotePage(uid()));if(commit(js=>[...js,j]))open(j)};
 const addPage=kind=>{const p=createTemplatePage(uid(),kind);if(change(j=>({...j,pages:[...j.pages,p]}))){setPicker(false);turnTo(p.id)}};
 const copyPage=()=>{const id=uid();if(change(j=>duplicatePage(j,page.id,id)))turnTo(id)};
 const undo=()=>{const h=historyRef.current;if(h.past.length)persist({past:h.past.slice(0,-1),present:h.past.at(-1),future:[h.present,...h.future]},rememberedRef.current)};
 const redo=()=>{const h=historyRef.current;if(h.future.length)persist({past:[...h.past,h.present],present:h.future[0],future:h.future.slice(1)},rememberedRef.current)};
 const shown=journal&&page?spreadFor(journal.pages,page.id,single):[];
 const first=journal&&shown.length?journal.pages.findIndex(p=>p.id===shown[0].id):0;
 const canNext=journal&&first+shown.length<journal.pages.length;
 return <main className={'journal-app '+(journal?.theme||'gothic')}>
 <header className="top"><div><div className="brand">INKBOUND <span>+</span> / THE READING JOURNAL</div><h1>{journal?journal.title||'Untitled journal':'Your journals'}</h1><p>{journal?'A private place for the stories that stay with you.':'A collection of years, memories and stories.'}</p></div>{journal&&<button onClick={close}>Close journal</button>}</header>
 <p className="notice">Design prototype · book journal / side settings · local browser storage only · no account connection</p>
 <div className={'save-status '+saveState} role="status">{saveState==='saved'?'Saved on this browser':saveState==='new'?'New demo · saves when you open or edit a journal':'Editing paused — '+saveError}{saveState==='blocked'&&<button onClick={()=>window.location.reload()}>Reload</button>}</div>
 {saveState==='blocked'&&!journal?<section className="empty"><h2>Journal storage needs attention</h2><p>Saved data has not been intentionally cleared or replaced. Reload to check the stored journal.</p></section>:!journal?<section className="collection"><div className="collection-actions"><button disabled={!history.past.length} onClick={undo}>Undo</button><button disabled={!history.future.length} onClick={redo}>Redo</button></div><div className="covers">{journals.map(j=><div className="journal-item" key={j.id}><button className={'journal-cover '+j.theme} onClick={()=>open(j)}><span className="cover-line">INKBOUND / THE READING JOURNAL</span><div className="cover-rule"/><strong>{j.title}</strong><span className="cover-year">{j.year}</span><small>{j.pages.length} pages · {remembered[j.id]?"Resume journal":"Open journal"}</small></button><button className="delete-journal" disabled={saveState==='blocked'} aria-label={'Delete '+(j.title||'Untitled journal')} onClick={()=>deleteJournal(j)}>Delete journal</button></div>)}<button className="journal-cover new" onClick={addJournal}>＋<br/>New journal</button></div></section>:
 <><nav className="book-nav" aria-label="Journal controls"><div className="nav-group"><button onClick={()=>turnBy(-1)} disabled={!page||first===0}>‹ Previous</button><span aria-live="polite">{shown.length?'Pages '+(first+1)+(shown.length>1?'–'+(first+shown.length):'')+' of '+journal.pages.length:'No pages'}</span><button onClick={()=>turnBy(1)} disabled={!canNext}>Next ›</button></div><div className="nav-group"><button aria-pressed={!single} disabled={narrow} onClick={()=>setView('spread')}>Open book</button><button aria-pressed={single} onClick={()=>setView('single')}>Single page</button><button aria-expanded={picker} onClick={()=>setPicker(p=>!p)}>+ Add page</button><button aria-expanded={settings} onClick={()=>setSettings(v=>!v)}>Journal settings</button></div></nav>
 {picker&&<section className="template-picker" aria-label="Choose a page template"><div className="picker-heading"><h2>Choose a page</h2><button onClick={()=>setPicker(false)}>Close</button></div><div className="template-options">{templates.map(t=><button key={t.id} onClick={()=>addPage(t.id)}><div className={'mini-page '+t.id} aria-hidden="true"><span/><span/><span/><span/></div><strong>{t.title}</strong><small>{t.description}</small></button>)}</div></section>}
 {journal.pages.some(p=>p.bookmarked)&&<nav className="bookmark-tabs" aria-label="Bookmarked pages">{journal.pages.filter(p=>p.bookmarked).map(p=><button key={p.id} onClick={()=>turnTo(p.id)}>{p.title||'Untitled page'}</button>)}</nav>}
 <div className={'journal-workspace '+(settings?'with-settings':'')}><div className="journal-reading-area">
 <div className={'desk '+(single?'single':'spread')}>
 {shown.length?<div className="bound-book"><div key={turn} className="turn-sheen" aria-hidden="true"/>{shown.map(p=><Page key={p.id} page={p} index={journal.pages.indexOf(p)} journal={journal} active={page?.id===p.id} activate={()=>turnTo(p.id)} update={fn=>update(p.id,fn)} color={color}/>)}{!single&&shown.length===1&&<article className="leaf blank"><div className="leaf-inner"><p>More stories await.</p><button onClick={()=>setPicker(true)}>Add a page</button></div></article>}{first>0&&<button className="page-corner prev" aria-label="Previous page" onClick={()=>turnBy(-1)}>‹</button>}{canNext&&<button className="page-corner next" aria-label="Next page" onClick={()=>turnBy(1)}>›</button>}</div>:<div className="empty"><h2>A blank journal awaits</h2><button onClick={()=>setPicker(true)}>Add a page</button></div>}
 </div>
 <div className="under-book"><div className="palette"><span>Tracker palette</span>{theme.palette.map(c=><button className="swatch" key={c} style={{background:c}} aria-label={'Select ink '+c} aria-pressed={color===c} onClick={()=>setColor(c)}/>)}<label className="custom-color">Custom<input type="color" aria-label="Custom ink" value={color||'#ffffff'} onChange={e=>setColor(e.target.value)}/></label><button aria-pressed={color===null} onClick={()=>setColor(null)}>Eraser</button></div><div className="nav-group"><button disabled={!history.past.length} onClick={undo}>Undo</button><button disabled={!history.future.length} onClick={redo}>Redo</button></div></div>
 </div>{settings&&<aside className="settings" aria-label="Journal settings"><div className="settings-heading"><h2>Journal settings</h2><button onClick={()=>setSettings(false)}>Close</button></div><div><h2>Journal details</h2><label>Journal title<input value={journal.title} maxLength={70} onChange={e=>change(j=>({...j,title:e.target.value}))}/></label><label>Year<input type="number" min="1900" max="2100" value={journal.year} onChange={e=>{const n=Number(e.target.value);if(n>=1900&&n<=2100)change(j=>({...j,year:n}))}}/></label><label>Theme<select value={journal.theme} onChange={e=>{const t=e.target.value;setColor(themes[t].palette[0]);change(j=>({...j,theme:t}))}}>{Object.entries(themes).map(([k,t])=><option key={k} value={k}>{t.label}</option>)}</select></label><button className="delete-journal" disabled={saveState==='blocked'} onClick={()=>deleteJournal(journal)}>Delete journal</button></div><div><h2>Contents</h2><ol className="page-list">{journal.pages.map((p,i)=><li key={p.id}><button aria-current={page?.id===p.id?'page':undefined} onClick={()=>turnTo(p.id)}>{String(i+1).padStart(2,'0')} · {p.title||'Untitled'}</button></li>)}</ol><div className="nav-group"><button onClick={()=>setPicker(true)}>+ Choose a page</button></div></div>{page&&<div><h2>Selected page</h2><label>Page title<input value={page.title} maxLength={80} onChange={e=>update(page.id,p=>({...p,title:e.target.value}))}/></label>{page.template!=='coloring-shelf'&&<><label>Paper style<select value={page.paper||'lined'} onChange={e=>update(page.id,p=>setPaper(p,e.target.value))}><option value="lined">Lined</option><option value="dotted">Dotted</option><option value="blank">Blank</option></select></label><label>Writing font<select value={page.font||'serif'} onChange={e=>update(page.id,p=>({...p,font:e.target.value}))}><option value="serif">Literary serif</option><option value="classic">Classic book</option><option value="sans">Clean print</option></select></label></>}{page.template==='coloring-shelf'&&<label>Tracker size<select value={page.goal} onChange={e=>update(page.id,p=>setGoal(p,Number(e.target.value)))}>{[6,12,24,36,48,60,96,120].map(n=><option key={n}>{n}</option>)}</select></label>}<div className="nav-group"><button onClick={copyPage}>Duplicate</button><button disabled={journal.pages[0]?.id===page.id} onClick={()=>change(j=>movePage(j,page.id,-1))}>Move up</button><button disabled={journal.pages.at(-1)?.id===page.id} onClick={()=>change(j=>movePage(j,page.id,1))}>Move down</button><button onClick={()=>{if(confirm('Remove this prototype page? You can undo.'))change(j=>removePage(j,page.id))}}>Remove</button></div></div>}</aside>}</div>
 <footer className="help">Write directly on the paper, bookmark favorite pages or add a new template. Journal settings contains writing and page options.</footer></>}
 </main>;
}
createRoot(document.getElementById('root')).render(<JournalApp/>);
