/**
 * The part of computer use that works inside a web page. It runs in a world of its own: the page's scripts can neither see nor change it.
 * Looking, checking and acting happen in one piece of JavaScript, so the page cannot change between the check and the click.
 * The tree has the same form as the one of the Mac helper (native/hands.swift), so one engine serves both.
 */
(base=>{
if(globalThis.__nc)return true;
let next=base,seq=1,last=performance.now(),leaving=0;
const ids=new WeakMap(),runs=new WeakMap(),els=new Map(),prints=new Map(),told=new Map(),watched=new WeakSet();
const err=(code,message)=>Object.assign(new Error(message),{code}),clean=s=>String(s??'').replace(/[\uE000-\uF8FF\u200B-\u200F\u2060\uFEFF\uFFFC\u00AD]/g,'').replace(/\s+/g,' ').trim(),cap=(s,n)=>s.length>n?s.slice(0,n):s;
const bump=()=>{seq++;last=performance.now();};
const watch=root=>{if(watched.has(root))return;watched.add(root);new MutationObserver(bump).observe(root,{subtree:true,childList:true,attributes:true,characterData:true});
  for(const t of ['input','change','load','scroll','toggle'])root.addEventListener(t,bump,true);};
watch(document);
// A click can send the page away, and the old page stays visible until the new one arrives. The engine must not act on it any more.
const goes=()=>{leaving=performance.now();};
addEventListener('beforeunload',goes);addEventListener('pageshow',()=>{leaving=0;});
globalThis.navigation?.addEventListener('navigate',e=>{if(!e.hashChange&&!e.downloadRequest&&!e.destination.sameDocument&&/^https?:|^file:/.test(e.destination.url))goes();});
globalThis.navigation?.addEventListener('navigateerror',()=>{leaving=0;});

const number=(el,map=ids)=>{let i=map.get(el);if(!i){i=next++;map.set(el,i);els.set(i,new WeakRef(el));if(els.size>60000)for(const [k,r] of els)if(!r.deref())for(const m of [els,prints,told])m.delete(k);}return i;};
/** A piece of text has no element of its own. It gets the number of its place: the second text in this paragraph. */
const numberRun=(el,k)=>{let l=runs.get(el);if(!l)runs.set(el,l=[]);if(!l[k]){l[k]=next++;els.set(l[k],new WeakRef(el));}return l[k];};

// ---------------------------------------------------------------- what an element is
const ROLE={button:'AXButton',link:'AXLink',checkbox:'AXCheckBox',menuitemcheckbox:'AXCheckBox',switch:'AXCheckBox',radio:'AXRadioButton',menuitemradio:'AXRadioButton',tab:'tab',menuitem:'AXMenuItem',option:'AXMenuItem',treeitem:'AXMenuItem',slider:'AXSlider',
  textbox:'AXTextArea',searchbox:'AXTextField',dialog:'dialog',alertdialog:'dialog',table:'AXTable',grid:'AXTable',treegrid:'AXTable',row:'AXRow',heading:'AXHeading',img:'AXImage',progressbar:'AXProgressIndicator'};
const SKIP=new Set(['script','style','noscript','template','head','meta','link','title','datalist','base','source','track','param','col','colgroup','br','wbr','hr']);
const PRESSED=new Set(['AXButton','AXLink','AXCheckBox','AXRadioButton','AXMenuItem','AXPopUpButton','tab']),FIELDS=new Set(['AXTextField','AXTextArea']),ACTIVE=new Set([...PRESSED,...FIELDS,'AXSlider']);
const plainInput=new Set(['text','search','email','url','tel','number','password','date','time','datetime-local','month','week','color','file','']);
const roleOf=el=>{
  const tag=el.localName;
  if(tag==='input'){const t=el.type;if(t==='hidden')return null;if(t==='checkbox')return 'AXCheckBox';if(t==='radio')return 'AXRadioButton';if(t==='range')return 'AXSlider';if(/^(button|submit|reset|image)$/.test(t))return 'AXButton';return plainInput.has(t)?'AXTextField':'AXTextField';}
  if(tag==='textarea')return 'AXTextArea';
  if(tag==='select')return 'AXPopUpButton';
  if(el.isContentEditable&&!el.parentElement?.isContentEditable)return 'AXTextArea';
  const r=(el.getAttribute('role')??'').trim().split(/\s+/)[0];
  if(r==='combobox'||r!=='menuitem'&&/^listbox$/.test(el.getAttribute('aria-haspopup')??''))return 'AXPopUpButton';
  if(r&&ROLE[r]&&!(r==='textbox'))return ROLE[r];
  if(r==='presentation'||r==='none')return null;
  if(tag==='a')return el.hasAttribute('href')?'AXLink':null;
  if(tag==='button'||tag==='summary')return 'AXButton';
  if(tag==='dialog')return 'dialog';
  if(tag==='table')return 'AXTable';if(tag==='tr')return 'AXRow';
  if(/^h[1-6]$/.test(tag))return 'AXHeading';
  if(tag==='img')return 'AXImage';
  if(tag==='canvas')return 'AXImage';
  if(tag==='progress'||tag==='meter')return 'AXProgressIndicator';
  return null;
};
const HOT='a,button,input,select,textarea,summary,table,tr,dialog,iframe,canvas,img[alt]:not([alt=""]),h1,h2,h3,h4,h5,h6,[role],[onclick],[tabindex],[contenteditable],[aria-haspopup]';
const off=el=>el.matches(':disabled')||el.getAttribute('aria-disabled')==='true'||!!el.closest('[inert]');
const secret=el=>el.localName==='input'&&(el.type==='password'||/password|one-time-code/i.test(el.autocomplete??''));
// Web components draw their content through slots. These three follow the page as it is drawn and not as it is written.
const up=n=>n.assignedSlot??n.parentElement??(n.getRootNode() instanceof ShadowRoot?n.getRootNode().host:null);
const inside_=el=>{if(el.shadowRoot)return [...el.shadowRoot.childNodes];if(el.localName==='slot'){const a=el.assignedNodes({flatten:true});if(a.length)return a;}return el.childNodes;};
const flat=(n,out=[])=>{if(n.nodeType===3)out.push(n.data);else if(n.nodeType===1&&!SKIP.has(n.localName)&&n.localName!=='svg'){const d=getComputedStyle(n).display;if(d!=='none'){const block=!/^(inline|contents)$/.test(d);if(block)out.push(' ');for(const c of inside_(n))flat(c,out);if(block)out.push(' ');}}return out;};
const drawn=el=>el.checkVisibility()||getComputedStyle(el).display==='contents';
const shownText=el=>{if(!el.firstElementChild&&!el.shadowRoot)return clean(el.textContent);const t=el.shadowRoot||el.querySelector('slot')?'':clean(el.innerText);return t||clean(flat(el).join(''));};
const nameOf=(el,role)=>{
  const by=el.getAttribute('aria-labelledby');if(by){const t=clean(by.split(/\s+/).map(i=>el.getRootNode().getElementById?.(i)?.textContent??'').join(' '));if(t)return t;}
  const a=clean(el.getAttribute('aria-label'));if(a)return a;
  if(el.labels?.length){const t=clean([...el.labels].map(l=>{if(!l.contains(el)&&!l.querySelector('input,select,textarea,button'))return l.innerText||l.textContent;let s='';const w=document.createTreeWalker(l,4);for(let n;n=w.nextNode();)if(!n.parentElement.closest('select,textarea,button,option,script,style'))s+=n.data+' ';return s;}).join(' '));if(t)return t.replace(/\s*[:*]+$/,'');}
  if(el.localName==='input'&&role==='AXButton')return clean(el.value||el.alt||(el.type==='submit'?'Submit':el.type));
  if(FIELDS.has(role)||role==='AXSlider'||el.localName==='select')return '';
  const t=shownText(el);if(t)return t;
  if(el.alt)return clean(el.alt);
  const inner=el.querySelector('img[alt]:not([alt=""]),[aria-label],svg title,[title]');if(inner)return clean(inner.alt||inner.getAttribute('aria-label')||inner.getAttribute('title')||inner.textContent);
  return clean(el.title);
};
/** A box without a label of its own is called by the text next to it. */
const beside=el=>{for(let n=el,k=0;n&&k<3;n=n.parentElement,k++)for(const s of [n.nextSibling,n.nextElementSibling,n.previousSibling])if(s){const t=clean(s.nodeType===1&&s.checkVisibility()&&!ACTIVE.has(roleOf(s))||s.nodeType===3?s.textContent:'');if(t&&t.length<200)return t;}return clean(el.title);};
const valueOf=el=>{
  if(el.localName==='select')return clean(el.selectedOptions[0]?.textContent);
  if(el.localName==='input'&&el.type==='file')return [...el.files].map(f=>f.name).join(', ');
  if('value' in el&&/^(input|textarea|progress|meter)$/.test(el.localName))return String(el.value);
  if(el.isContentEditable)return el.innerText.replace(/\n$/,'');
  const n=el.getAttribute('aria-valuetext')??el.getAttribute('aria-valuenow');if(n!==null)return n;
  return shownText(el);
};
const checked=el=>el.localName==='input'?(el.indeterminate?'2':el.checked?'1':'0'):({true:'1',mixed:'2'})[el.getAttribute('aria-checked')]??'0';
/** What stands for a control on the screen: styled checkboxes and file fields hide the real one behind their label. */
const face=el=>{if(el.localName==='input'&&/^(checkbox|radio|file)$/.test(el.type)){const r=el.getBoundingClientRect();if(!el.checkVisibility({opacityProperty:true,visibilityProperty:true})||r.width<3||r.height<3){const l=[...el.labels??[]].find(l=>l.checkVisibility()&&l.getBoundingClientRect().width>2);if(l)return l;}}return el;};
const box=el=>{const f=face(el),l=f.getClientRects();return l.length>1&&getComputedStyle(f).display==='inline'?l[0]:f.getBoundingClientRect();};
const deepest=(root,x,y)=>{let h=root.elementFromPoint(x,y);while(h?.shadowRoot){const k=h.shadowRoot.elementFromPoint(x,y);if(!k||k===h)break;h=k;}return h;};
const holds=(a,b)=>{for(let n=b;n;n=up(n))if(n===a)return true;return false;};
/** Is there something in front of it? Then a person could not press it now. Returns what is in the way. */
const cover=(el,points=[[.5,.5]])=>{
  const f=face(el),r=box(el),doc=f.ownerDocument;let hit=null;
  for(const [a,b] of points){const x=r.x+r.width*a,y=r.y+r.height*b;if(x<0||y<0||x>=doc.defaultView.innerWidth||y>=doc.defaultView.innerHeight)continue;
    hit=deepest(doc,x,y);if(!hit||holds(f,hit)||holds(el,hit)||holds(hit,f)||hit.localName==='label'&&hit.control===el||hit.closest?.('label')?.control===el)return null;}
  return hit;
};
const RULE=/^(always )?(allow|approve|authori[sz]e|grant)\b|^yes\b.*\b(allow|approve|run|proceed|don.t ask)|\b(bypass|skip|auto.?approve)\b.*(permission|approv)|^(auto.?approve|full access|bypass permissions)\b|^(immer )?(erlauben|zulassen|genehmigen)\b/i;
const agentPage=['claude.ai','claude.com','chatgpt.com','openai.com','anthropic.com'].some(h=>location.hostname===h||location.hostname.endsWith('.'+h));

// ---------------------------------------------------------------- the tree
/** The texts of a row, as the look saw them and as the check before a click sees them again. */
const textsIn=(el,out=[])=>{let s='';const flush=()=>{const t=clean(s);s='';if(t)out.push(cap(t,200));};
  for(const c of inside_(el)){if(c.nodeType===3)s+=c.data;else if(c.nodeType===1&&!SKIP.has(c.localName)){const r=roleOf(c);if(r&&ACTIVE.has(r)||c.localName==='svg'){flush();continue;}if(!c.firstElementChild&&/^(b|i|em|strong|span|small|a|code|mark|sub|sup|u|s|time|abbr)$/.test(c.localName)&&c.checkVisibility()){s+=c.textContent;continue;}flush();if(drawn(c))textsIn(c,out);}}
  flush();return out;};
const near=el=>{const own=clean(el.textContent).length;let n=up(el);for(let k=0;n&&k<4;k++,n=up(n)){if(n===document.body)return null;const t=n.textContent;if(t.length>2500)return null;if(clean(t).length>own+1)return n;}return null;};
const tree=({limit=6000,budget=1500}={})=>{
  const nodes=[],t0=performance.now();let cut=false;
  const put=(p,r,i,f,more)=>{const n={i,p,r};if(f){n.f=[Math.round(f.x),Math.round(f.y),Math.round(f.width),Math.round(f.height)];}for(const k in more)if(more[k]!==undefined&&more[k]!==''&&more[k]!==false&&more[k]!==null)n[k]=more[k];nodes.push(n);return n;};
  const document_=(doc,parent,dx,dy,view)=>{
    if(!doc.body)return;watch(doc);
    // Elements that lead to something usable. Everything else is only text.
    const lead=new Set(),up_=e=>{for(let n=e;n&&!lead.has(n);n=up(n))lead.add(n);},mark=root=>{for(const e of root.querySelectorAll('*')){if(e.shadowRoot){up_(e);watch(e.shadowRoot);mark(e.shadowRoot);}else if(root!==doc&&e.localName==='slot'||e.matches(HOT))up_(e);}};mark(doc);
    const win=doc.defaultView;
    const at=(r)=>({x:r.x+dx,y:r.y+dy,width:r.width,height:r.height});
    const outside=(r,c)=>r.x+r.width<=c[0]||r.y+r.height<=c[1]||r.x>=c[2]||r.y>=c[3];
    const visit=(el,p,o)=>{
      if(nodes.length>=limit||performance.now()-t0>budget){cut=true;return;}
      const tag=el.localName;if(SKIP.has(tag))return;
      const role=roleOf(el);
      if(!drawn(el)){if(tag==='input'&&role&&face(el)!==el)control(el,role,p,o);return;}
      const cs=win.getComputedStyle(el),r=el.getBoundingClientRect(),hidden=cs.visibility!=='visible',dim=o.dim||cs.opacity==='0';
      let clip=o.clip;if(cs.position==='fixed')clip=[0,0,win.innerWidth,win.innerHeight];
      if(hidden){if(tag==='input'&&role&&face(el)!==el)control(el,role,p,o);else for(const c of inside_(el))if(c.nodeType===1)visit(c,p,{...o,dim,clip,hand:cs.cursor==='pointer'});return;}
      if(tag==='iframe'||tag==='frame'){frame(el,p,r,clip,o);return;}
      if(tag==='svg'){const n=clean(el.getAttribute('aria-label')||el.querySelector(':scope > title')?.textContent);if(n&&!o.inside&&r.width>2)put(p,'AXImage',number(el),at(r),{n,o:outside(r,clip)});return;}
      if(role&&ACTIVE.has(role)){control(el,role,p,{...o,clip,dim,cs,r});return;}
      let q=p,inside=o.inside;const kids=()=>children(el,q,{clip:/auto|scroll|hidden|clip/.test(cs.overflow+cs.overflowY)&&r.width>0&&r.height>0&&el!==doc.body&&el!==doc.documentElement?[Math.max(clip[0],r.x),Math.max(clip[1],r.y),Math.min(clip[2],r.right),Math.min(clip[3],r.bottom)]:clip,dim,inside,hand:cs.cursor==='pointer',row:o.row},cs);
      const hot=lead.has(el);
      if(role==='AXHeading'&&!inside){const live=el.querySelector('button,input,select,textarea,[role=button],summary');if(!live){const n=shownText(el);if(n&&!dim&&r.width>2)q=put(p,'AXHeading',number(el),at(r),{n:cap(n,300),lv:Number(el.getAttribute('aria-level')||el.localName[1])||2,o:outside(r,clip)}).i;if(q!==p&&el.querySelector('a[href]'))for(const a of el.querySelectorAll('a[href]'))visit(a,q,{...o,clip,dim});return;}}
      else if(role==='AXImage'){if(tag==='canvas'){if(r.width>40&&r.height>20)put(p,'AXImage',number(el),at(r),{n:clean(el.getAttribute('aria-label'))||'drawn area',o:outside(r,clip)});}else{const n=clean(el.alt||el.getAttribute('aria-label'));if(n&&!inside&&r.width>8&&r.height>8)put(p,'AXImage',number(el),at(r),{n:cap(n,120),o:outside(r,clip)});}if(tag!=='img'&&tag!=='canvas')kids();return;}
      else if(role==='AXProgressIndicator'){put(p,'AXStaticText',number(el),at(r),{n:clean(`${nameOf(el,role)} ${valueOf(el)}`),o:outside(r,clip)});return;}
      else if(role==='dialog'&&r.width>40){const modal=isModal(el,doc);q=put(p,modal?'AXDialog':'AXPopover',number(el),at(r),{n:cap(clean(el.getAttribute('aria-label')||(el.getAttribute('aria-labelledby')??'').split(/\s+/).map(i=>doc.getElementById(i)?.textContent??'').join(' ')||shownText(el.querySelector('h1,h2,h3,h4')??document.createElement('i'))),120)}).i;kids();return;}
      else if(role==='AXTable'){const rows=el.rows?.length??el.querySelectorAll('[role=row]').length;if(rows>1){q=put(p,'AXTable',number(el),at(r),{n:clean(el.caption?.textContent||el.getAttribute('aria-label')),rows:Math.max(rows,Number(el.getAttribute('aria-rowcount'))||0),o:outside(r,clip)}).i;kids();return;}}
      else if(role==='AXRow'||o.card===true){const id=number(el);q=put(p,'AXRow',id,at(r),{se:el.getAttribute('aria-selected')==='true',o:outside(r,clip)}).i;prints.set(id,{own:null,row:el,texts:textsIn(el)});children(el,q,{clip,dim,inside,hand:cs.cursor==='pointer',row:el},cs);return;}
      // A plain box that reacts to clicks. Frameworks build buttons from these; the pointing hand gives them away.
      if(!inside&&!dim&&(el.hasAttribute('onclick')||el.hasAttribute('tabindex')&&el.tabIndex>=0||cs.cursor==='pointer'&&!o.hand)&&r.width>4&&r.height>4&&!(tag==='label'&&el.control)&&tag!=='body'&&tag!=='html'){
        const live=hot&&el.querySelector('a[href],button,input,select,textarea,[role=button],[role=link],[role=option],[role=menuitem],[role=checkbox],[role=tab]'),n=live?'':nameOf(el,'AXButton');
        if(!live&&n&&n.length<200&&!(el.hasAttribute('tabindex')&&cs.cursor!=='pointer'&&!el.hasAttribute('onclick')&&n.length>60)){control(el,'AXButton',p,{...o,clip,dim,cs,r});return;}
      }
      kids();
    };
    const isModal=(el,doc)=>{if(el.getAttribute('aria-modal')==='true'||el.getAttribute('role')==='alertdialog')return true;try{if(el.matches(':modal'))return true;}catch{/* old */}
      const w=win.innerWidth,h=win.innerHeight,r=el.getBoundingClientRect();return [[4,4],[w-5,4],[4,h-5],[w-5,h-5]].filter(([x,y])=>!(x>=r.x&&x<=r.right&&y>=r.y&&y<=r.bottom)).every(([x,y])=>{for(let n=deepest(doc,x,y);n&&n!==doc.body&&n!==doc.documentElement;n=up(n)){const c=win.getComputedStyle(n);if(c.position==='fixed'||c.position==='absolute'){const b=n.getBoundingClientRect();if(b.width>=w*.9&&b.height>=h*.9&&(holds(n,el)||n.compareDocumentPosition(el)&6))return true;}}return false;});};
    const control=(el,role,p,o)=>{
      const f=face(el),r=f===el&&o.r?o.r:box(el);if(r.width<1||r.height<1){for(const c of inside_(el))if(c.nodeType===1)visit(c,p,o);return;}
      const i=number(el),n=cap(nameOf(el,role),300),out=outside(r,o.clip),field=FIELDS.has(role)||role==='AXPopUpButton'&&/^(input|textarea)$/.test(el.localName),r0=field&&el.localName!=='select'?'AXTextField':role;
      if(o.dim&&f===el&&!field&&cover(el))return;
      const more={o:out,off:off(el),fo:doc.activeElement===el},form=el.form??el.closest('form,[role=form],[role=search]');if(form&&form.nodeType===1)more.fm=number(form);
      if(role==='AXRadioButton'||role==='AXCheckBox'){const g=el.closest('fieldset,[role=radiogroup],[role=group]');if(g)more.g=clean(g.localName==='fieldset'?g.querySelector('legend')?.innerText:nameOf(g,'AXSlider'));}
      if(field){more.l=n;more.ph=clean(el.placeholder??el.getAttribute('aria-placeholder'));if(!n&&!more.ph)more.h=clean(el.title||(el.getAttribute('name')??'').replace(/[_-]+/g,' '));
        if(secret(el))more.s='AXSecureTextField';else{const v=valueOf(el);if(v.length>2000){more.v=v.slice(-700);more.len=v.length;more.end=true;}else more.v=v;}if(el.readOnly)more.off=true;
        if(el.getAttribute('role')==='combobox'||el.getAttribute('aria-autocomplete')||el.list)more.ac=true;if(role==='AXTextArea')more.area=true;}
      else if(role==='AXPopUpButton'){const v=valueOf(el);more.v=v;more.n=n===v?'':n.endsWith(' '+v)?clean(n.slice(0,-v.length)):n;}
      else if(role==='AXCheckBox'||role==='AXRadioButton'){more.n=n||beside(el);more.v=checked(el);}
      else if(role==='AXSlider'){more.n=n;more.v=valueOf(el);}
      else{more.n=n;const x=el.getAttribute('aria-expanded');if(x!==null)more.ex=x==='true';if(role==='tab'){more.s='AXTabButton';more.se=el.getAttribute('aria-selected')==='true';}else more.se=['true','page','step','location'].includes(el.getAttribute('aria-current')??'')||el.getAttribute('aria-selected')==='true';}
      if(!out&&!more.off&&cover(el))more.c=true;
      put(p,role==='tab'?'AXRadioButton':r0,i,at(r),more);
      const own=`${r0}|${field?more.l||more.ph||more.h||'':more.n}`,row=o.row??null;let ctx=null;if(!row){const c=near(el);if(c)ctx={el:c,text:cap(clean(c.textContent),2000)};}
      prints.set(i,{own,row,texts:row?prints.get(number(row))?.texts:null,ctx});
      if(!field&&el.localName!=='select'&&el.firstElementChild&&(lead.has(el))&&el.querySelector('a[href],button,input,[role=menuitem],[role=option],[role=button],[role=checkbox]'))for(const c of el.children)if(lead.has(c))visit(c,i,{...o,r:undefined,cs:undefined,inside:true,hand:true});
    };
    const frame=(el,p,r,clip,o)=>{
      let d=null;try{d=el.contentDocument;}catch{/* another site */}
      if(d){document_(d,p,dx+r.x+el.clientLeft,dy+r.y+el.clientTop,r);return;}
      if(r.width>30&&r.height>20&&!outside(r,clip)&&!o.dim){let h='';try{h=new URL(el.src).host;}catch{/* no address */}put(p,'AXWebArea',number(el),at(r),{n:clean(el.title)||'part from another site',u:h});}
    };
    // Cards and list entries: boxes of the same kind side by side, each with a text and something to press. They are named by their text, like the rows of a table.
    const sig=c=>/^(li|article)$/.test(c.localName)||c.getAttribute('role')==='listitem'||c.getAttribute('role')==='article'?c.localName:c.localName+'.'+String(c.getAttribute('class')??'').split(/\s+/)[0];
    const isCard=c=>{if(!lead.has(c)||c.textContent.length>700||!(c.getAttribute('class')||/^(li|article)$/.test(sig(c))))return false;const r=roleOf(c);if(r)return false;const l=c.querySelectorAll('a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[onclick]');if(!l.length||l.length>8)return false;
      let fields=0;for(const x of l)if(FIELDS.has(roleOf(x))||x.localName==='select')fields++;if(fields>(/^(li|article)$/.test(c.localName)?2:0)||c.querySelector('table,form'))return false;
      const t=textsIn(c).join(' ');if(t.length<2)return false;for(const x of l)if(x.labels&&[...x.labels].some(y=>clean(y.textContent)===t))return false;return true;};
    const children=(el,p,o,cs)=>{
      let s='',k=0,first=null,last=null;const list=el.localName==='details'&&!el.open?[...el.children].filter(c=>c.localName==='summary').slice(0,1):inside_(el);
      const flush=()=>{const t=clean(s);s='';if(!t||!first)return;const g=doc.createRange();try{g.setStartBefore(first);g.setEndAfter(last);}catch{first=null;return;}const r=g.getBoundingClientRect();first=null;
        if(o.inside||o.dim||r.width<2||r.height<2)return;put(p,'AXStaticText',numberRun(el,k++),at(r),{v:cap(t,1500),o:outside(r,o.clip)});};
      const count={};for(const c of list)if(c.nodeType===1){const g=sig(c);count[g]=(count[g]??0)+1;}
      for(const c of list){
        if(c.nodeType===3){if(c.data.trim()){first??=c;last=c;}s+=c.data;continue;}
        if(c.nodeType!==1)continue;
        if(c.localName==='br'){s+=' ';continue;}
        if(!lead.has(c)&&!SKIP.has(c.localName)&&c.localName!=='svg'&&c.localName!=='slot'&&!c.shadowRoot&&c.checkVisibility()){
          const d=win.getComputedStyle(c);if(d.display.startsWith('inline')&&d.visibility==='visible'&&d.opacity!=='0'&&(d.cursor!=='pointer'||cs.cursor==='pointer')&&d.position!=='absolute'&&!(d.display!=='inline'&&/flex|grid/.test(cs.display))){first??=c;last=c;s+=(/inline-/.test(d.display)?' ':'')+(c.firstElementChild?c.innerText:c.textContent);continue;}}
        flush();visit(c,p,count[sig(c)]>1&&!o.row&&!o.inside&&isCard(c)?{...o,card:true}:{...o,card:undefined});
      }
      flush();
    };
    const c=view?[Math.max(0,-view.x),Math.max(0,-view.y),Math.min(win.innerWidth,innerWidth-view.x),Math.min(win.innerHeight,innerHeight-view.y)]:[0,0,win.innerWidth,win.innerHeight];
    visit(doc.body,parent,{clip:c,dim:false,inside:false,hand:false,row:null});
    // Menus and dialogs that the browser itself puts above the page are inside the body too, so nothing is missed here.
  };
  const root=put(0,'AXWebArea',number(document.documentElement),null,{n:clean(document.title),u:location.href});
  document_(document,root.i,0,0,null);
  return {seq,nodes,truncated:cut,next,url:location.href,title:clean(document.title),windows:[{title:clean(document.title)}],ms:Math.round(performance.now()-t0)};
};

// ---------------------------------------------------------------- acting
const get=i=>{const el=els.get(i)?.deref();if(!el||!el.isConnected)throw err('STALE_REF','the element is gone; look again');return el;};
/** Right before acting: is this still what the look saw? Lists reuse their elements, so the same one can stand for another person a moment later. */
const same=(i,byAgent)=>{
  const el=get(i);let p=prints.get(i);if(byAgent){p=told.get(i);if(!p)throw err('STALE_REF',`#${i} is not from the last look; look again`);}if(!p)return el;
  const no=(a,b)=>err(byAgent?'CHANGED':'STALE_REF',`#${i} showed "${cap(a,120)}" and shows "${cap(b,120)}" now; look again`);
  if(p.own!==null){const role=p.own.slice(0,p.own.indexOf('|')),was=p.own.slice(role.length+1),field=role==='AXTextField';if(field||role==='AXStaticText'){/* named by its place */}
    else{const now=role==='AXPopUpButton'?null:cap(nameOf(el,roleOf(el)==='tab'?'tab':role)||(role==='AXCheckBox'||role==='AXRadioButton'?beside(el):''),300);if(now!==null&&now!==was)throw no(was,now);
      if(agentPage&&RULE.test(was.replace(/^[^\p{L}\p{N}]+/u,'')))throw err('OWNERS_ANSWER',"this button answers an AI agent's permission question. Only the owner answers those; everything else here is open");}}
  if(p.texts?.length){const r=p.row;if(!r?.isConnected)throw err('STALE_REF','the row is gone; look again');const now=textsIn(r),gone=p.texts.find(t=>!now.includes(t));if(gone!==undefined)throw no(gone,now.slice(0,3).join(', '));}
  else if(p.ctx){const c=p.ctx.el,now=c.isConnected&&holds(c,el)?cap(clean(c.textContent),2000):'',bare=s=>byAgent?s.replace(/\d+/g,'0'):s;if(bare(now)!==bare(p.ctx.text))throw no(p.ctx.text,now);}
  return el;
};
const EDGE=[[.5,.5],[.2,.5],[.8,.5],[.5,.2],[.5,.8]];
const reach=(el,{force}={})=>{
  if(off(el))throw err('DISABLED','it is there but disabled');
  const f=face(el);let r=box(el);const v=el.ownerDocument.defaultView;
  if(r.y<0||r.x<0||r.bottom>v.innerHeight||r.right>v.innerWidth||cover(el,EDGE)){f.scrollIntoView({block:'center',inline:'center',behavior:'instant'});r=box(el);}
  const c=cover(el,EDGE);if(c&&!force){const b=c.closest?.('dialog,[role=dialog],[role=alertdialog],[aria-modal]')??c;throw err('COVERED',`something is in front of it: "${cap(shownText(b)||clean(b.getAttribute('aria-label'))||b.localName+(b.className&&typeof b.className==='string'?'.'+b.className.split(' ')[0]:''),100)}"`);}
  return {f,r:box(el)};
};
const mouse=(t,type,r,more={})=>{const p=type.startsWith('pointer'),C=p?PointerEvent:MouseEvent;return t.dispatchEvent(new C(type,{bubbles:!/enter|leave/.test(type),cancelable:true,composed:true,view:t.ownerDocument.defaultView,detail:p||/over|enter|move/.test(type)?0:1,clientX:r.x+r.width/2,clientY:r.y+r.height/2,button:/over|enter|move/.test(type)&&p?-1:0,buttons:/down/.test(type)?1:0,...(p?{pointerId:1,pointerType:'mouse',isPrimary:true,width:1,height:1,pressure:/down/.test(type)?.5:0}:{}),...more}));};
const canFocus=n=>n.matches('a[href],button,input,select,textarea,summary,[tabindex],iframe,audio[controls],video[controls]')&&!n.matches(':disabled')||n.isContentEditable&&!n.parentElement?.isContentEditable;
/** Everything that happens between the arrival of the mouse and the end of a click, in the order of a real one. */
const push=(el,{count=1,button=0}={})=>{
  const {f,r}=reach(el),hit=deepest(f.ownerDocument,r.x+r.width/2,r.y+r.height/2),t=hit&&holds(f,hit)?hit:f,b={button,buttons:button===2?2:1};
  for(const e of ['pointerover','pointerenter','mouseover','mouseenter','pointermove','mousemove'])mouse(t,e,r);
  for(let k=1;k<=count;k++){
    const go=mouse(t,'pointerdown',r,b),down=mouse(t,'mousedown',r,{...b,detail:k});
    if(go!==undefined&&down){let n=t;while(n&&!canFocus(n))n=up(n);const a=t.ownerDocument.activeElement;if(n){if(n!==a)n.focus({preventScroll:true});}else if(a&&a!==t.ownerDocument.body)a.blur();}
    mouse(t,'pointerup',r,{button,buttons:0});mouse(t,'mouseup',r,{button,buttons:0,detail:k});
    if(button===2){mouse(t,'contextmenu',r,{button:2,buttons:0});return;}
    if(!t.isConnected)return;                                        // It acted on the button going down and is gone.
    mouse(t,'click',r,{button,buttons:0,detail:k});
  }
  if(count===2&&t.isConnected)mouse(t,'dblclick',r,{detail:2});
};
const native=(el,v)=>{const P=el.localName==='textarea'?HTMLTextAreaElement:el.localName==='select'?HTMLSelectElement:HTMLInputElement;Object.getOwnPropertyDescriptor(P.prototype,'value').set.call(el,v);el.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertReplacementText',data:v}));el.dispatchEvent(new Event('change',{bubbles:true}));};
const dates=(type,s)=>{if(type==='date'){const m=/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);if(m)return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;}if(type==='time'){const m=/^(\d{1,2})[:.](\d{2})$/.exec(s);if(m)return `${m[1].padStart(2,'0')}:${m[2]}`;}return s;};
const field=(i,byAgent)=>{const el=same(i,byAgent);if(off(el)||el.readOnly)throw err('DISABLED',el.readOnly?'the field is read only':'it is there but disabled');return el;};
const selectAll=(el,end)=>{const d=el.ownerDocument;if(el.isContentEditable){const s=d.getSelection();s.selectAllChildren(el);if(end)s.collapseToEnd();}else if(end){const n=el.value.length;try{el.setSelectionRange(n,n);}catch{/* number and e-mail fields have no cursor to set */}}else el.select?.();};
const state=()=>({seq,quiet:Math.round(performance.now()-last),ready:document.readyState,leaving:leaving?Math.round(performance.now()-leaving):0});
const OPS={
  tree,state:()=>state(),
  told:({refs})=>{if(told.size>40000)told.clear();for(const i of refs){const p=prints.get(i);if(p)told.set(i,{...p,texts:p.texts?[...p.texts]:null,ctx:p.ctx?{...p.ctx}:null});else if(els.has(i))told.set(i,{own:null});}return {};},
  press:({ref,told:t,action})=>{const el=same(ref,t);if(action==='show'){face(el).scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});return {};}push(el,{count:action==='double'?2:1,button:action==='menu'?2:0});return {on:checked(el),...state()};},
  /** Compare and press in one piece: an earlier step may have switched it already. */
  check:({ref,told:t,want})=>{const el=same(ref,t);if((checked(el)==='1')===want&&checked(el)!=='2')return {already:true};push(el);return {on:checked(el),...state()};},
  /** Take the keyboard, with everything selected or the cursor at the end. The browser then types into it. */
  hold:({ref,told:t,end})=>{const el=field(ref,t);el.scrollIntoViewIfNeeded?.();el.focus({preventScroll:true});selectAll(el,end);return {held:el.ownerDocument.activeElement===el||holds(el,el.ownerDocument.activeElement),now:valueOf(el)};},
  set:({ref,told:t,value,end})=>{
    const el=field(ref,t),want=String(value),type=el.localName==='input'?el.type:'';el.scrollIntoViewIfNeeded?.();
    if(type==='file')return {file:true};if(el.isContentEditable)return {rich:true};
    el.focus({preventScroll:true});
    if(/^(date|time|datetime-local|month|week|color|range)$/.test(type)){native(el,dates(type,want));return {now:el.value===dates(type,want)?want:el.value};}
    selectAll(el,end);const d=el.ownerDocument;
    if(end||valueOf(el)!==want){if(want==='')d.execCommand('delete');else if(!d.execCommand('insertText',false,want)&&!el.isContentEditable)native(el,end?el.value+want:want);}
    if(!end&&!el.isContentEditable&&el.value!==want&&el.value.replace(/[^\p{L}\p{N}]/gu,'')!==want.replace(/[^\p{L}\p{N}]/gu,''))native(el,want);
    return {now:valueOf(el)};
  },
  slide:({ref,told:t,value})=>{const el=same(ref,t);if(el.localName==='input'){native(el,value);return {now:el.value};}throw err('NOT_SUPPORTED','this slider needs keys');},
  read:({ref})=>{const el=get(ref);const t=/^(input|textarea|select)$/.test(el.localName)||el.isContentEditable?valueOf(el):el.innerText??el.textContent;return {text:t.slice(0,20000),length:t.length};},
  options:({ref})=>{const el=get(ref);return el.localName==='select'?{options:[...el.options].map((o,k)=>({k,name:clean(o.label||o.textContent),value:o.value,off:o.disabled}))}:{};},
  choose:({ref,told:t,k,name})=>{const el=same(ref,t);if(off(el))throw err('DISABLED','it is there but disabled');const o=el.options[k];if(!o||clean(o.label||o.textContent)!==name)throw err('STALE_REF','the list changed; look again');if(!el.multiple&&el.selectedIndex===k)return {already:true,now:name};
    el.focus({preventScroll:true});if(el.multiple)for(const x of el.options)x.selected=x===o;else el.selectedIndex=k;el.dispatchEvent(new Event('input',{bubbles:true,composed:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return {now:clean(el.selectedOptions[0]?.textContent),...state()};},
  focused:()=>{let a=document.activeElement;while(a?.shadowRoot?.activeElement)a=a.shadowRoot.activeElement;if(!a||a===document.body)return {web:true};const r=roleOf(a);return {ref:number(a),role:r==='tab'?'AXRadioButton':r??'',name:a?nameOf(a,r)||clean(a.placeholder):'',web:true};},
  place:({ref,told:t})=>{const el=same(ref,t);let r=box(el);if(r.y<0||r.bottom>innerHeight||r.x<0||r.right>innerWidth){face(el).scrollIntoView({block:'center',inline:'center',behavior:'instant'});r=box(el);}let x=r.x+r.width/2,y=r.y+r.height/2;for(let w=el.ownerDocument.defaultView;w!==window&&w.frameElement;w=w.parent){const f=w.frameElement.getBoundingClientRect();x+=f.x+w.frameElement.clientLeft;y+=f.y+w.frameElement.clientTop;}return {x,y,draggable:!!el.closest('[draggable=true]')};},
  /** Drag and drop as browsers define it for elements that say draggable. Everything else is moved with the real mouse. */
  drop:({ref,to,told:t})=>{const a=same(ref,t).closest('[draggable=true]'),b=get(to),data=new DataTransfer(),r=b.getBoundingClientRect(),e=(el,type)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,composed:true,dataTransfer:data,clientX:r.x+r.width/2,clientY:r.y+r.height/2}));e(a,'dragstart');e(b,'dragenter');e(b,'dragover');e(b,'drop');if(a.isConnected)e(a,'dragend');return {};},
  scroll:({dy,to})=>{const c=[document.scrollingElement,...document.querySelectorAll('*')].filter(e=>e&&e.scrollHeight>e.clientHeight+20&&e.clientHeight>100&&(e===document.scrollingElement||/auto|scroll/.test(getComputedStyle(e).overflowY))).sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight)[0]??document.scrollingElement;
    const was=c.scrollTop;if(to==='top')c.scrollTop=0;else if(to==='bottom')c.scrollTop=c.scrollHeight;else c.scrollBy({top:dy*c.clientHeight*.85,behavior:'instant'});return {moved:Math.round(c.scrollTop-was),at:Math.round(c.scrollTop),of:c.scrollHeight-c.clientHeight};},
  rows:({ref})=>{const t=get(ref),cells=r=>[...(r.cells??r.querySelectorAll('[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]'))],list=t.rows?[...t.rows]:[...t.querySelectorAll('[role=row]')],text=c=>clean(c.innerText||c.querySelector('input,select')?.value||c.querySelector('img')?.alt);
    const isHead=r=>{const c=cells(r);return c.length>0&&c.every(x=>x.localName==='th'||x.getAttribute('role')==='columnheader');};const head=list.length&&isHead(list[0])?cells(list[0]).map(text):[];return {head,rows:list.filter((r,k)=>!(k===0&&head.length)&&cells(r).length).map(r=>cells(r).map(text))};},
  /** For the file dialog: the element itself, for the browser's own call. */
  element:({ref,told:t})=>field(ref,t),
};
Object.defineProperty(globalThis,'__nc',{value:(op,args)=>{try{const r=OPS[op](args??{});return op==='element'?r:{ok:true,...r};}catch(e){return {ok:false,code:e.code??'FAILED',error:e.message+(e.code?'':' '+String(e.stack).slice(0,300))};}}});
return true;
})
