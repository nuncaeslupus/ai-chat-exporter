(function(){
  var NS = '__LS_NS__';
  // A reviewed copy (--bake) shows only the notes it was built with: nothing from
  // this browser's storage, nothing editable.
  var BAKED = __BAKED__;
  // The comment control: a speech bubble, not a pencil, which read as "edit this text".
  var BUBBLE='__BUBBLE__';
  var tas = Array.prototype.slice.call(document.querySelectorAll('.note-ta'));
  // Pictures pasted or dropped onto a note, per note key, as data URLs. Kept in
  // IndexedDB rather than localStorage: a few screenshots fill localStorage's
  // ~5 MB, which would then refuse the note text as well.
  var PICS={},picPending={};
  // Settles once this browser's stored pictures are read (or cannot be): every
  // change to a note's pictures waits on it.
  var picsReady=Promise.resolve();
  var SEED_PICS=(typeof SPEC_SEED_PICTURES!=='undefined')?SPEC_SEED_PICTURES:{};
  function hasPics(t){var p=PICS[t.dataset.key];return !!(p&&p.length);}
  function hasNote(t){return t.value.trim()!==''||hasPics(t);}

  function autoGrow(t){t.style.height='auto';t.style.height=(t.scrollHeight)+'px';}
  function setFilled(t){var box=t.closest('.note');if(box){box.classList.toggle('filled',hasNote(t));}}
  function updateCount(){
    var n=0;tas.forEach(function(t){if(hasNote(t))n++;});
    var el=document.getElementById('count');if(el){el.textContent=n+' / '+tas.length+' notes';}
    return n;
  }
  var lsOK=true,dirty=false;
  try{localStorage.setItem('__vs__','1');localStorage.removeItem('__vs__');}catch(e){lsOK=false;}
  var WARN='⚠ Not saving — tap Save / Export';
  function nowStamp(){var d=new Date();return pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());}
  function setState(txt,cls){var el=document.getElementById('savestate');if(el){el.textContent=txt;el.className='savestate '+(cls||'');}}
  // An edit still inside the 350 ms debounce is saved on the way out, so closing
  // the page right after typing (no blur) no longer loses it (#541).
  function flushSaves(){Object.keys(pending).forEach(function(k){clearTimeout(saveTimers[k]);save(pending[k]);});pending={};}
  window.addEventListener('pagehide',flushSaves);
  // A picture this browser refused to store exists only in the page: leaving
  // warns, whatever a text-only copy to the clipboard did to `dirty`.
  var unstored={},storing={};
  // A picture still being prepared (picPending) or written (storing) is not yet
  // kept: closing the page then would drop it, whatever "Saved" says.
  function picsBusy(){return Object.keys(storing).length>0||Object.keys(picPending).some(function(k){return picPending[k]>0;});}
  window.addEventListener('beforeunload',function(e){flushSaves();
    if((!lsOK&&dirty)||Object.keys(unstored).length||picsBusy()){e.preventDefault();e.returnValue='';}});

  var saveTimers={},pending={};
  function save(t){
    if(!lsOK){dirty=true;setState(WARN,'warn');return;}
    var k=NS+t.dataset.key;
    try{
      // An empty note is stored as "", not removed: a missing key means "never
      // touched" and the loader falls back to the seed, so removing it brought a
      // seeded note back after the reviewer had deliberately cleared it (#477).
      localStorage.setItem(k,t.value.trim()===''?'':t.value);
      // A block note keeps its quote beside it, so it still says what it was
      // about after its paragraph changes (export and re-seed read `<key>~q`).
      if(t.closest('.bnote')){localStorage.setItem(k+'~q',t.dataset.quote||'');}
      dirty=true;setState('✓ Saved '+nowStamp(),'ok');
    }catch(e){dirty=true;lsOK=false;document.getElementById('warnbar').style.display='block';setState(WARN,'warn');}
  }
  var SEED=(typeof SPEC_SEED_NOTES!=='undefined')?SPEC_SEED_NOTES:{};
  function wire(t){
    // Seed first, then let storage override it. With the read inside the same
    // try as the seed, a throwing localStorage skipped the seed too and the
    // reader came up empty exactly when it could save nothing (#477).
    if(Object.prototype.hasOwnProperty.call(SEED,t.dataset.key)){
      var sv=SEED[t.dataset.key];if(typeof sv==='string'){t.value=sv;}}
    if(!BAKED){try{var v=localStorage.getItem(NS+t.dataset.key);if(v!=null){t.value=v;}}catch(e){}}
    var sp=SEED_PICS[t.dataset.key];
    if(Array.isArray(sp)&&!PICS[t.dataset.key]){PICS[t.dataset.key]=sp.filter(function(s){return typeof s==='string';});}
    renderPics(t);
    autoGrow(t);setFilled(t);
    if(!BAKED){wirePictureInput(t);}
    t.addEventListener('input',function(){
      autoGrow(t);setFilled(t);updateCount();dirty=true;
      var k=t.dataset.key;pending[k]=t;
      clearTimeout(saveTimers[k]);
      saveTimers[k]=setTimeout(function(){delete pending[k];save(t);},350);
    });
    t.addEventListener('blur',function(){
      save(t);
      // An emptied block note folds away again; its comment button stays to reopen it.
      var box=t.closest('.bnote');
      if(box&&!hasNote(t)&&!picPending[t.dataset.key]){closeBlock(box);}
    });
  }

  // ---- Pictures in notes. Ctrl+V of a screenshot, or a picture file dropped on
  // the field, attaches it to that note: a thumbnail under the field (tap to
  // enlarge, × to remove), kept in IndexedDB, carried by Save / Export.
  var PIC_EDGE=1600,PIC_KEEP=300*1024;
  function picFiles(dt){
    var out=[];if(!dt)return out;
    if(dt.items&&dt.items.length){Array.prototype.forEach.call(dt.items,function(it){
      if(it.kind==='file'&&/^image\//.test(it.type)){var f=it.getAsFile();if(f)out.push(f);}});}
    else if(dt.files){Array.prototype.forEach.call(dt.files,function(f){if(/^image\//.test(f.type))out.push(f);});}
    return out;
  }
  function hasFiles(dt){return !!dt&&Array.prototype.indexOf.call(dt.types||[],'Files')>=0;}
  function asDataURL(blob){return new Promise(function(res,rej){var r=new FileReader();
    r.onload=function(){res(String(r.result));};r.onerror=function(){rej(r.error);};r.readAsDataURL(blob);});}
  // A full-screen screenshot stays legible at 1600 px on its long edge; a small
  // picture is kept as it came, and a re-encode stays PNG when that is small
  // (text and UI compress well in it), JPEG otherwise.
  function shrink(file){
    return new Promise(function(res,rej){
      var u=URL.createObjectURL(file),im=new Image();
      im.onload=function(){
        URL.revokeObjectURL(u);
        var w=im.naturalWidth,h=im.naturalHeight,s=Math.min(1,PIC_EDGE/Math.max(w,h,1));
        if(s===1&&file.size<=PIC_KEEP&&/^image\/(png|jpeg|gif|webp)$/.test(file.type)){asDataURL(file).then(res,rej);return;}
        var c=document.createElement('canvas');c.width=Math.max(1,Math.round(w*s));c.height=Math.max(1,Math.round(h*s));
        var g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(im,0,0,c.width,c.height);
        var png=c.toDataURL('image/png');
        res(png.length<=PIC_KEEP*4/3?png:c.toDataURL('image/jpeg',0.85));
      };
      im.onerror=function(){URL.revokeObjectURL(u);rej(new Error('unreadable picture'));};
      im.src=u;
    });
  }
  var picDB=null,picLost=false; // picLost: the stored pictures could not be read, so writing would replace them with a partial list
  function openPicDB(){
    if(picDB)return picDB;
    picDB=new Promise(function(res,rej){
      try{var r=indexedDB.open('arsenal-reader-pictures',1);
        r.onupgradeneeded=function(){r.result.createObjectStore('pics');};
        r.onsuccess=function(){r.result.onversionchange=function(){r.result.close();picDB=null;};res(r.result);};
        r.onerror=function(){rej(r.error);};r.onblocked=function(){rej(new Error('picture store blocked'));};
        setTimeout(function(){rej(new Error('picture store timed out'));},5000);}
      catch(e){rej(e);}
    });
    return picDB;
  }
  function picTx(mode,fn){return openPicDB().then(function(db){return new Promise(function(res,rej){
    var tx=db.transaction('pics',mode),out=fn(tx.objectStore('pics'));
    tx.oncomplete=function(){res(out&&'result' in out?out.result:undefined);};
    tx.onerror=tx.onabort=function(){rej(tx.error||new Error('picture store failed'));};});});}
  // A picture that could not be stored stays on the page and in the export; the
  // reviewer is told, in the note and in the bar, so it is never lost silently.
  function picSaved(t,ok){
    var box=t.closest('.note'),w=box&&box.querySelector('.npic-warn');
    if(ok){delete unstored[t.dataset.key];}else{unstored[t.dataset.key]=1;}
    if(!box)return;
    if(ok){if(w)w.remove();return;}
    dirty=true;
    if(!w){w=document.createElement('p');w.className='npic-warn';w.setAttribute('role','alert');
      w.textContent='⚠ This browser could not store the picture. It stays until you close the page — use Save / Export to keep it.';
      box.appendChild(w);}
    setState('⚠ Picture not stored — tap Save / Export','warn');
  }
  function seededPics(k){var s=SEED_PICS[k];return Array.isArray(s)&&s.length>0;}
  function storePics(t){
    var k=t.dataset.key,v=(PICS[k]||[]).slice();
    // A note left with no pictures loses its entry rather than keeping an empty
    // one — unless the page was built with pictures for it: then the empty list
    // is the reviewer's choice, and it must outrank the seed on the next load.
    var p;try{if(picLost)throw new Error('stored pictures not read');p=picTx('readwrite',function(st){if(v.length||seededPics(k)){st.put(v,NS+k);}else{st.delete(NS+k);}});}
    catch(e){p=Promise.reject(e);}
    storing[k]=(storing[k]||0)+1;
    function done(ok){if(--storing[k]<=0)delete storing[k];picSaved(t,ok);}
    return p.then(function(){done(true);},function(){done(false);});
  }
  function renderPics(t){
    var box=t.closest('.note');if(!box)return;
    var list=PICS[t.dataset.key]||[],wrap=box.querySelector('.npics');
    if(!list.length){if(wrap)wrap.remove();return;}
    if(!wrap){wrap=document.createElement('div');wrap.className='npics';t.parentNode.insertBefore(wrap,t.nextSibling);}
    wrap.textContent='';
    list.forEach(function(src,i){
      var fig=document.createElement('figure');fig.className='npic';
      var view=document.createElement('button');view.type='button';view.className='npic-view';
      view.setAttribute('aria-expanded','false');view.setAttribute('aria-label','Picture '+(i+1)+' of this note — enlarge');
      var img=document.createElement('img');img.src=src;img.alt='Picture '+(i+1)+' attached to this note';
      view.appendChild(img);
      view.addEventListener('click',function(){var on=fig.classList.toggle('big');
        view.setAttribute('aria-expanded',on?'true':'false');
        view.setAttribute('aria-label','Picture '+(i+1)+' of this note — '+(on?'shrink':'enlarge'));});
      fig.appendChild(view);
      // A mouse press would focus the button, and focus inside the note grows its
      // field, moving the button before the release: no click. Keyboard focus is
      // unaffected.
      wrap.onmousedown=function(e){if(e.target.closest('button'))e.preventDefault();};
      if(!BAKED){
        var del=document.createElement('button');del.type='button';del.className='npic-del';
        del.textContent='×';del.setAttribute('aria-label','Remove picture '+(i+1));
        // By the picture the reviewer clicked, not by its position: the stored
        // pictures may replace the displayed list before this runs, and an index
        // would then delete one that was never on screen. Gone from the list
        // by then: nothing to remove.
        del.addEventListener('click',function(){
          picsReady.then(function(){
            var at=(PICS[t.dataset.key]||[]).indexOf(src);if(at<0)return;
            PICS[t.dataset.key].splice(at,1);renderPics(t);setFilled(t);updateCount();storePics(t);
            t.focus();toast('Picture removed');});});
        fig.appendChild(del);
      }
      wrap.appendChild(fig);
    });
  }
  function addPics(t,files){
    var k=t.dataset.key;
    // Pending, so a blur before the picture lands does not fold an empty block
    // note away (and out of the export); after the stored pictures are read, so
    // a new one is added to them rather than replacing them.
    picPending[k]=(picPending[k]||0)+1;
    var attached=0;
    return files.reduce(function(chain,f){return chain.then(function(){
      return shrink(f).then(function(src){(PICS[k]=PICS[k]||[]).push(src);attached++;},
                            function(){toast('That picture could not be read');});});},picsReady)
      .then(function(){
        picPending[k]--;if(picPending[k]<=0)delete picPending[k];
        var box=t.closest('.bnote');
        // Not while another attachment to this note is still being prepared: it
        // would land on a note that is gone and miss the export.
        if(box&&!hasNote(t)&&!picPending[k]&&document.activeElement!==t){closeBlock(box);return attached;}
        renderPics(t);setFilled(t);updateCount();dirty=true;
        // Text and quote too: a block note holding only a picture still says what it is on.
        save(t);return storePics(t).then(function(){return attached;});
      });
  }
  // Says how many pictures were attached, not how many were offered: a refused
  // one has already said so, and that message must not be overwritten.
  function attachedToast(n){if(n>0)toast(n===1?'Picture attached':n+' pictures attached');}
  function wirePictureInput(t){
    var box=t.closest('.note');
    t.addEventListener('paste',function(e){
      var fs=picFiles(e.clipboardData);if(!fs.length)return;
      // A copy that is also text (cells from a spreadsheet, a passage from a
      // word processor, which put a rendering of it on the clipboard too) is a
      // text paste: it pastes as usual and attaches nothing.
      var txt='';try{txt=e.clipboardData.getData('text/plain');}catch(_){}
      if(txt)return;
      e.preventDefault();
      addPics(t,fs).then(attachedToast);
    });
    if(!box)return;
    box.addEventListener('dragover',function(e){if(hasFiles(e.dataTransfer)){e.preventDefault();box.classList.add('dropping');}});
    box.addEventListener('dragleave',function(){box.classList.remove('dropping');});
    box.addEventListener('drop',function(e){
      box.classList.remove('dropping');
      if(!hasFiles(e.dataTransfer))return;e.preventDefault();
      var fs=picFiles(e.dataTransfer);
      if(!fs.length){toast('Only pictures can be attached to a note');return;}
      addPics(t,fs).then(attachedToast);
    });
  }
  tas.forEach(wire);

  // ---- Verdicts (fine / fix / not-a-bug) and compare pairs, on pages that have
  // them: radios `.verdict input[data-key]`, selects `.cmp[data-key] select`.
  // Stored under 'v:'+NS, outside the note keys, so they never open a block note.
  var VNS='v:'+NS;
  function store(k,v){if(BAKED)return;try{localStorage.setItem(VNS+k,v);dirty=true;setState('✓ Saved '+nowStamp(),'ok');}catch(e){dirty=true;setState(WARN,'warn');}}
  function stored(k){if(BAKED)return null;try{return localStorage.getItem(VNS+k);}catch(e){return null;}}
  function radios(){return Array.prototype.filter.call(document.querySelectorAll('.verdict input[data-key]'),
    function(r){return r.type==='radio';});}
  function cmps(){return Array.prototype.filter.call(document.querySelectorAll('.cmp[data-key]'),
    function(c){return c.classList.contains('cmp');});}
  function setVerdict(k,v){radios().forEach(function(r){if(r.dataset.key===k)r.checked=(r.value===v);});}
  function verdictOf(k){var v=null;radios().forEach(function(r){if(r.dataset.key===k&&r.checked)v=r.value;});return v;}
  function pairOf(c){return Array.prototype.map.call(c.querySelectorAll('select'),function(s){return s.value;});}
  function setPair(c,p){Array.prototype.forEach.call(c.querySelectorAll('select'),function(s,i){
    if(p[i]!=null){s.value=p[i];s.dispatchEvent(new Event('change',{bubbles:true}));}});}
  radios().forEach(function(r){
    if(stored(r.dataset.key+'~v')===r.value)r.checked=true;
    if(BAKED)r.disabled=true;
    r.addEventListener('change',function(){if(r.checked)store(r.dataset.key+'~v',r.value);});
  });
  cmps().forEach(function(c){
    var s=stored(c.dataset.key+'~c');if(s){try{setPair(c,JSON.parse(s));}catch(e){}}
    c.addEventListener('change',function(){store(c.dataset.key+'~c',JSON.stringify(pairOf(c)));});
  });

  // ---- Block notes: a comment button beside every paragraph, list item and table. The key is
  // the section id plus a hash of the block's text, so a note stays with its
  // paragraph when others are added around it; `<key>~q` carries the quoted text.
  function hash(s){var h=5381;for(var i=0;i<s.length;i++){h=((h<<5)+h+s.charCodeAt(i))|0;}return (h>>>0).toString(36);}
  function plain(el){var c=el.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll('.bn-btn,.bnote,ul,ol'),function(x){x.remove();});
    return c.textContent.replace(/\s+/g,' ').trim();}
  function quoteOf(text){return text.length>90?text.slice(0,87)+'…':text;}
  var hosts={},blockBtn={};
  function hostsOf(body){
    var out=[];
    Array.prototype.forEach.call(body.children,function(el){
      var tag=el.tagName;
      if(tag==='UL'||tag==='OL'){Array.prototype.forEach.call(el.querySelectorAll('li'),function(li){out.push(li);});return;}
      if(tag==='HR')return;
      if(tag==='TABLE'||tag==='PRE'||tag==='FIGURE'){
        // These scroll sideways; the button goes on a wrapper so it does not scroll away.
        var w=document.createElement('div');el.parentNode.insertBefore(w,el);w.appendChild(el);el=w;}
      out.push(el);
    });
    return out;
  }
  Array.prototype.forEach.call(document.querySelectorAll('article.sec'),function(art){
    // Every body of the item (a proofsheet item can hold several text versions);
    // the reader has one per section.
    if(!art.querySelector('.sec-body'))return;
    var seen={},bodies=Array.prototype.filter.call(art.querySelectorAll('.sec-body'),
      function(b){return b.closest('article.sec')===art;});
    bodies.forEach(function(body){hostsOf(body).forEach(function(el){
      var text=plain(el);if(text==='')return;
      var h=hash(text);seen[h]=(seen[h]||0)+1;
      var key=art.id+'~'+h+(seen[h]>1?'-'+seen[h]:'');
      el.classList.add('bn-host');el.dataset.bkey=key;el.dataset.quote=quoteOf(text);
      var b=document.createElement('button');
      b.type='button';b.className='bn-btn';b.innerHTML=BUBBLE;
      b.title='Comment on this';b.setAttribute('aria-label','Comment on this');
      b.addEventListener('click',function(e){e.preventDefault();openBlock(key,true);});
      el.appendChild(b);hosts[key]=el;blockBtn[key]=b;
    });});
  });
  // A key with no `~` is a section note whose section is gone; it goes to the
  // unplaced area, never into whatever element happens to share its id (#541).
  function openBlock(key,focus,quote){
    var t=null;tas.forEach(function(x){if(x.dataset.key===key)t=x;});
    if(!t){
      var host=hosts[key],art=key.indexOf('~')<0?null:document.getElementById(key.split('~')[0]);
      if(!host&&!art)art=unplaced();
      var q=host?host.dataset.quote:(quote||'');
      var box=document.createElement('div');box.className='note bnote';
      var head=document.createElement('label');head.className='note-head';head.htmlFor='n-'+key;
      var ico=document.createElement('span');ico.className='note-ico';ico.innerHTML=BUBBLE;
      var lab=document.createElement('span');lab.className='note-label';lab.textContent='Your note';
      var ref=document.createElement('span');ref.className='note-ref';
      ref.textContent=host?'¶ '+q:(q?'¶ (text changed) '+q:'¶ text changed since this note');
      head.appendChild(ico);head.appendChild(lab);head.appendChild(ref);
      t=document.createElement('textarea');t.className='note-ta';t.rows=1;t.id='n-'+key;
      t.placeholder='Note on this point…';t.dataset.key=key;t.dataset.quote=q;
      if(art){t.dataset.label=art.dataset.label||'';t.dataset.part=art.dataset.part||'';t.dataset.ref=art.dataset.ref||'';}
      box.appendChild(head);box.appendChild(t);
      if(host&&host.tagName==='LI'){host.appendChild(box);}
      else if(host){host.parentNode.insertBefore(box,host.nextSibling);}
      else{var sn=art.querySelector(':scope > .note');art.insertBefore(box,sn);}
      tas.push(t);wire(t);
      if(blockBtn[key])blockBtn[key].classList.add('has');
      updateCount();
    }
    if(focus)t.focus();
    return t;
  }
  // Notes whose section no longer exists (a heading renamed or removed) are never
  // dropped: they collect here, after the document, and still export.
  function unplaced(){
    var u=document.getElementById('bn-unplaced');
    if(!u){u=document.createElement('article');u.id='bn-unplaced';u.className='sec l2';
      u.dataset.label='Unplaced notes';u.dataset.ref='unplaced';u.dataset.part='Unplaced notes';
      var h=document.createElement('h3');h.className='sec-h';h.textContent='Unplaced notes — their section changed';
      u.appendChild(h);var parts=document.querySelectorAll('section.part');
      var last=parts[parts.length-1];(last||document.body).appendChild(u);}
    return u;
  }
  function closeBlock(box){
    var t=box.querySelector('.note-ta');var i=tas.indexOf(t);if(i>=0)tas.splice(i,1);
    if(blockBtn[t.dataset.key])blockBtn[t.dataset.key].classList.remove('has');
    box.remove();updateCount();
  }
  // Reopen every block note that has text, from the seed or this browser —
  // including one whose paragraph changed, which lands at the end of its section.
  (function(){
    var keys={};
    Object.keys(SEED).forEach(function(k){keys[k]=1;});
    Object.keys(SEED_PICS).forEach(function(k){keys[k]=1;});
    if(!BAKED){try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);
      if(k&&k.indexOf(NS)===0)keys[k.slice(NS.length)]=1;}}catch(e){}}
    Object.keys(keys).sort().forEach(function(k){
      if(/~q$/.test(k))return;
      var v=null;
      if(!BAKED){try{v=localStorage.getItem(NS+k);}catch(e){}}
      if(v==null&&typeof SEED[k]==='string')v=SEED[k];
      var q=quoteFor(k);
      var sp=SEED_PICS[k];
      if((v&&v.trim()!=='')||(Array.isArray(sp)&&sp.length))openBlock(k,false,q||'');
    });
  })();
  function quoteFor(k){
    var q=null;if(!BAKED){try{q=localStorage.getItem(NS+k+'~q');}catch(e){}}
    if(q==null&&typeof SEED[k+'~q']==='string')q=SEED[k+'~q'];
    return q;
  }
  // Pictures this browser stored override the seed, as note text does. The read
  // is asynchronous; picture changes wait on `picsReady`, so none is overwritten.
  if(!BAKED){
    try{
      picsReady=openPicDB().then(function(db){return new Promise(function(res,rej){
        // Only this document's keys (one store serves every reader on this
        // origin), and an entry that holds no picture is removed as it is met —
        // except for a note the page was seeded with pictures for: there the
        // empty entry records that the reviewer removed them.
        var tx=db.transaction('pics','readwrite'),out={};
        var cur=tx.objectStore('pics').openCursor(IDBKeyRange.bound(NS,NS+'￿'));
        cur.onsuccess=function(){var c=cur.result;if(!c)return;var k=String(c.key);
          var v=Array.isArray(c.value)?c.value.filter(function(s){return typeof s==='string';}):[];
          if(v.length||seededPics(k.slice(NS.length))){out[k.slice(NS.length)]=v;}else{c.delete();}
          c.continue();};
        tx.oncomplete=function(){res(out);};tx.onerror=tx.onabort=function(){rej(tx.error);};});})
      .then(function(saved){
        Object.keys(saved).forEach(function(k){
          var t=null;tas.forEach(function(x){if(x.dataset.key===k)t=x;});
          if(!t){if(!saved[k].length)return;t=openBlock(k,false,quoteFor(k)||'');}
          PICS[k]=saved[k].filter(function(s){return typeof s==='string';});
          renderPics(t);setFilled(t);
        });
        updateCount();
      }).then(null,function(){picLost=true;});
    }catch(e){picsReady=Promise.resolve();picLost=true;}
  }
  // Reviewed copy: each note becomes its text at full length, and an empty field goes.
  if(BAKED){
    document.body.classList.add('baked');
    tas.forEach(function(t){
      var box=t.closest('.note');
      if(!hasNote(t)){box.remove();return;}
      var d=document.createElement('div');d.className='note-text';d.textContent=t.value;
      t.replaceWith(d);box.classList.add('filled');
      var lab=box.querySelector('.note-label');if(lab)lab.textContent='Review note';
    });
    return;
  }
  updateCount();
  if(lsOK){setState('✓ Auto-saving','ok');}else{document.getElementById('warnbar').style.display='block';setState(WARN,'warn');}

  function toast(msg){var el=document.getElementById('toast');el.textContent=msg;el.classList.add('show');setTimeout(function(){el.classList.remove('show');},1900);}
  function pad(n){return n<10?'0'+n:''+n;}
  function today(){var d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}
  function stamp(){var d=new Date();return today()+'-'+pad(d.getHours())+pad(d.getMinutes());}
  // Named like the reader, <repo>-<doc>-v<N>-<YYYY-MM-DD-HHMM>-notes.md, stamped at export.
  function exportBase(){return '__EXPORT_STEM__-'+stamp()+'-notes';}

  // With pictures the export is a .zip holding `<base>.md` and `<base>-img/NN.ext`,
  // the Markdown linking each picture by that path: a session reads the notes and
  // opens a picture only when a note needs it, instead of paying for it inline.
  function buildExport(base){
    var byPart={},order=[],data={},n=0,files=[],picmap={},items={};
    // Document order, so a block note sits beside its section's own note.
    tas.slice().sort(function(a,b){return a.compareDocumentPosition(b)&4?-1:1;}).forEach(function(t){
      if(!hasNote(t))return;n++;
      data[t.dataset.key]=t.value.trim()===''?'':t.value;
      if(t.closest('.bnote')){data[t.dataset.key+'~q']=t.dataset.quote||'';}
      var refs=(PICS[t.dataset.key]||[]).map(function(src){
        var m=/^data:image\/([a-z0-9.+-]+)/i.exec(src),ext=m?m[1].toLowerCase().replace('jpeg','jpg').replace('svg+xml','svg'):'png';
        var name=base+'-img/'+pad2(files.length+1)+'.'+ext;files.push({name:name,src:src});return name;});
      if(refs.length)picmap[t.dataset.key]=refs;
      // review-notes v1: one item per section, its paragraph notes as blocks.
      var k=t.dataset.key,sec=k.split('~')[0],block=!!t.closest('.bnote');
      var item=items[sec]||(items[sec]={verdict:null,note:'',blocks:[]});
      var txt=t.value.trim()===''?'':t.value;
      if(block){item.blocks.push({quote:t.dataset.quote||'',note:txt});}else{item.note=txt;}
      if(refs.length)item.pics=(item.pics||[]).concat(refs);
      var part=t.dataset.part||'Other';
      if(!byPart[part]){byPart[part]=[];order.push(part);}
      byPart[part].push({label:t.dataset.label,ref:t.dataset.ref||keyFromDom(t.dataset.key,t),
                         quote:t.closest('.bnote')?(t.dataset.quote||''):null,note:t.value,pics:refs});
    });
    var verdicts=[];
    radios().forEach(function(r){if(!r.checked)return;var k=r.dataset.key;
      (items[k]||(items[k]={verdict:null,note:'',blocks:[]})).verdict=r.value;verdicts.push([r.dataset.label||k,k,r.value]);});
    cmps().forEach(function(c){var k=c.dataset.key;if(items[k])items[k].compare=pairOf(c);});
    var lines=['# __DOC_LABEL__ notes','','_Exported '+today()+' · '+n+' note'+(n===1?'':'s')+'._','',
      '> Send this file back to continue the review. Notes are embedded as data at the bottom','> so importing this file restores them in the reader.',''];
    order.forEach(function(part){
      lines.push('## '+part,'');
      byPart[part].forEach(function(it){
        lines.push('**'+it.label+'**  `'+it.ref+'`');
        if(it.quote!==null){lines.push(it.quote?'> ¶ _“'+it.quote+'”_':'> ¶ _(text changed since this note)_','>');}
        if(it.note.trim()!==''){it.note.split('\n').forEach(function(ln){lines.push('> '+ln);});}
        it.pics.forEach(function(p,i){
          if(i||it.note.trim()!=='')lines.push('>');
          lines.push('> ![picture '+(i+1)+'](<'+p+'>)');});
        lines.push('');
      });
    });
    if(verdicts.length){lines.push('## Verdicts','');
      verdicts.forEach(function(v){lines.push('- **'+v[0]+'** `'+v[1]+'`: '+v[2]);});lines.push('');}
    // Which page wrote this, so an import into a different page can say so.
    lines.push('<!-- SPEC-NOTES-DOC __EXPORT_STEM__ -->');
    // Which picture files belong to which note. Its own block, so a reader or
    // seeder from before pictures reads the notes and ignores it.
    if(files.length){lines.push('<!-- SPEC-NOTES-PICTURES');lines.push(JSON.stringify(picmap));lines.push('-->');}
    lines.push(reviewNotesBlock({v:1,page:'__EXPORT_STEM__',built:'__BUILT__',source:'__SOURCE_SHA__',items:items}));
    lines.push('<!-- SPEC-NOTES-DATA');
    lines.push(JSON.stringify(data));
    lines.push('-->');
    return{text:lines.join('\n'),n:n+verdicts.length,files:files};
  }
  // The shared review-notes v1 block (scripts/review_notes.py parses it). `-->`
  // in a note is escaped so it cannot close the comment early.
  function reviewNotesBlock(obj){return '<!-- review-notes '+JSON.stringify(obj).replace(/-->/g,'--\\u003e')+' -->';}
  function pad2(n){return n<10?'0'+n:''+n;}
  function dataBytes(src){var i=src.indexOf(','),b=atob(src.slice(i+1)),u=new Uint8Array(b.length);
    for(var j=0;j<b.length;j++)u[j]=b.charCodeAt(j);return u;}
  // A stored (uncompressed) zip: pictures are already compressed, and a writer
  // this small needs no library in an offline page.
  var CRC=null;
  function crc32(b){
    if(!CRC){CRC=[];for(var n=0;n<256;n++){var c=n;for(var k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;CRC[n]=c>>>0;}}
    var x=-1;for(var i=0;i<b.length;i++)x=CRC[(x^b[i])&255]^(x>>>8);return (x^-1)>>>0;
  }
  function zipBlob(entries){
    var out=[],cd=[],off=0,enc=new TextEncoder(),cdLen=0;
    entries.forEach(function(e){
      var nm=enc.encode(e.name),crc=crc32(e.bytes),sz=e.bytes.length;
      var h=new DataView(new ArrayBuffer(30));
      h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x0800,true);
      h.setUint16(12,0x21,true);h.setUint32(14,crc,true);h.setUint32(18,sz,true);h.setUint32(22,sz,true);
      h.setUint16(26,nm.length,true);
      out.push(new Uint8Array(h.buffer),nm,e.bytes);
      var c=new DataView(new ArrayBuffer(46));
      c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x0800,true);
      c.setUint16(14,0x21,true);c.setUint32(16,crc,true);c.setUint32(20,sz,true);c.setUint32(24,sz,true);
      c.setUint16(28,nm.length,true);c.setUint32(42,off,true);
      cd.push(new Uint8Array(c.buffer),nm);cdLen+=46+nm.length;
      off+=30+nm.length+sz;
    });
    var end=new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);end.setUint16(8,entries.length,true);end.setUint16(10,entries.length,true);
    end.setUint32(12,cdLen,true);end.setUint32(16,off,true);
    return new Blob(out.concat(cd,[new Uint8Array(end.buffer)]),{type:'application/zip'});
  }
  // Read a zip: stored entries, and deflated ones where the browser can inflate.
  var ZIP_MAX=256<<20,zipTotal=0;
  function unzip(buf){
    zipTotal=0;
    var v=new DataView(buf),u8=new Uint8Array(buf),dec=new TextDecoder(),i=buf.byteLength-22;
    while(i>=0&&v.getUint32(i,true)!==0x06054b50)i--;
    if(i<0)return Promise.reject(new Error('not a zip'));
    var n=v.getUint16(i+10,true),p=v.getUint32(i+16,true),jobs=[];
    for(var e=0;e<n;e++){
      if(v.getUint32(p,true)!==0x02014b50)break;
      var method=v.getUint16(p+10,true),crc=v.getUint32(p+16,true),csz=v.getUint32(p+20,true),usz=v.getUint32(p+24,true),
          nl=v.getUint16(p+28,true),
          xl=v.getUint16(p+30,true),cl=v.getUint16(p+32,true),lo=v.getUint32(p+42,true);
      var name=dec.decode(u8.subarray(p+46,p+46+nl));
      var start=lo+30+v.getUint16(lo+26,true)+v.getUint16(lo+28,true),raw=u8.slice(start,start+csz);
      p+=46+nl+xl+cl;
      if(/\/$/.test(name))continue;
      // [name, bytes, damaged]: bytes are null for a member this browser cannot
      // read; `damaged` is set when they do not match the length and CRC the
      // archive recorded, and such a member is never used.
      jobs.push((function(name,method,raw,crc,usz){
        function check(b){return b.length===usz&&crc32(b)===crc?[name,b,false]:[name,null,true];}
        if(method===0)return Promise.resolve(check(raw));
        if(method===8&&typeof DecompressionStream!=='undefined'){
          // Read in chunks and stop at the size the archive declares (and at an
          // overall cap), so a small member cannot inflate into memory unbounded.
          if(usz>ZIP_MAX||(zipTotal+=usz)>ZIP_MAX)return Promise.resolve([name,null,true]);
          var rd=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(),got=[],len=0;
          return (function pump(){return rd.read().then(function(c){
            if(c.done){var o=new Uint8Array(len),q=0;got.forEach(function(g){o.set(g,q);q+=g.length;});return check(o);}
            len+=c.value.length;
            if(len>usz){rd.cancel();return[name,null,true];}
            got.push(c.value);return pump();});})().then(null,function(){return[name,null,true];});}
        return Promise.resolve([name,null,false]);
      })(name,method,raw,crc,usz));
    }
    return Promise.all(jobs);
  }
  function keyFromDom(domkey,t){var box=t.closest('.note');var r=box?box.querySelector('.note-ref'):null;return r?r.textContent:domkey;}

  function download(name,text){
    try{var blob=text instanceof Blob?text:new Blob([text],{type:'text/markdown'});var url=URL.createObjectURL(blob);
        var a=document.createElement('a');a.href=url;a.download=name;
        document.body.appendChild(a);a.click();
        setTimeout(function(){URL.revokeObjectURL(url);a.remove();},1500);return true;}catch(e){return false;}
  }

  var modal=document.getElementById('modal');
  var modalTa=document.getElementById('modal-ta');
  // A real dialog: focus moves in and comes back, and the page behind is inert
  // so Tab cannot wander off under the overlay (#541).
  var modalReturn=null;
  function setInert(on){Array.prototype.forEach.call(document.body.children,function(c){if(c!==modal)c.inert=on;});}
  function openModal(text){modalTa.value=text;modalReturn=document.activeElement;
    modal.classList.add('open');setInert(true);document.getElementById('modal-copy').focus();}
  function closeModal(){if(!modal.classList.contains('open'))return;
    modal.classList.remove('open');setInert(false);
    if(modalReturn&&modalReturn.focus)modalReturn.focus();modalReturn=null;}

  var lastExport=null;
  function exportFile(r,base){
    if(!r.files.length)return{name:base+'.md',body:r.text};
    var enc=new TextEncoder(),entries=[{name:base+'.md',bytes:enc.encode(r.text)}];
    r.files.forEach(function(f){entries.push({name:f.name,bytes:dataBytes(f.src)});});
    return{name:base+'.zip',body:zipBlob(entries)};
  }
  // After the stored pictures are read (or cannot be): on a reload the text is back
  // at once and the pictures a moment later, and an export in between would
  // leave them out. `picsReady` always settles, so a failed read never blocks it.
  document.getElementById('btn-export').addEventListener('click',function(){
    // And after every attachment still being prepared has landed (each settles).
    function idle(){return Object.keys(picPending).length?new Promise(function(r){setTimeout(r,40);}).then(idle):0;}
    picsReady.then(idle).then(doExport);});
  function doExport(){
    var base=exportBase(),r=buildExport(base);
    var lost=picLost?'Stored pictures could not be read: this export may lack them. ':'';if(r.n===0){toast(lost||'No notes yet — add some first.');return;}
    lastExport=exportFile(r,base);
    var mp=document.getElementById('modal-p');
    if(mp){mp.textContent=lost+(r.files.length?
      'Downloaded as a .zip: the Markdown file and its '+r.files.length+' picture'+(r.files.length===1?'':'s')+
      '. Send the whole .zip back. Copying the text below keeps the notes but not the pictures.':
      'Downloaded as a Markdown file. You can also copy the text below and paste it back.');}
    var saved=download(lastExport.name,lastExport.body);openModal(r.text);
    // download() returning only means the download was REQUESTED; a browser can
    // still block or drop it. So `dirty` — what arms the unload warning — is
    // cleared only on a confirmed copy: the clipboard promise fulfilling.
    var cp=null;
    try{if(navigator.clipboard&&navigator.clipboard.writeText){cp=navigator.clipboard.writeText(r.text);}}catch(e){cp=null;}
    if(cp&&typeof cp.then==='function'){cp.then(function(){if(buildExport(base).text!==r.text)return;dirty=false;setState('✓ Copied to clipboard '+nowStamp(),'ok');},function(){});}
    if(!saved){setState('⚠ Download blocked — copy the notes from this box','warn');
               toast('Download blocked — copy the notes before leaving');return;}
    setState('Download requested '+nowStamp(),'ok');
    toast('Download requested — '+r.n+' note'+(r.n===1?'':'s'));
  }

  document.getElementById('modal-copy').addEventListener('click',function(){
    // Success is reported only once a copy actually happened: the legacy
    // execCommand returned true, or the clipboard promise fulfilled. Claiming it
    // before writeText settled told the reviewer a rejected copy had worked (#477).
    function report(ok){if(ok){dirty=false;setState('✓ Copied to clipboard '+nowStamp(),'ok');}
                        toast(ok?'Copied to clipboard':'Select the text and copy');}
    modalTa.select();var legacy=false;try{legacy=document.execCommand('copy')===true;}catch(e){}
    if(legacy){report(true);return;}
    var p=null;
    try{if(navigator.clipboard&&navigator.clipboard.writeText){p=navigator.clipboard.writeText(modalTa.value);}}catch(e){p=null;}
    if(p&&typeof p.then==='function'){p.then(function(){report(true);},function(){report(false);});}
    else{report(false);}
  });
  document.getElementById('modal-dl').addEventListener('click',function(){
    if(lastExport)download(lastExport.name,lastExport.body);toast('Download requested');});
  document.getElementById('modal-close').addEventListener('click',closeModal);
  modal.addEventListener('click',function(e){if(e.target===modal)closeModal();});
  modal.addEventListener('keydown',function(e){if(e.key==='Escape')closeModal();});

  // buildExport only ever writes strings, but an import takes whatever the file
  // holds: an object arrives as "[object Object]", an array joins on commas,
  // null becomes "null" — each then persisted over notes the reviewer wrote.
  // The realistic trigger is a hand-edited or truncated export, not an attack;
  // it just fails in the least useful way, silently and destructively. Skip
  // anything that is not a string and say how many were skipped.
  function applyData(obj,pics){
    var applied=0,skipped=0,unplaced=0,np=0;pics=pics||{};
    // Every note gets a textarea first — including a section note whose section
    // is gone, which lands under "Unplaced notes" instead of being dropped (#541).
    Object.keys(obj).forEach(function(k){
      if(!/~q$/.test(k)&&typeof obj[k]==='string'&&(obj[k].trim()!==''||(pics[k]&&pics[k].length))){
        openBlock(k,false,typeof obj[k+'~q']==='string'?obj[k+'~q']:'');}
    });
    tas.forEach(function(t){
      var k=t.dataset.key;
      if(!Object.prototype.hasOwnProperty.call(obj,k))return;
      var v=obj[k];
      if(typeof v!=='string'){skipped++;return;}
      // An empty text is a picture-only note: with its picture missing it must not blank what is here.
      if(v.trim()===''&&!(pics[k]&&pics[k].length))return;
      t.value=v;save(t);
      if(pics[k]&&pics[k].length){PICS[k]=pics[k].slice();np+=pics[k].length;renderPics(t);storePics(t);}
      autoGrow(t);setFilled(t);
      if(hasNote(t)){applied++;if(t.closest('#bn-unplaced'))unplaced++;}
    });
    updateCount();return{applied:applied,skipped:skipped,unplaced:unplaced,pics:np};
  }
  var MIME={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
  function pictureMime(name){var ext=(/\.([a-z0-9]+)$/i.exec(name)||[])[1]||'';
    return Object.prototype.hasOwnProperty.call(MIME,ext.toLowerCase())?MIME[ext.toLowerCase()]:null;}
  function bytesURL(name,bytes){return asDataURL(new Blob([bytes],{type:pictureMime(name)}));}
  function readAs(f,how){return new Promise(function(res,rej){var r=new FileReader();
    r.onload=function(){res(r.result);};r.onerror=function(){rej(r.error);};r[how](f);});}
  function baseName(p){return String(p).split(/[\\/]/).pop();}
  // An import is a notes .md, a .zip export, or a .md chosen together with the
  // picture files it names (an unzipped export). Pictures resolve by path in the
  // zip, else by file name among the files chosen.
  function gatherImport(files){
    var zips=files.filter(function(f){return /\.zip$/i.test(f.name);});
    var bin={};
    function isPic(f){return /^image\//.test(f.type||'')||/\.(png|jpe?g|gif|webp)$/i.test(f.name||'');}
    var loose=files.filter(isPic);
    var texts=files.filter(function(f){return !isPic(f)&&!/\.zip$/i.test(f.name||'');});
    var looseJobs=loose.map(function(f){return readAs(f,'readAsArrayBuffer').then(function(b){bin[f.name]=new Uint8Array(b);});});
    // Each archive keeps its own members: two exports of one document in the same
    // minute both hold `<base>-img/01.png`, and one shared map let the later
    // archive's picture replace the one the notes were exported with.
    var zipRes=[];
    var zipJobs=zips.map(function(z,zi){return readAs(z,'readAsArrayBuffer').then(unzip).then(function(es){
      zipRes[zi]=es;});});
    return Promise.all(looseJobs.concat(zipJobs)).then(function(){
      var all={};
      zipRes.forEach(function(es){
        var zbin={},zbad={};
        es.forEach(function(e){
          if(/\.(md|markdown|json)$/i.test(e[0]))return;
          if(e[2])zbad[e[0]]=1;else if(e[1])zbin[e[0]]=e[1];});
        es.forEach(function(e){
          if(!/\.(md|markdown|json)$/i.test(e[0]))return;
          if(e[2])texts.push({zipDamaged:true,name:e[0]});
          else if(e[1])texts.push({zipText:new TextDecoder().decode(e[1]),name:e[0],zbin:zbin,zbad:zbad});});
        Object.keys(zbin).forEach(function(n){all[n]=zbin[n];});
      });
      var t=texts[0];if(!t)return null;
      if(t.zipDamaged)return{damaged:t.name};
      // Notes from an archive resolve pictures in that archive (then the loose
      // files chosen with it); notes from a loose file, in whatever was chosen.
      var useBin=t.zipText!=null?Object.assign({},bin,t.zbin):Object.assign({},all,bin);
      return (t.zipText!=null?Promise.resolve(t.zipText):readAs(t,'readAsText')).then(function(txt){
        return{text:String(txt||''),bin:useBin,bad:t.zbad||{}};});
    });
  }
  function picturesFrom(txt,bin,bad){
    var mk=/^[ \t]*<!--[ \t]*SPEC-NOTES-PICTURES[ \t]*$/m.exec(txt),map=null,out={},missing=0,rejected=0,damaged=0,jobs=[];
    bad=bad||{};
    if(!mk)return Promise.resolve({pics:out,missing:0,rejected:0,damaged:0});
    var after=txt.slice(mk.index+mk[0].length),end=after.indexOf('-->');
    try{map=JSON.parse(after.slice(0,end<0?undefined:end));}catch(e){map=null;}
    if(!map||typeof map!=='object')return Promise.resolve({pics:out,missing:0,rejected:0,damaged:0});
    var byBase={},badBase={};Object.keys(bin).forEach(function(n){byBase[baseName(n)]=n;});
    Object.keys(bad).forEach(function(n){badBase[baseName(n)]=1;});
    Object.keys(map).forEach(function(k){
      if(!Array.isArray(map[k]))return;
      out[k]=[];
      map[k].forEach(function(p,i){
        var n=bin[p]?p:(bad[p]?null:byBase[baseName(p)]);
        // A member that failed its length or CRC check is not in `bin`: it is
        // reported as damaged, never imported and never counted as restored.
        if(!n){if(bad[p]||badBase[baseName(p)])damaged++;else missing++;return;}
        // Raster pictures only: anything else named in the file is not attached.
        if(!pictureMime(n)){rejected++;return;}
        jobs.push(bytesURL(n,bin[n]).then(function(u){out[k][i]=u;}));
      });
    });
    return Promise.all(jobs).then(function(){
      Object.keys(out).forEach(function(k){out[k]=out[k].filter(Boolean);});
      return{pics:out,missing:missing,rejected:rejected,damaged:damaged};});
  }
  document.getElementById('file-import').addEventListener('change',function(e){
    var files=Array.prototype.slice.call(e.target.files||[]);e.target.value='';
    if(!files.length)return;
    gatherImport(files).then(function(got){
      if(!got){toast('Choose the notes file (.md or .zip) to import');return;}
      if(got.damaged){toast('The notes in that .zip are damaged — export them again');return;}
      var txt=got.text;var obj=null;
      // Last LINE-ANCHORED marker. A plain lastIndexOf lands inside the JSON
      // string of a note that mentions the marker, and the import then reads as
      // a corrupt file — the same defect the Python seeder had (#239).
      var mk=/^[ \t]*<!--[ \t]*SPEC-NOTES-DATA/gm,mm=null,mx;
      while((mx=mk.exec(txt))!==null){mm=mx;}
      try{
        if(mm){var after=txt.slice(mm.index+mm[0].length);var jstart=after.indexOf('{');var jend=after.lastIndexOf('}');
                  if(jstart>=0&&jend>jstart){obj=JSON.parse(after.slice(jstart,jend+1));}}
        else{obj=JSON.parse(txt);}
      }catch(err){obj=null;}
      if(!obj){toast('Could not read notes from that file');return;}
      var dm=/^<!-- SPEC-NOTES-DOC (\S+) -->/m.exec(txt);
      if(dm&&dm[1]!=='__EXPORT_STEM__'&&
         !confirm('That file holds notes for '+dm[1]+', not for this page (__EXPORT_STEM__). Import anyway?'))return;
      return Promise.all([picturesFrom(txt,got.bin,got.bad),picsReady]).then(function(all){var pf=all[0];
        var r=applyData(obj,pf.pics);
        // Verdicts and compare pairs come back from the review-notes block.
        var rv=/<!--\s*review-notes\s*(\{[\s\S]*?\})\s*-->/.exec(txt),v1=null;
        try{v1=rv?JSON.parse(rv[1]):null;}catch(e){v1=null;}
        if(v1&&v1.items){Object.keys(v1.items).forEach(function(k){var it=v1.items[k]||{};
          if(it.verdict){setVerdict(k,it.verdict);store(k+'~v',it.verdict);}
          if(Array.isArray(it.compare)){cmps().forEach(function(c){if(c.dataset.key===k){setPair(c,it.compare);}});}});}
        var msg='Imported '+r.applied+' note'+(r.applied===1?'':'s')+
          (r.pics?', '+r.pics+' picture'+(r.pics===1?'':'s'):'')+
          (r.skipped?' ('+r.skipped+' skipped — not text)':'')+
          (pf.missing?' — '+pf.missing+' picture'+(pf.missing===1?'':'s')+' not found: choose the .zip, or the pictures with the .md':'')+
          (pf.damaged?' — '+pf.damaged+' picture'+(pf.damaged===1?'':'s')+' damaged in the .zip, not imported':'')+
          (pf.rejected?' — '+pf.rejected+' file'+(pf.rejected===1?'':'s')+' skipped: not a PNG, JPEG, GIF or WebP picture':'')+
          (r.unplaced?' — '+r.unplaced+' under “Unplaced notes”: their section is gone':'');
        setState(msg,(pf.missing||pf.rejected||r.skipped)?'warn':'ok');toast(msg);
      });
    }).catch(function(){toast('Could not read notes from that file');});
  });
  document.getElementById('btn-import').addEventListener('click',function(){document.getElementById('file-import').click();});
})();

// ---- Pictures and SVG diagrams zoom in place, never over the page. Tap or click one: it
// widens to the window (a wide screen shows more of it), grows, and pushes the text below it down, so scrolling on reaches the note field
// at its normal size. Pinch, Ctrl+wheel or a trackpad pinch on the picture zooms the
// picture only; one finger (or a mouse drag) pans it. Tap again: back to fit.
(function(){
  var FIRST=2.5,MAX=12;
  Array.prototype.forEach.call(document.querySelectorAll('.sec-body img,.sec-body svg'),function(img){
    if(img.parentNode.closest('svg,button,.note'))return;
    var wrap=document.createElement('div');wrap.className='zwrap';
    var bar=document.createElement('div');bar.className='zbar';
    bar.innerHTML='<button type="button" data-z="out" aria-label="Zoom out">−</button>'+
      '<span class="zpct"></span><button type="button" data-z="in" aria-label="Zoom in">+</button>'+
      '<button type="button" data-z="fit">Fit</button>'+
      '<span class="zhint">tap the picture to zoom out · pinch or Ctrl+wheel zooms it</span>';
    var box=document.createElement('div');box.className='zbox';
    img.parentNode.insertBefore(wrap,img);wrap.appendChild(bar);wrap.appendChild(box);box.appendChild(img);
    img.tabIndex=0;img.title='Tap to zoom';
    var s=1;
    // s is relative to the column; zoomed, the frame spans the window less a 16px gutter.
    function col(){return wrap.parentNode.clientWidth;}
    function span(){var W=document.documentElement.clientWidth-32;
      wrap.style.width=W+'px';wrap.style.marginLeft=(16-wrap.parentNode.getBoundingClientRect().left)+'px';}
    // Scale to ns, keeping the point under (cx,cy) where it was on screen.
    function set(ns,cx,cy){
      ns=Math.max(1,Math.min(MAX,ns));
      var r=img.getBoundingClientRect(),fx=(cx-r.left)/r.width,fy=(cy-r.top)/r.height;
      s=ns;wrap.classList.toggle('on',s>1);
      if(s>1)span();else{wrap.style.width='';wrap.style.marginLeft='';}
      img.style.width=s>1?(col()*s)+'px':'';
      var r2=img.getBoundingClientRect();
      box.scrollLeft+=r2.left+fx*r2.width-cx;
      window.scrollBy(0,r2.top+fy*r2.height-cy);
      bar.querySelector('.zpct').textContent=Math.round(s*100)+'%';
    }
    function mid(){var r=box.getBoundingClientRect();
      return[r.left+r.width/2,(Math.max(r.top,0)+Math.min(r.bottom,innerHeight))/2];}
    // First tap: the window's full width on a wide screen; FIRST on a phone, where the column already is the window.
    function toggle(cx,cy){var r=(document.documentElement.clientWidth-32)/col();set(s>1?1:(r>1.5?r:FIRST),cx,cy);}
    var drag=null,moved=false;
    img.addEventListener('click',function(e){if(moved){moved=false;return;}toggle(e.clientX,e.clientY);});
    img.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();var m=mid();toggle(m[0],m[1]);}});
    bar.addEventListener('click',function(e){var z=e.target.dataset&&e.target.dataset.z;if(!z)return;var m=mid();
      set(z==='in'?s*1.5:z==='out'?s/1.5:1,m[0],m[1]);});
    box.addEventListener('wheel',function(e){if(!e.ctrlKey)return;e.preventDefault();
      set(s*Math.exp(-Math.max(-50,Math.min(50,e.deltaY))*0.01),e.clientX,e.clientY);},{passive:false});
    // Two fingers on the picture zoom the picture; the page's own pinch is off here.
    var pin=null;
    function dist(t){return Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY);}
    box.addEventListener('touchstart',function(e){if(e.touches.length===2)pin={d:dist(e.touches),s:s};},{passive:true});
    box.addEventListener('touchmove',function(e){if(!pin||e.touches.length!==2)return;e.preventDefault();
      set(pin.s*dist(e.touches)/pin.d,(e.touches[0].clientX+e.touches[1].clientX)/2,(e.touches[0].clientY+e.touches[1].clientY)/2);},{passive:false});
    box.addEventListener('touchend',function(e){if(e.touches.length<2)pin=null;});
    // A mouse drag pans a zoomed picture: sideways in its frame, up and down the page.
    img.addEventListener('pointerdown',function(e){if(e.pointerType!=='mouse'||s===1)return;
      e.preventDefault();drag=[e.clientX,e.clientY];moved=false;});
    addEventListener('pointermove',function(e){if(!drag)return;var dx=e.clientX-drag[0],dy=e.clientY-drag[1];
      if(Math.abs(dx)+Math.abs(dy)>4)moved=true;box.scrollLeft-=dx;window.scrollBy(0,-dy);drag=[e.clientX,e.clientY];});
    addEventListener('pointerup',function(){drag=null;});
    addEventListener('resize',function(){if(s>1){wrap.style.marginLeft='';span();img.style.width=(col()*s)+'px';}});
  });
})();
