// Fictional fixture data, not reader records. Covers are typography and CSS.
export const demoBooks=Object.freeze([
 Object.freeze({id:'demo-ink',title:'The House of Ink',author:'Mara Vale',start:'2026-10-02',finish:'2026-10-06',rating:5,format:'Ebook',cover:'#4b354b',review:'A beautifully atmospheric mystery.',quote:'Every locked door has a story.'}),
 Object.freeze({id:'demo-orchard',title:'The Winter Orchard',author:'Elin Wren',start:'2026-11-12',finish:'2026-11-19',rating:4.5,format:'Paperback',cover:'#3e5149',review:'A quiet story that grew on me.',quote:'Even winter keeps a promise.'}),
 Object.freeze({id:'demo-clock',title:'The Clockmaker’s Archive',author:'Rowan Finch',start:'2026-12-01',finish:'2026-12-05',rating:null,format:'Audiobook',cover:'#3c465c',review:'',quote:''}),
 Object.freeze({id:'demo-moon',title:'Letters to the Moon',author:'Celia North',start:'2026-12-08',finish:null,rating:null,format:'Ebook',cover:'#755442',review:'',quote:''})
]);
export const getDemoBook=id=>demoBooks.find(b=>b.id===id);
