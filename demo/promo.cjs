#!/usr/bin/env node
// promo.cjs: render a storyboard (JSON) into a promotional demo video.
//
//   node promo.cjs demo/storyboard.json [--out demo/demo] [--gif-width 960] [--gif-fps 12] [--gif-colors 160] [--fps 15] [--var name=value]... [--still t [--no-video]]
//
// Writes <out>.mp4 and <out>.gif. --still t also writes <out>-still.png (the frame at t seconds); with
// --no-video that is all it writes (no mp4/gif), for store screenshots.
// Every frame is a pure function of time: the page
// exposes seek(t), Playwright steps the clock and takes a JPEG per frame, and
// ffmpeg encodes. Paths in the storyboard are relative to the storyboard file.
//
// Scene types (each takes "dur" in seconds):
//   title    { text, sub }
//   chat     { user, agent, result?, caption? }      ask an assistant, get the result
//   split    { title?, file?, code, lang?, cmd?, result, resultH?, caption?, wrap? }   source left, result right
//   terminal { title?, lines: [{cmd} | {out}] | "file.txt" }   a short, large-type shell session;
//            a file path gives lines starting "$ " as commands, the rest as output
//   stack    { title?, items: [{code} | {result}] }  cards piling up, tilted
//   gallery  { title?, items: [result | {result, label?, caption?}...], cols?, ratio?, zoomIn? }   a grid of results popping in
//   layers   { title?, items: [{label, note?, result, h}], cardW?, step? }   sheets stacking, each with a tab label
//   screens  { title?, items: [{result, caption?}], w?, h? }   screenshots in turn, slowly drifting
//   zoom     { title?, a, b, labelA?, labelB?, aspect?, focus?: [x, y], max?, caption? }
//            two renderings of one picture side by side, zooming into the same point
//   morph    { title?, from, to, fromLabel?, toLabel?, caption?, w?, h?, sweep? }
//            a before/after: a divider sweeps across and turns "from" into "to"
//   bars     { title?, items: [{label, value, note?, ref?}], unit?, min?, max?, decimals?, big?: {label, from?, to, unit?}, caption?, every? }
//            horizontal bars growing in turn (best first), with an optional counting-up figure on the right;
//            the axis starts at "min" (printed in the corner), an item with ref:true is drawn as the reference
//   evidence { title?, data, caption?, per? }   an advert (data: JSON file {title, text, marks:[{label, tag?, quotes:[...]}]})
//            read aloud: each quote is highlighted in turn and a finding chip pins it to its label
//   board    { title?, data, every?, caption? }   a task board: cards move between columns, one step at a time;
//            data is a JSON file { columns: [name], steps: [label], cards: [{id, title, stages: [column per step], blocked?: [text per step]}] }
//   outro    { text, sub?, cmd?, url? }
// A "result" is a path to an .svg/.png/.jpg/.html/.txt file, or {"html": "..."}; morph from/to may be html or svg too.
// A scene "data" given as a string is a path to a JSON file (parsed). "items" of gallery/stack/layers may also be
// a path to a JSON file holding an array of HTML strings.
// A code panel (split, stack) may set lang "md" (Markdown highlighting, wrapped lines) or "sh".
// Theme colours: bg panel ink dim accent accent2 userBubble, line (borders), shadow, and code colours k s n.
// Board options: "font" (CSS font-family stack for all text), "css" (extra CSS appended to the page), fps, gifWidth, size [w, h], theme {...}.
// Storyboard text may use <kbd>key</kbd> for a key cap, {{name}} for a --var value and {{data:file.svg}} for a data: URI of a file.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const boardPath = args[0];
if (!boardPath) {
  console.error('usage: node promo.cjs <storyboard.json> [--out demo/demo]');
  process.exit(2);
}
// --var name=value replaces {{name}} anywhere in the storyboard (counts, versions...).
const vars = {};
args.forEach((a, i) => {
  if (a === '--var') {
    const [k, ...v] = args[i + 1].split('=');
    vars[k] = v.join('=');
  }
});
const base = path.dirname(path.resolve(boardPath));
// {{data:file.svg}} becomes a data: URI of that file (relative to the storyboard), for <img src> in text.
const DATA_MIME = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const board = JSON.parse(
  fs.readFileSync(boardPath, 'utf8')
    .replace(/\{\{data:([^}]+)\}\}/g, (m, f) => `data:${DATA_MIME[path.extname(f).toLowerCase()] || 'application/octet-stream'};base64,${fs.readFileSync(path.resolve(base, f)).toString('base64')}`)
    .replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m)),
);
const out = opt('--out', path.join(path.dirname(boardPath), 'demo'));
const fps = Number(opt('--fps', board.fps || 15));
const gifWidth = Number(opt('--gif-width', board.gifWidth || 960));
const [W, H] = board.size || [1280, 720];

const MIME = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
function asset(ref) {
  if (ref == null) return null;
  if (typeof ref === 'object') return { html: ref.html };
  const p = path.resolve(base, ref);
  const ext = path.extname(p).toLowerCase();
  if (ext === '.html') return { html: fs.readFileSync(p, 'utf8') };
  if (ext === '.svg') return { svg: fs.readFileSync(p, 'utf8') };
  if (ext === '.txt') return { text: fs.readFileSync(p, 'utf8') };
  const data = fs.readFileSync(p).toString('base64');
  return { src: `data:${MIME[ext] || 'application/octet-stream'};base64,${data}` };
}
function code(ref) {
  if (typeof ref !== 'string') return '';
  const p = path.resolve(base, ref);
  if (!(fs.existsSync(p) && fs.statSync(p).isFile())) return ref;
  // A JSON Schema pointer is noise on screen.
  return fs.readFileSync(p, 'utf8').split('\n').filter((l) => !/"\$schema"\s*:/.test(l)).join('\n');
}

// Resolve every file reference before the page sees the storyboard.
const scenes = board.scenes.map((s) => {
  const r = { ...s };
  if (typeof s.data === 'string') r.data = JSON.parse(fs.readFileSync(path.resolve(base, s.data), 'utf8'));
  if (s.result !== undefined) r.result = asset(s.result);
  if (s.code !== undefined) r.code = code(s.code);
  if (s.a !== undefined) r.a = asset(s.a);
  if (s.b !== undefined) r.b = asset(s.b);
  if (s.from !== undefined) r.from = asset(s.from);
  if (s.to !== undefined) r.to = asset(s.to);
  if (typeof s.lines === 'string') r.lines = fs.readFileSync(path.resolve(base, s.lines), 'utf8');
  if (typeof s.items === 'string') r.items = JSON.parse(fs.readFileSync(path.resolve(base, s.items), 'utf8')).map((h) => ({ result: { html: h } }));
  else if (s.items) r.items = s.items.map((it) => (typeof it === 'string' || it.html ? { result: asset(it) } : it.code !== undefined ? { code: code(it.code), lang: it.lang, file: it.file } : { ...it, result: asset(it.result) }));
  return r;
});
const theme = { bg: '#0f1222', panel: '#171b30', ink: '#e8eaf6', dim: '#9aa3c7', accent: '#7c9cff', accent2: '#5ee6c5', userBubble: '#2f47b8', k: '#8fb4ff', s: '#a5e8a0', n: '#ffb86c', ...(board.theme || {}) };

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{${theme.line?`--line:${theme.line};`:''}${theme.shadow?`--shadow:${theme.shadow};`:''}--k:${theme.k};--s:${theme.s};--n:${theme.n};--me:${theme.userBubble};--bg:${theme.bg};--panel:${theme.panel};--ink:${theme.ink};--dim:${theme.dim};--ac:${theme.accent};--ac2:${theme.accent2}}
*{box-sizing:border-box;margin:0}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:var(--bg);color:var(--ink);font-family:${board.font||"Inter,'Segoe UI',Roboto,'DejaVu Sans',sans-serif"}}
.scene{position:absolute;inset:0;opacity:0;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:48px 56px}
.bgglow{position:absolute;inset:-20%;background:radial-gradient(circle at 30% 20%,color-mix(in srgb,var(--ac) 22%,transparent),transparent 45%),radial-gradient(circle at 80% 90%,color-mix(in srgb,var(--ac2) 16%,transparent),transparent 45%)}
h1{font-size:62px;font-weight:800;letter-spacing:-1.5px;text-align:center;line-height:1.1}
h2{font-size:34px;font-weight:700;letter-spacing:-.5px;text-align:center;margin-bottom:22px}
.sub{font-size:28px;color:var(--dim);margin-top:18px;text-align:center}
.hl{background:linear-gradient(90deg,var(--ac),var(--ac2));-webkit-background-clip:text;background-clip:text;color:transparent}
.mono,pre{font-family:'JetBrains Mono','DejaVu Sans Mono',Menlo,monospace}
.panel{background:var(--panel);border-radius:16px;box-shadow:0 18px 50px var(--shadow,rgba(0,0,0,.45));overflow:hidden;border:1px solid var(--line,rgba(255,255,255,.08))}
.bar{height:34px;display:flex;align-items:center;gap:8px;padding:0 14px;background:var(--line,rgba(255,255,255,.05));font-size:15px;color:var(--dim)}
.dot{width:12px;height:12px;border-radius:50%;background:#ff5f57}.dot:nth-child(2){background:#febc2e}.dot:nth-child(3){background:#28c840}
pre{font-size:19px;line-height:1.45;padding:16px 20px;white-space:pre;color:var(--ink)}
.k{color:var(--k)}.s{color:var(--s)}.n{color:var(--n)}.c{color:var(--dim)}.p{color:var(--ac2)}
.result{background:#fff;border-radius:14px;display:flex;align-items:center;justify-content:center;overflow:hidden;box-shadow:0 18px 50px var(--shadow,rgba(0,0,0,.45))}
.result img{width:100%;height:100%;object-fit:contain}
.result .htm{width:100%;height:100%;overflow:hidden;color:#111;background:#fff}
.chat{width:900px;display:flex;flex-direction:column;gap:18px}
.bub{max-width:78%;padding:16px 22px;border-radius:22px;font-size:26px;line-height:1.35}
.me{align-self:flex-end;background:var(--me);color:#fff;border-bottom-right-radius:6px}
.ai{align-self:flex-start;background:var(--panel);border:1px solid var(--line,rgba(255,255,255,.1));border-bottom-left-radius:6px}
.who{font-size:16px;color:var(--dim);margin-bottom:6px;font-weight:600}
.typing span{display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--dim);margin-right:6px}
.cap{position:absolute;bottom:34px;left:0;right:0;text-align:center;font-size:26px;font-weight:600}
.cap b{color:var(--ac2)}
.pill{display:inline-block;margin-top:28px;padding:14px 26px;border-radius:999px;background:var(--panel);border:1px solid var(--line,rgba(255,255,255,.12));font-size:26px}
.url{margin-top:18px;font-size:22px;color:var(--dim)}
.card{position:absolute;left:50%;top:54%;transform-origin:center}
kbd{font-family:'JetBrains Mono','DejaVu Sans Mono',monospace;font-size:.82em;padding:2px 10px;border-radius:8px;background:var(--panel);border:1px solid var(--line,rgba(255,255,255,.22));border-bottom-width:3px;color:var(--ink)}
.morph{position:relative;border-radius:14px;overflow:hidden;box-shadow:0 18px 50px var(--shadow,rgba(0,0,0,.45));border:1px solid var(--line,rgba(255,255,255,.1));background:#fff}
.morph>*{position:absolute;inset:0}.morph img{width:100%;height:100%;display:block}.morph>div>div{position:static}
.morph .div{inset:0 auto 0 0;width:4px;margin-left:-2px;background:var(--ac2);box-shadow:0 0 18px var(--ac2)}
.morph .chip{inset:auto;top:14px;padding:6px 16px;border-radius:999px;font-size:21px;font-weight:700;background:rgba(0,0,0,.72);color:#fff}
.morph .chip.r{right:14px;background:var(--ac2);color:#16110c}.morph .chip.l{left:14px}
.pill{display:inline-block;margin-top:28px;padding:14px 26px;border-radius:999px;background:var(--panel);border:1px solid var(--line,rgba(255,255,255,.12));font-size:26px}
.url{margin-top:18px;font-size:22px;color:var(--dim)}
.card{position:absolute;left:50%;top:54%;transform-origin:center}
${board.css || ''}
</style></head><body><div class="bgglow"></div><div id="root"></div><script>
const SC=${JSON.stringify(scenes)};const W=${W},H=${H};
const FADE=0.35;
const clamp=x=>Math.max(0,Math.min(1,x));
const ease=x=>1-Math.pow(1-clamp(x),3);
const pr=(t,a,b)=>ease((t-a)/(b-a));
const esc=s=>String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
function hi(src,lang){
  let h=esc(src);
  if(lang==='sh'){return h.split('\\n').map(l=>l.startsWith('$ ')?'<span class="p">$</span> '+l.slice(2):'<span class="c">'+l+'</span>').join('\\n');}
  if(lang==='md'){return h.split('\\n').map(l=>{
    if(/^\\s*(&lt;!--|-->)/.test(l)||/^\\s*\\x60\\x60\\x60/.test(l))return '<span class="c">'+l+'</span>';
    if(/^#{1,6} /.test(l))return '<span class="p"><b>'+l+'</b></span>';
    l=l.replace(/\\*\\*([^*]+)\\*\\*/g,'<span class="n"><b>$1</b></span>').replace(/\\|/g,'<span class="c">|</span>');
    return l.replace(/^(\\s*[a-z_0-9]+:)/,'<span class="k">$1</span>');}).join('\\n');}
  return h.replace(/("(?:[^"\\\\]|\\\\.)*")(\\s*:)?|\\b(-?\\d+(?:\\.\\d+)?|true|false|null)\\b|(#[^\\n]*|\\/\\/[^\\n]*)/g,(m,str,colon,num,com)=>str?(colon?'<span class="k">'+str+'</span>'+colon:'<span class="s">'+str+'</span>'):num?'<span class="n">'+num+'</span>':'<span class="c">'+com+'</span>');
}
function res(r,w,h){
  const d=document.createElement('div');d.className='result';d.style.width=w+'px';d.style.height=h+'px';
  if(!r)return d;
  if(r.svg){d.innerHTML=r.svg;const g=d.querySelector('svg');g.removeAttribute('width');g.removeAttribute('height');g.style.cssText='width:100%;height:100%;padding:16px;color:#111';}
  else if(r.text){const x=document.createElement('pre');x.textContent=r.text.replace(/\s+$/,'');x.style.cssText='color:#111;font-size:'+(r.fs||13)+'px;line-height:1.15;padding:10px';d.appendChild(x);}
  else if(r.src){const i=new Image();i.src=r.src;d.appendChild(i);i.style.padding='14px';}
  else{const x=document.createElement('div');x.className='htm';x.innerHTML=r.html;d.appendChild(x);}
  return d;
}
function codePanel(txt,lang,title,w,h){
  const p=document.createElement('div');p.className='panel';p.style.width=w+'px';if(h)p.style.height=h+'px';
  p.innerHTML='<div class="bar"><i class="dot"></i><i class="dot"></i><i class="dot"></i><span style="margin-left:8px">'+esc(title||'')+'</span></div>';
  const pre=document.createElement('pre');if(lang==='md')pre.style.whiteSpace='pre-wrap';p.appendChild(pre);p._pre=pre;p._lines=hi(txt,lang).split('\\n');return p;
}
function rnd(i){const x=Math.sin(i*9301+49297)*233280;return x-Math.floor(x);}
const B={};
B.title=(s,el)=>{el.innerHTML='<h1>'+s.text+'</h1>'+(s.sub?'<div class="sub">'+s.sub+'</div>':'');const h=el.firstChild,sb=el.children[1];
  return t=>{const a=pr(t,0.1,0.9);h.style.transform='translateY('+(30*(1-a))+'px)';h.style.opacity=a;if(sb){const b=pr(t,0.6,1.3);sb.style.opacity=b;sb.style.transform='translateY('+(20*(1-b))+'px)';}};};
B.outro=(s,el)=>{el.innerHTML='<h1>'+s.text+'</h1>'+(s.sub?'<div class="sub">'+s.sub+'</div>':'')+(s.cmd?'<div class="pill mono">'+esc(s.cmd)+'</div>':'')+(s.url?'<div class="url">'+esc(s.url)+'</div>':'');
  const kids=[...el.children];return t=>kids.forEach((k,i)=>{const a=pr(t,0.1+i*0.35,0.8+i*0.35);k.style.opacity=a;k.style.transform='translateY('+(24*(1-a))+'px) scale('+(0.96+0.04*a)+')';});};
B.chat=(s,el)=>{
  const c=document.createElement('div');c.className='chat';el.appendChild(c);
  const me=document.createElement('div');me.className='bub me';c.appendChild(me);
  const ty=document.createElement('div');ty.className='bub ai typing';ty.innerHTML='<span></span><span></span><span></span>';c.appendChild(ty);
  const ai=document.createElement('div');ai.className='bub ai';ai.innerHTML='<div class="who">'+esc(s.agentName||'Agent')+'</div><div>'+(s.agent||'')+'</div>';c.appendChild(ai);
  let r=null;if(s.result){r=res(s.result,s.resultW||560,s.resultH||300);r.style.marginTop='14px';ai.appendChild(r);}
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  const cps=s.cps||38,tEnd=0.3+s.user.length/cps;
  return t=>{const n=Math.floor(clamp((t-0.3)/(tEnd-0.3))*s.user.length);me.textContent=s.user.slice(0,n)+(t<tEnd?'▍':'');me.style.opacity=t>0.2?1:0;
    const typing=t>tEnd+0.2&&t<tEnd+1.1;ty.style.display=typing?'block':'none';[...ty.children].forEach((d,i)=>d.style.opacity=0.3+0.7*Math.abs(Math.sin(t*5+i)));
    const a=pr(t,tEnd+1.1,tEnd+1.6);ai.style.display=t>=tEnd+1.1?'block':'none';ai.style.opacity=a;ai.style.transform='translateY('+(16*(1-a))+'px)';
    if(r){const b=pr(t,tEnd+1.5,tEnd+2.2);r.style.opacity=b;r.style.transform='scale('+(0.9+0.1*b)+')';}
    if(cap){const b=pr(t,tEnd+2.2,tEnd+2.8);cap.style.opacity=b;}};};
B.split=(s,el)=>{
  el.style.justifyContent='flex-start';
  const h=s.title?Object.assign(document.createElement('h2'),{innerHTML:s.title}):null;if(h)el.appendChild(h);
  const row=document.createElement('div');row.style.cssText='display:flex;gap:36px;align-items:center;flex:1;width:100%;justify-content:center';el.appendChild(row);
  const avail=H-(s.title?190:110)-(s.caption?60:0);
  const cw=s.codeW||540;const cp=codePanel(s.code,s.lang,s.file,cw,avail);row.appendChild(cp);if(s.fontSize)cp._pre.style.fontSize=s.fontSize+'px';if(s.wrap)cp._pre.style.cssText+=';white-space:pre-wrap;overflow-wrap:anywhere';
  if(s.cmd){const cmd=document.createElement('pre');cmd.className='mono';cmd.style.cssText='position:absolute;bottom:0;left:0;right:0;background:rgba(0,0,0,.35);font-size:18px;padding:10px 20px';cp.style.position='relative';cp.appendChild(cmd);cp._cmd=cmd;cp._pre.style.paddingBottom='50px';}
  const rr=res(s.result,s.resultW||(W-112-cw-36),s.resultH||avail);row.appendChild(rr);
  const arrow=null;
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  const L=cp._lines,tl=s.typeDur||1.6,t0=0.3,t1=t0+tl,tc=t1+0.2,tcEnd=tc+(s.cmd?s.cmd.length/40:0),tr=tcEnd+0.3;
  return t=>{if(h){const a=pr(t,0,0.5);h.style.opacity=a;}
    const n=Math.ceil(clamp((t-t0)/tl)*L.length);cp._pre.innerHTML=L.slice(0,n).join('\\n');
    if(cp._cmd){const m=Math.floor(clamp((t-tc)/(tcEnd-tc||1))*s.cmd.length);cp._cmd.innerHTML=t>=tc?'<span class="p">$</span> '+esc(s.cmd.slice(0,m))+(t<tcEnd+0.3?'▍':''):'';}
    const b=pr(t,tr,tr+0.6);rr.style.opacity=b;rr.style.transform='translateX('+(40*(1-b))+'px) scale('+(0.94+0.06*b)+')';
    if(cap){cap.style.opacity=pr(t,tr+0.5,tr+1.0);}};};
B.terminal=(s,el)=>{
  if(typeof s.lines==='string')s.lines=s.lines.split('\\n').filter(Boolean).map(l=>l.startsWith('$ ')?{cmd:l.slice(2)}:{out:l,pause:0.2});
  if(s.title){el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));}
  const p=codePanel('', 'sh', s.file||'terminal', s.w||1000, s.h||470);el.appendChild(p);p._pre.style.fontSize=(s.fontSize||24)+'px';
  let t=0.3;const seq=s.lines.map(l=>{const st=t;if(l.cmd!==undefined){t+=l.cmd.length/(s.cps||30)+0.35;}else{t+=l.pause!=null?l.pause:0.45;}return {...l,st,en:t};});
  return tt=>{p._pre.innerHTML=seq.filter(l=>tt>=l.st).map(l=>{if(l.cmd!==undefined){const m=Math.floor(clamp((tt-l.st)/(l.en-l.st-0.3))*l.cmd.length);return '<span class="p">$</span> '+esc(l.cmd.slice(0,m));}return l.html?l.out:'<span class="c">'+esc(l.out)+'</span>';}).join('\\n');};};
B.stack=(s,el)=>{
  const h=s.title?Object.assign(document.createElement('h2'),{innerHTML:s.title}):null;if(h){h.style.cssText='position:absolute;top:40px;left:0;right:0;z-index:999';el.appendChild(h);}
  const per=s.every||0.55,cwid=s.cardW||580,chei=s.cardH||380;
  const cards=s.items.map((it,i)=>{let c;if(it.code!==undefined){c=codePanel(it.code,it.lang,it.file||'',cwid,chei);c._pre.innerHTML=c._lines.slice(0,Math.floor((chei-60)/26)).join('\\n');c._pre.style.fontSize='18px';}else{c=res(it.result,cwid,chei);}
    c.classList.add('card');c.style.zIndex=i+1;el.appendChild(c);const side=i%2?1:-1;
    c._rot=(rnd(i)*14-7);c._x=side*(170+rnd(i+7)*70);c._y=(rnd(i+3)*60-30);return c;});
  return t=>cards.forEach((c,i)=>{const st=0.3+i*per,a=pr(t,st,st+0.4);c.style.opacity=t<st?0:1;
    const sc=1.5-0.5*a;c.style.transform='translate(calc(-50% + '+c._x+'px), calc(-50% + '+(c._y+260*(1-a))+'px)) rotate('+(c._rot*a+(1-a)*c._rot*3)+'deg) scale('+sc+')';});};
B.layers=(s,el)=>{
  el.style.justifyContent='flex-start';
  if(s.title)el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));
  const n=s.items.length,cw=s.cardW||860,step=s.step||40,hs=s.items.map(i=>i.h||300),hmax=Math.max(...hs);
  const stage=document.createElement('div');stage.style.cssText='position:relative;width:'+cw+'px;height:'+(hmax+n*step+16)+'px;margin-top:44px';el.appendChild(stage);
  const note=document.createElement('div');note.style.cssText='position:relative;height:40px;width:100%;margin-top:14px';el.appendChild(note);
  const cards=s.items.map((it,i)=>{const c=document.createElement('div');c.style.cssText='position:absolute;left:0;top:'+((n-1)*step)+'px;width:'+cw+'px';
    const tab=document.createElement('div');tab.className='mono';tab.textContent=it.label||'';tab.style.cssText='position:absolute;top:-38px;left:'+(18+i*130)+'px;height:38px;padding:0 18px;line-height:38px;font-size:24px;font-weight:700;border-radius:12px 12px 0 0;background:var(--ac);color:var(--bg)';
    const rb=res(it.result,cw,it.h||300);rb.style.boxShadow='none';rb.style.borderRadius='0 0 14px 14px';c.style.cssText+=';background:#fff;border-radius:14px;padding-top:'+step+'px;box-shadow:0 18px 50px var(--shadow,rgba(0,0,0,.45))';c.appendChild(tab);c.appendChild(rb);stage.appendChild(c);
    const nt=document.createElement('div');nt.innerHTML=it.note||'';nt.style.cssText='position:absolute;left:0;right:0;text-align:center;font-size:25px;color:var(--ink)';note.appendChild(nt);return {c,nt};});
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  const per=s.every||1.6,st=i=>0.4+i*per;
  return t=>{cards.forEach((k,i)=>{const a=pr(t,st(i),st(i)+0.6);let up=0;for(let j=i+1;j<n;j++)up+=pr(t,st(j),st(j)+0.6);
    k.c.style.opacity=t<st(i)?0:Math.min(1,a*1.6);k.c.style.transform='translate('+(70*(1-a))+'px,'+(50*(1-a)-up*step)+'px)';
    const on=pr(t,st(i)+0.3,st(i)+0.8)*(i<n-1?1-pr(t,st(i+1),st(i+1)+0.4):1);k.nt.style.opacity=on;});
    if(cap)cap.style.opacity=pr(t,st(n-1)+1.2,st(n-1)+1.8);};};
B.screens=(s,el)=>{
  if(s.title)el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));
  const w=s.w||860,h=s.h||500,n=s.items.length;
  const box=document.createElement('div');box.style.cssText='position:relative;width:'+w+'px;height:'+h+'px';el.appendChild(box);
  const cap=Object.assign(document.createElement('div'),{className:'cap'});el.appendChild(cap);
  const shots=s.items.map(it=>{const r=res(it.result,w,h);r.style.cssText+=';position:absolute;left:0;top:0';box.appendChild(r);return r;});
  return t=>{const seg=s.dur/n;const i=Math.min(n-1,Math.floor(t/seg)),lt=t-i*seg;
    shots.forEach((r,j)=>{if(j!==i){r.style.opacity=0;return;}const a=Math.min(pr(lt,0,0.35),1-pr(lt,seg-0.3,seg));r.style.opacity=a;
      r.style.transform='translateX('+(24*(1-pr(lt,0,0.5)))+'px) scale('+(1+0.025*lt/seg)+')';});
    cap.innerHTML=s.items[i].caption||'';cap.style.opacity=pr(lt,0.2,0.6);};};
B.zoom=(s,el)=>{
  if(s.title)el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));
  const row=document.createElement('div');row.style.cssText='display:flex;gap:36px;justify-content:center';el.appendChild(row);
  const asp=s.aspect||1,avail=H-(s.title?190:110)-(s.caption?50:0),pw=Math.min((W-112-36)/2,avail*asp),ph=pw/asp;
  const fx=(s.focus||[0.5,0.5])[0],fy=(s.focus||[0.5,0.5])[1],zmax=s.max||12;
  const mk=(r,label)=>{const col=document.createElement('div');col.style.cssText='display:flex;flex-direction:column;align-items:center;gap:10px';
    const f=document.createElement('div');f.className='result';f.style.cssText='width:'+pw+'px;height:'+ph+'px';
    const inner=document.createElement('div');inner.style.cssText='width:100%;height:100%;transform-origin:'+(fx*100)+'% '+(fy*100)+'%;background:#fff';
    if(r.svg){inner.innerHTML=r.svg;const g=inner.querySelector('svg');g.removeAttribute('width');g.removeAttribute('height');g.style.cssText='display:block;width:100%;height:100%';}
    else if(r.src){const i=new Image();i.src=r.src;i.style.cssText='display:block;width:100%;height:100%;object-fit:fill';inner.appendChild(i);}
    f.appendChild(inner);col.appendChild(f);const l=document.createElement('div');l.className='mono';l.style.cssText='font-size:22px;color:var(--dim)';l.innerHTML=label||'';col.appendChild(l);row.appendChild(col);return {inner,l};};
  const A=mk(s.a,s.labelA),Bp=mk(s.b,s.labelB);
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  const t0=0.8,t1=s.dur-2.2;
  return t=>{const p=clamp((t-t0)/(t1-t0)),e=p*p*(3-2*p),z=Math.exp(Math.log(zmax)*e);
    A.inner.style.transform=Bp.inner.style.transform='scale('+z+')';
    const sh=pr(t,t0,t0+0.4);A.l.style.opacity=Bp.l.style.opacity=sh;
    A.l.innerHTML=(s.labelA||'')+(p>0?' <b style="color:var(--ac)">'+(z<10?z.toFixed(1):Math.round(z))+'x</b>':'');
    Bp.l.innerHTML=(s.labelB||'')+(p>0?' <b style="color:var(--ac2)">'+(z<10?z.toFixed(1):Math.round(z))+'x</b>':'');
    if(cap)cap.style.opacity=pr(t,t1+0.2,t1+0.8);};};
B.bars=(s,el)=>{
  el.style.justifyContent='flex-start';
  if(s.title)el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));
  const dec=s.decimals==null?2:s.decimals,unit=s.unit||'',fmt=v=>v.toFixed(dec).replace('.',s.comma===false?'.':',')+(unit?' '+unit:'');
  const vals=s.items.map(i=>i.value),mn=s.min==null?0:s.min,mx=s.max||Math.max(...vals)*1.02;
  const row=document.createElement('div');row.style.cssText='display:flex;gap:40px;align-items:center;width:100%;justify-content:center;flex:1';el.appendChild(row);
  const list=document.createElement('div');list.style.cssText='display:flex;flex-direction:column;gap:'+(s.gap||13)+'px;width:'+(s.big?760:1040)+'px';row.appendChild(list);
  const per=s.every||0.45,bw=(s.big?760:1040)-300;
  const rows=s.items.map((it,i)=>{const r=document.createElement('div');r.style.cssText='display:flex;align-items:center;gap:16px;height:'+(s.barH||46)+'px';
    const lab=document.createElement('div');lab.style.cssText='width:230px;font-size:21px;line-height:1.1;text-align:right;color:'+(it.ref?'var(--dim)':'var(--ink)');lab.innerHTML=it.label+(it.note?'<div style="font-size:15px;color:var(--dim);margin-top:2px">'+it.note+'</div>':'');
    const track=document.createElement('div');track.style.cssText='flex:1;position:relative;height:100%';
    const bar=document.createElement('div');const col=it.ref?'repeating-linear-gradient(135deg,#59606f 0 8px,#454b59 8px 16px)':(i===0?'linear-gradient(90deg,var(--ac),var(--ac2))':'linear-gradient(90deg,color-mix(in srgb,var(--ac) 55%,var(--bg)),color-mix(in srgb,var(--ac2) 55%,var(--bg)))');
    bar.style.cssText='position:absolute;left:0;top:0;bottom:0;border-radius:8px;background:'+col+(i===0?';box-shadow:0 0 22px color-mix(in srgb,var(--ac) 60%,transparent)':'');
    const v=document.createElement('div');v.className='mono';v.style.cssText='position:absolute;top:0;bottom:0;display:flex;align-items:center;font-size:22px;font-weight:700;white-space:nowrap;color:'+(it.ref?'var(--dim)':i===0?'var(--ac)':'var(--ink)');
    track.append(bar,v);r.append(lab,track);list.appendChild(r);return {r,bar,v,w:(it.value-mn)/(mx-mn)*bw,it};});
  if(s.min!=null){const n=document.createElement('div');n.style.cssText='font-size:15px;color:var(--dim);text-align:right;margin-top:-4px';n.textContent='eje desde '+s.min+' '+unit;if(s.axisNote)n.textContent=s.axisNote;list.appendChild(n);}
  let big=null,bn=null;
  if(s.big){const b=s.big;big=document.createElement('div');big.className='panel';big.style.cssText='width:360px;padding:34px 24px;text-align:center';
    big.innerHTML='<div style="font-size:23px;color:var(--dim);margin-bottom:10px">'+b.label+'</div><div class="mono" style="font-size:'+(b.fs||64)+'px;font-weight:800;line-height:1;white-space:nowrap;color:var(--ac)"></div><div style="font-size:23px;margin-top:12px;color:var(--ac2);font-weight:600">'+(b.sub||'')+'</div>';
    row.appendChild(big);bn=big.children[1];}
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  const t0=0.4,tEnd=t0+s.items.length*per+0.5;
  return t=>{rows.forEach((k,i)=>{const st=t0+i*per,a=pr(t,st,st+0.7);k.r.style.opacity=t<st?0:Math.min(1,a*2);
      k.bar.style.width=(k.w*a)+'px';const cur=mn+(k.it.value-mn)*a;k.v.textContent=fmt(cur);k.v.style.left=(k.w*a+12)+'px';});
    if(big){const b=s.big,c=pr(t,tEnd-0.2,tEnd+1.6);big.style.opacity=pr(t,tEnd-0.4,tEnd+0.2);big.style.transform='translateY('+(20*(1-pr(t,tEnd-0.4,tEnd+0.2)))+'px)';
      bn.textContent=(b.prefix||'')+((b.from||0)+(b.to-(b.from||0))*c).toFixed(dec).replace('.',',')+' '+(b.unit||unit);}
    if(cap)cap.style.opacity=pr(t,tEnd+1.4,tEnd+2.0);};};
B.evidence=(s,el)=>{
  el.style.justifyContent='flex-start';
  if(s.title)el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));
  const d=s.data,row=document.createElement('div');row.style.cssText='display:flex;gap:34px;align-items:flex-start;width:100%;justify-content:center';el.appendChild(row);
  const paper=document.createElement('div');paper.className='result';paper.style.cssText='width:'+(s.paperW||700)+'px;display:block;padding:26px 32px;color:#1b1b1b;text-align:left';row.appendChild(paper);
  const hd=document.createElement('div');hd.style.cssText='font-size:26px;font-weight:800;color:#111';hd.textContent=d.title||'';paper.appendChild(hd);
  const body=document.createElement('div');body.style.cssText='font-size:'+(s.fontSize||23)+'px;line-height:1.5;margin-top:10px;color:#222';paper.appendChild(body);
  // Find every quote in the text, in reading order; marks are placed by position, not by list order.
  const hits=[];d.marks.forEach((m,mi)=>m.quotes.forEach(q=>{const at=d.text.indexOf(q);if(at>=0)hits.push({at,end:at+q.length,mi});}));
  hits.sort((a,b)=>a.at-b.at);
  const order=[];hits.forEach(h=>{if(!order.includes(h.mi))order.push(h.mi);});
  const hs=[];let pos=0;
  hits.forEach(h=>{if(h.at<pos)return;body.appendChild(document.createTextNode(d.text.slice(pos,h.at)));
    const m=document.createElement('mark');m.textContent=d.text.slice(h.at,h.end);m.style.cssText='color:inherit;padding:1px 3px;border-radius:4px;background:linear-gradient(var(--ac),var(--ac)) no-repeat 0 100%/0% 100%;background-color:transparent';body.appendChild(m);hs.push({m,mi:h.mi});pos=h.end;});
  body.appendChild(document.createTextNode(d.text.slice(pos)));
  const col=document.createElement('div');col.style.cssText='display:flex;flex-direction:column;gap:14px;width:'+(s.chipW||430)+'px;padding-top:6px';row.appendChild(col);
  const per=s.per||1.15,t0=0.7;
  const chips=order.map(mi=>{const m=d.marks[mi];const c=document.createElement('div');c.style.cssText='background:var(--panel);border:1px solid var(--line,rgba(255,255,255,.12));border-left:7px solid var(--ac);border-radius:12px;padding:12px 18px';
    c.innerHTML='<div style="font-size:24px;font-weight:700">'+esc(m.label)+(m.tag?'<span class="mono" style="float:right;color:var(--ac);font-size:21px">'+esc(m.tag)+'</span>':'')+'</div><div style="font-size:19px;color:var(--dim);margin-top:4px">&ldquo;'+esc(m.quotes[0])+'&rdquo;</div>';col.appendChild(c);return {c,mi};});
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  return t=>{paper.style.opacity=pr(t,0,0.5);
    const idx=mi=>order.indexOf(mi);
    hs.forEach(h=>{const a=pr(t,t0+idx(h.mi)*per,t0+idx(h.mi)*per+0.5);h.m.style.backgroundSize=(a*100)+'% 100%';});
    chips.forEach((k,i)=>{const a=pr(t,t0+i*per+0.35,t0+i*per+0.85);k.c.style.opacity=a;k.c.style.transform='translateX('+(40*(1-a))+'px)';});
    if(cap)cap.style.opacity=pr(t,t0+order.length*per+0.2,t0+order.length*per+0.8);};};
B.board=(s,el)=>{
  const D=s.data,n=D.steps.length,nc=D.columns.length;
  if(s.title)el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));
  const cw=Math.floor((W-112-(nc-1)*22)/nc),ch=112,gap=10,bh=3*(ch+gap)+56;
  const bd=document.createElement('div');bd.style.cssText='position:relative;width:'+(W-112)+'px;height:'+bh+'px';el.appendChild(bd);
  D.columns.forEach((c,i)=>{const k=document.createElement('div');k.style.cssText='position:absolute;top:0;height:'+bh+'px;left:'+(i*(cw+22))+'px;width:'+cw+'px;border-radius:16px;background:rgba(255,255,255,.04);border:1px solid var(--line,rgba(255,255,255,.1))';
    k.innerHTML='<div style="text-align:center;font-size:24px;font-weight:700;padding-top:12px;color:'+(i===nc-1?'var(--ac2)':'var(--dim)')+'">'+esc(c)+'</div>';bd.appendChild(k);});
  const cards=D.cards.map(c=>{const d=document.createElement('div');d.style.cssText='position:absolute;width:'+(cw-28)+'px;height:'+ch+'px;border-radius:12px;padding:12px 16px;background:var(--panel);border:2px solid var(--line,rgba(255,255,255,.14));box-shadow:0 8px 24px var(--shadow,rgba(0,0,0,.4))';
    d.innerHTML='<div style="font-size:24px;font-weight:600;line-height:1.2">'+esc(c.title)+'</div><div class="mono" style="font-size:18px;color:var(--dim);margin-top:8px"></div>';bd.appendChild(d);return {c,d,sub:d.lastChild};});
  const lab=document.createElement('div');lab.className='mono';lab.style.cssText='margin-top:22px;height:44px;font-size:30px;font-weight:700;color:var(--ac2);text-align:center';el.appendChild(lab);
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  const t0=0.9,per=s.every||(s.dur-t0-1.3)/Math.max(1,n-1);
  const rows=k=>{const cnt=D.columns.map(()=>0),r={};D.cards.forEach((c,i)=>{r[i]=cnt[c.stages[k]]++;});return r;};
  const R=D.steps.map((_,k)=>rows(k));
  const pos=(i,k)=>({x:D.cards[i].stages[k]*(cw+22)+14,y:52+R[k][i]*(ch+gap)});
  return t=>{const f=(t-t0)/per,k=Math.max(0,Math.min(n-1,Math.floor(f))),fr=t<t0?0:(k>=n-1?0:pr(f-k,0,0.55));
    const k2=Math.min(n-1,k+1);
    cards.forEach((o,i)=>{const a=pos(i,k),b=pos(i,k2),x=a.x+(b.x-a.x)*fr,y=a.y+(b.y-a.y)*fr;
      const st=D.cards[i].stages,done=(fr>0.5?st[k2]:st[k])===nc-1,bl=(fr>0.5?(D.cards[i].blocked||[])[k2]:(D.cards[i].blocked||[])[k])||'';
      const lift=(a.x!==b.x)?Math.sin(Math.PI*fr)*10:0;
      o.d.style.transform='translate('+x+'px,'+(y-lift)+'px)';o.d.style.opacity=pr(t,0.1+i*0.15,0.6+i*0.15)*(bl?0.6:1);
      o.d.style.borderColor=done?'var(--ac2)':(bl?'var(--line,rgba(255,255,255,.14))':'var(--ac)');
      o.sub.innerHTML=bl?'<span style="color:var(--n)">blocked by '+esc(bl)+'</span>':esc(D.cards[i].id)+(done?' <span style="color:var(--ac2)">✓ merged</span>':'');});
    const cur=t<t0?-1:Math.min(n-1,Math.floor(f+0.45));lab.textContent=cur>=0?D.steps[cur]:'';lab.style.opacity=t<t0?0:1;
    if(cap)cap.style.opacity=pr(t,t0+per*(n-1)+0.6,t0+per*(n-1)+1.2);};};
B.morph=(s,el)=>{
  const h=s.title?Object.assign(document.createElement('h2'),{innerHTML:s.title}):null;if(h)el.appendChild(h);
  const w=s.w||1000,hh=s.h||550;
  const box=document.createElement('div');box.className='morph';box.style.cssText='position:relative;width:'+w+'px;height:'+hh+'px';
  const img=r=>{if(r.src){const i=new Image();i.src=r.src;return i;}const d=document.createElement('div');d.style.cssText='width:100%;height:100%;overflow:hidden;background:#fff;color:#111';if(r.svg){d.innerHTML=r.svg;const g=d.querySelector('svg');g.removeAttribute('width');g.removeAttribute('height');g.style.cssText='width:100%;height:100%';}else d.innerHTML=r.html||'';return d;};
  const A=document.createElement('div');A.appendChild(img(s.from));
  const Bt=document.createElement('div');Bt.appendChild(img(s.to));
  const dv=document.createElement('div');dv.className='div';
  const cl=Object.assign(document.createElement('div'),{className:'chip l',textContent:s.fromLabel||''});
  const cr=Object.assign(document.createElement('div'),{className:'chip r',textContent:s.toLabel||''});
  box.append(A,Bt,dv,cl,cr);el.appendChild(box);
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  const t0=s.sweep?s.sweep[0]:1.4,t1=s.sweep?s.sweep[1]:3.4;
  return t=>{if(h)h.style.opacity=pr(t,0,0.5);box.style.opacity=pr(t,0,0.5);
    const x=1-pr(t,t0,t1);// 1 = all "from", 0 = all "to"
    // "to" shows right of the divider, "from" left of it
    Bt.style.clipPath='inset(0 0 0 '+(x*100)+'%)';A.style.clipPath='inset(0 '+((1-x)*100)+'% 0 0)';
    dv.style.left=(x*100)+'%';dv.style.opacity=(x>0.003&&x<0.997)?1:0;
    cl.style.opacity=x>0.2?1:0;cr.style.opacity=x<0.8?1:0;
    if(cap)cap.style.opacity=pr(t,t1,t1+0.6);};};
B.gallery=(s,el)=>{
  if(s.title)el.appendChild(Object.assign(document.createElement('h2'),{innerHTML:s.title}));
  const cols=s.cols||4,gw=W-112,cw=(gw-(cols-1)*18)/cols,rows=Math.ceil(s.items.length/cols),lab=s.items.some(i=>i.label)?30:0,ch=Math.min(cw*(s.ratio||0.66),(H-(s.title?190:110)-(s.caption?50:0)-(rows-1)*18)/rows-lab);
  const g=document.createElement('div');g.style.cssText='display:grid;gap:18px;grid-template-columns:repeat('+cols+','+cw+'px)';el.appendChild(g);
  const cells=s.items.map(it=>{const w=document.createElement('div');w.style.cssText='display:flex;flex-direction:column;align-items:center;gap:8px;position:relative';w._label=it.label||'';w.appendChild(res(it.result,cw,ch));if(it.label){const l=document.createElement('div');l.className='mono';l.style.cssText='font-size:18px;color:var(--dim)';l.textContent=it.label;w.appendChild(l);}g.appendChild(w);return w;});const per=s.every||0.12;
  const cap=s.caption?Object.assign(document.createElement('div'),{className:'cap',innerHTML:s.caption}):null;if(cap)el.appendChild(cap);
  if(s.zoomIn){
    // Each item opens large in the middle with its name, then flies to its cell.
    const per2=s.every||0.85,big=Object.assign(document.createElement('div'),{className:'mono'});big.style.cssText='position:absolute;left:0;right:0;text-align:center;font-size:34px;font-weight:700;color:var(--ac2);z-index:99';el.appendChild(big);
    let geo=null;const measure=()=>{geo=cells.map(c=>{c.style.transform='none';const r=c.firstChild.getBoundingClientRect(),S=Math.min((s.bigW||720)/r.width,(s.bigH||380)/r.height);return {dx:W/2-(r.left+r.width/2),dy:H/2+15-(r.top+r.height/2),S,h:r.height};});};
    return t=>{if(!geo)measure();let cur=-1;
      cells.forEach((c,i)=>{const g=geo[i],st=0.3+i*per2,a=pr(t,st,st+0.25),f=pr(t,st+0.6,st+0.95);
        if(t<st){c.style.opacity=0;return;}
        const sc=(g.S*(0.85+0.15*a))*(1-f)+f,x=g.dx*(1-f),y=g.dy*(1-f);
        c.style.opacity=a;c.style.zIndex=f<1?10:1;c.style.transform='translate('+x+'px,'+y+'px) scale('+sc+')';
        const l=c.children[1];if(l)l.style.opacity=f;if(t<st+0.95)cur=i;});
      if(cur>=0){const g=geo[cur],st=0.3+cur*per2;big.textContent=cells[cur]._label;big.style.top=(H/2+15+g.h*g.S/2+14)+'px';big.style.opacity=Math.min(pr(t,st+0.05,st+0.3),1-pr(t,st+0.5,st+0.7));}else big.style.opacity=0;
      if(cap)cap.style.opacity=pr(t,0.5+cells.length*per2,1+cells.length*per2);};}
  return t=>{cells.forEach((c,i)=>{const a=pr(t,0.3+i*per,0.7+i*per);c.style.opacity=a;c.style.transform='scale('+(0.8+0.2*a)+')';});if(cap)cap.style.opacity=pr(t,0.5+cells.length*per,1+cells.length*per);};};
let acc=0;const R=SC.map((s,i)=>{const el=document.createElement('div');el.className='scene';document.getElementById('root').appendChild(el);const upd=B[s.type](s,el);const st=acc;acc+=s.dur;return {el,upd,st,dur:s.dur};});
// Trim each drawing's canvas to what is drawn, so a small drawing fills its frame.
document.querySelectorAll('.result > svg').forEach(g=>{try{const b=g.getBBox();if(b.width>0&&b.height>0){const m=Math.max(b.width,b.height)*0.04;g.setAttribute('viewBox',[b.x-m,b.y-m,b.width+2*m,b.height+2*m].join(' '));}}catch(e){}});
// Fit text-mode results to their frame.
document.querySelectorAll('.result > pre').forEach(x=>{const d=x.parentElement,f=parseFloat(x.style.fontSize);const k=Math.min((d.clientWidth-8)/x.scrollWidth,(d.clientHeight-8)/x.scrollHeight);x.style.fontSize=(f*k)+'px';});
window.TOTAL=acc;
window.seek=t=>{R.forEach((r,i)=>{const lt=t-r.st;const first=i===0,last=i===R.length-1;
  const vin=first?1:clamp(lt/FADE),vout=last?1:clamp((r.dur-lt)/FADE);const v=Math.min(vin,vout);
  r.el.style.opacity=(lt>=-0.001&&lt<=r.dur)?v:0;r.el.style.visibility=(lt>=-0.001&&lt<=r.dur)?'visible':'hidden';if(lt>=0&&lt<=r.dur)r.upd(lt);});};
</script></body></html>`;

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'));
  const browser = await chromium.launch();
  const pg = await browser.newPage({ viewport: { width: W, height: H } });
  const errors = [];
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.setContent(page, { waitUntil: 'load' });
  if (errors.length) throw new Error(`storyboard page failed: ${errors.join('; ')}`);
  await pg.evaluate(() => document.fonts.ready);
  const total = await pg.evaluate(() => window.TOTAL);
  const n = args.includes('--no-video') ? 0 : Math.round(total * fps);
  for (let f = 0; f < n; f++) {
    await pg.evaluate((t) => window.seek(t), f / fps);
    await pg.screenshot({ path: path.join(tmp, `f${String(f).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 92 });
  }
  if (args.includes('--still')) {
    await pg.evaluate((t) => window.seek(t), Number(opt('--still')));
    await pg.screenshot({ path: `${out}-still.png` });
  }
  await browser.close();
  if (args.includes('--no-video')) {
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`${out}-still.png`);
    return;
  }
  const inp = ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmp, 'f%05d.jpg')];
  execFileSync('ffmpeg', [...inp, '-c:v', 'libx264', '-profile:v', 'main', '-level', '4.0', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', `${out}.mp4`]);
  const gfps = Number(opt('--gif-fps', Math.min(fps, 12)));
  execFileSync('ffmpeg', [...inp, '-vf', `fps=${gfps},scale=${gifWidth}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${opt('--gif-colors', 160)}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, `${out}.gif`]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`${out}.mp4 ${out}.gif (${total.toFixed(1)} s, ${n} frames)`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
