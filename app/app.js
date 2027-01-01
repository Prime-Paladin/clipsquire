import { open, findKills, group, cut, label, namesSeen } from './engine.js?v=15';
import { favorites, STYLES, ONLY, stylesOf, inWords } from './judge.js?v=13';
import * as lib from './library.js?v=2';

const $ = i => document.getElementById(i), pad = n => String(n).padStart(2, '0');
const store = { get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { } } };
let file = null, video = null, stopper = null, clips = [], urls = [];
$('me').value = store.get('clipsquire-name');
$('quiet').checked = $('more').open = store.get('clipsquire-quiet') === 'on';
$('quiet').onchange = () => store.set('clipsquire-quiet', $('quiet').checked ? 'on' : '');

// ---------- choosing a recording ----------
const size = b => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
function choose(f) {
  if (!f) return;
  file = f; video = null; tell('');
  $('drop').classList.add('has'); $('fname').textContent = f.name; $('fsub').textContent = size(f.size) + '. Click to choose a different one';
  // OBS puts the start time in the file name
  const m = f.name.match(/(20\d\d)-(\d\d)-(\d\d)[ _T](\d\d)[-:.](\d\d)/);
  if (m) { $('day').value = `${m[1]}-${m[2]}-${m[3]}`; $('when').value = `${m[4]}:${m[5]}`; }
}
$('file').onchange = e => choose(e.target.files[0]);
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); if (!stopper && !$('ready').hidden) choose(e.dataTransfer.files[0]); });

function tell(text, names = []) {
  const s = $('say'); s.hidden = !text; s.textContent = text;
  if (!names.length) return;
  const d = document.createElement('div'); d.className = 'names';
  for (const n of names) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = n; b.onclick = () => { $('me').value = n; run(); }; d.append(b); }
  s.append(d);
}

// ---------- times ----------
const into = t => { t = Math.max(0, Math.floor(t)); const h = t / 3600 | 0, m = (t / 60 | 0) % 60; return (h ? h + ':' + pad(m) : m) + ':' + pad(t % 60); };
/** The date alone is enough. With the start time too, clips get the real clock time. */
function at(t) {
  const day = $('day').value, time = $('when').value, start = day && time ? new Date(`${day}T${time}`) : null;
  if (!start || isNaN(start)) return { show: into(t) + ' into the stream', date: day, file: 'at ' + into(t).replaceAll(':', '-') };
  const d = new Date(+start + t * 1000), clock = `${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
  return { show: clock, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, file: clock.replace(':', '-') };
}
const fileName = c => { if (c.name) return c.name; const a = at(c.run[0].t - video.start); return `${a.date ? a.date + ' ' : ''}${label(c.run.length)} ${a.file}.mp4`; };
const nice = day => new Date(day + 'T12:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

// ---------- the road ----------
const move = p => { $('path').style.setProperty('--p', p); document.title = p > 0 && p < 1 ? Math.round(p * 100) + '% | ClipSquire' : 'Make clips | ClipSquire'; };
function plant(k) {
  const f = document.createElement('div'), n = $('path').querySelectorAll('.flag').length;
  f.className = 'flag'; f.style.left = (k.t - video.start) / (video.end - video.start) * 100 + '%'; f.style.setProperty('--h', 80 + n % 4 * 15 + 'px'); f.append(document.createElement('b')); $('path').append(f); k.flag = f;
}
const clear = () => { $('path').querySelectorAll('.flag').forEach(f => f.remove()); move(0); };

// ---------- working ----------
function show(state) {
  $('ready').hidden = state !== 'ready'; $('live').hidden = state === 'ready'; $('fig').hidden = state !== 'reading'; $('stop').hidden = state === 'done'; $('again').hidden = state !== 'done';
  $('road').classList.toggle('walking', state === 'reading');
}
const left = s => s < 50 ? 'less than a minute left' : `about ${Math.round(s / 60) || 1} minute${Math.round(s / 60) > 1 ? 's' : ''} left`;

async function run() {
  if (stopper) return;
  const me = $('me').value.trim();
  if (!file) return tell('Choose a recording first.');
  if (me.replace(/[^a-z0-9]/gi, '').length < 3) { tell('Type your name the way the killfeed shows it.'); return $('me').focus(); }
  if ($('when').value && !$('day').value) { $('more').open = true; tell('Add the stream date too, or clear the start time.'); return $('day').focus(); }
  if (!window.VideoEncoder || !window.VideoDecoder || !window.OffscreenCanvas) return tell('This browser can’t cut video. Open this page in Chrome or Edge on a computer.');
  store.set('clipsquire-name', me);
  tell(''); wipe(); clear(); show('reading');
  $('head').textContent = 'Reading the killfeed'; $('stat').textContent = 'Getting ready. The first time takes a moment.'; $('last').textContent = '';
  $('head').focus({ preventScroll: true }); scrollTo({ top: 0 });
  const s = stopper = new AbortController(), quiet = $('quiet').checked; let lock;
  const wake = async () => { if (document.visibilityState === 'visible') lock = await navigator.wakeLock?.request('screen').catch(() => null); };
  wake(); document.addEventListener('visibilitychange', wake);
  try {
    if (!video) video = await open(file);
    const eye = $('eye'), g = eye.getContext('2d'); eye.width = video.feed.width; eye.height = video.feed.height;
    let n = 0, t0 = 0, drawn = 0;
    const len = video.end - video.start;
    const kills = await findKills(video, me, e => {
      if (e.frame && performance.now() - drawn > 120) { drawn = performance.now(); g.drawImage(e.frame, 0, 0); }
      if (e.dropped) { e.dropped.flag?.remove(); n--; }
      if (e.at === undefined) return;
      t0 ||= performance.now();
      for (const k of e.found) { plant(k); n++; $('last').textContent = `You got ${k.victim}, ${at(k.t - video.start).show}`; }
      const p = Math.min(1, (e.at - video.start) / len), gone = (performance.now() - t0) / 1000; move(p);
      $('stat').textContent = p > .97 ? `${count(n, 'kill')} found. Checking the exact moments.` : `${into(e.at - video.start)} of ${into(len)}, ${count(n, 'kill')} so far${gone > 5 ? ', ' + left(gone / p * (1 - p)) : ''}`;
    }, s.signal);
    if (!kills.length) {
      const names = namesSeen(video); show('ready'); clear();
      return tell(names.length ? `He didn’t find any kills by ${me}. These names showed up in the killfeed. Is one of them you?` : 'He couldn’t find a killfeed in this recording. It should be in the top right corner of the screen.', names);
    }
    move(1);
    clips = group(kills).map(run => ({ run }));
    cards(); const stream = { id: Date.now(), day: at(clips[0].run[0].t - video.start).date || '', file: file.name };
    $('head').textContent = 'Cutting your clips'; show('cutting'); $('clips').hidden = false; $('examples').hidden = true;
    $('all').disabled = true; $('ctitle').textContent = count(clips.length, 'clip') + ' from ' + count(kills.length, 'kill'); $('clips').scrollIntoView();
    let made = 0;
    for (const c of clips) {
      $('stat').textContent = $('csub').textContent = `Cutting clip ${clips.indexOf(c) + 1} of ${clips.length}. ${quiet ? 'Taking out voices too, so this is slower.' : 'You can watch each one as soon as it’s ready.'}`;
      try { const r = await cut(video, c.run, p => c.bar.value = p, s.signal, { quiet }); done(c, r); made++; await keep(c, stream); }
      catch (e) { if (e.name === 'AbortError') throw e; console.error(e); c.q.textContent = 'This one didn’t save. ' + e.message; }
    }
    finish(made);
  } catch (e) {
    if (e.name === 'AbortError') {
      const made = clips.filter(c => c.blob).length;
      if (made) { clips.filter(c => !c.blob).forEach(c => c.el.remove()); finish(made); } else { wipe(); clear(); show('ready'); tell('Stopped. Your recording is still selected.'); }
    } else { console.error(e); wipe(); clear(); show('ready'); tell(e.message || 'Something went wrong. Reload the page and try again.'); }
  } finally { stopper = null; document.removeEventListener('visibilitychange', wake); lock?.release().catch(() => {}); }
}
const count = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- clips ----------
const GROUPS = ['guns', 'utils', 'others'];
/** One gun kill makes it a gun clip. */
const groupOf = c => c.run.some(k => k.how?.kind === 'gun') ? 'guns' : c.run.some(k => k.how?.kind === 'util') ? 'utils' : 'others';
const tidy = () => { for (const g of GROUPS) $(g).hidden = !$(g).querySelector('li:not([hidden])'); };
function wipe() { urls.forEach(URL.revokeObjectURL); urls = []; clips = []; for (const g of GROUPS) { $(g).querySelector('ol').replaceChildren(); $(g).hidden = true; } $('favlist').replaceChildren(); $('favs').hidden = true; $('clips').hidden = true; $('cfilter').hidden = true; showLibrary(); }
function cards() {
  for (const c of clips) {
    const li = c.el = document.createElement('li');
    li.innerHTML = '<div class="pic"><div class="q"><b></b><progress max="1" value="0" aria-label="Cutting"></progress></div></div><h4></h4><p class="how"></p><p></p>'; c.styles = stylesOf(c.run); li.querySelector('.how').textContent = inWords(c.styles);
    c.q = li.querySelector('.q'); c.bar = li.querySelector('progress'); li.querySelector('b').textContent = label(c.run.length);
    li.querySelector('h4').textContent = `${label(c.run.length)}, ${at(c.run[0].t - video.start).show}`;
    li.querySelector('p:not(.how)').textContent = c.run.map(k => k.victim).join(', ');
    $(groupOf(c)).querySelector('ol').append(li);
  }
  tidy();
}
function done(c, { blob }) {
  c.blob = blob; const v = document.createElement('video'), b = document.createElement('button');
  c.url = URL.createObjectURL(blob); urls.push(c.url); player(v, c);
  c.q.replaceWith(v); b.className = 'btn'; b.type = 'button'; b.textContent = 'Save clip';
  b.onclick = () => saveOne(c);
  c.btn = b; c.more = []; c.el.append(b, posting(c));
}
function player(v, c) {
  v.src = c.url; v.controls = true; v.playsInline = true; v.preload = 'metadata'; v.setAttribute('aria-label', c.el.querySelector('h4').textContent);
  v.onplay = () => document.querySelectorAll('video').forEach(o => o !== v && o.pause());
}
/** ClipSquire's Favorites: the same clips again, under what makes each one good. */
function showFavorites() {
  $('favlist').replaceChildren();
  for (const { title, picks } of favorites(clips.filter(c => c.blob))) {
    const d = document.createElement('div'), h = document.createElement('h4'), ol = document.createElement('ol');
    d.className = 'fav'; h.textContent = title; ol.className = 'grid';
    for (const { clip: c, why } of picks) {
      const li = document.createElement('li'), v = document.createElement('video'), b = document.createElement('button');
      li.innerHTML = '<div class="pic"></div><h5></h5><p></p>'; player(v, c); li.querySelector('.pic').append(v);
      li.querySelector('h5').textContent = c.el.querySelector('h4').textContent; li.querySelector('p').textContent = why;
      b.className = 'btn'; b.type = 'button'; b.textContent = c.saved ? 'Save again' : 'Save clip'; b.onclick = () => c.btn.click();
      c.more.push(b); li.append(b, posting(c)); ol.append(li);
    }
    d.append(h, ol); $('favlist').append(d);
  }
  $('favs').hidden = !$('favlist').children.length;
}
function saved(c) { c.saved = true; for (const b of [c.btn, ...c.more]) b.textContent = 'Save again'; }
function finish(made) {
  tidy(); showFavorites();
  filters($('cfilter'), clips.filter(c => c.blob), on => { tidy(); $('favs').hidden = on || !$('favlist').children.length; });
  show('done'); $('head').textContent = made ? 'Your clips are ready' : 'He couldn’t save these clips'; $('stat').textContent = made ? 'Watch them below and save the good ones.' : 'Update your browser, or try Chrome or Edge on a computer.'; $('last').textContent = '';
  $('csub').textContent = made ? $('quiet').checked ? 'Voices were removed. Listen to each one before you post it, in case a trace is left.' + (kept() ? ' The clips are also kept in My clips on this page.' : '') : kept() ? 'Watch them, then save the ones you want to post. They’re also kept in My clips on this page.' : 'Watch them, then save the ones you want to post.' : ''; $('all').disabled = !made; $('ctitle').textContent = count(made, 'clip') + (made === 1 ? ' is' : ' are') + ' ready';
}
// ---------- where clips get saved ----------
let canPick = !!window.showDirectoryPicker; const places = document.querySelectorAll('.where');
let folder = null; // the folder you made or chose. Browsers that can't use one send clips to downloads
/** The folder is kept in this browser, so it's still chosen next time. */
const shelf = (mode, act, room = 'kept') => new Promise((yes, no) => {
  const o = indexedDB.open('clipsquire', 2);
  o.onupgradeneeded = () => { const d = o.result; if (!d.objectStoreNames.contains('kept')) d.createObjectStore('kept'); if (!d.objectStoreNames.contains('clips')) d.createObjectStore('clips', { keyPath: 'id', autoIncrement: true }); };
  o.onerror = () => no(o.error); o.onblocked = () => no(Error('ClipSquire is open in another tab that needs a refresh.'));
  o.onsuccess = () => { const d = o.result, t = d.transaction(room, mode), q = act(t.objectStore(room)); t.oncomplete = () => { d.close(); yes(q.result); }; t.onerror = t.onabort = () => { d.close(); no(t.error); }; };
});
function showPlace(note = '') {
  for (const p of places) {
    p.hidden = !canPick;
    p.querySelector('button').textContent = folder ? 'Change folder' : 'Create or choose a folder';
    p.querySelector('span').textContent = note || (folder ? `Clips save to your “${folder.name}” folder.` : 'Make a new folder in the window that opens, or pick one you have. Your clips go right in it.');
  }
}
let granted = false; // whether the browser lets the page use the folder right now
async function pickFolder() {
  let dir; try { dir = await showDirectoryPicker({ mode: 'readwrite', startIn: 'videos', id: 'clips' }); }
  catch (e) { if (e.name !== 'AbortError') { console.error(e); canPick = false; showPlace(); } return false; } // no folder window here, so use downloads
  folder = dir; granted = true; showPlace(); shelf('readwrite', s => s.put(dir, 'folder')).catch(() => { });
  return true;
}
for (const p of places) p.querySelector('button').onclick = pickFolder;
showPlace();
if (canPick) shelf('readonly', s => s.get('folder')).then(d => { if (d && !folder) { folder = d; showPlace(); d.queryPermission({ mode: 'readwrite' }).then(p => { granted ||= folder === d && p === 'granted'; }).catch(() => { }); } }).catch(() => { });

/** After the page is reopened, the browser asks once before it lets the page use the folder again. */
const allowed = async () => granted = (await folder.queryPermission({ mode: 'readwrite' })) === 'granted' || (await folder.requestPermission({ mode: 'readwrite' })) === 'granted';
async function put(c) {
  let n = c.file;
  if (c.dir !== folder) { // saving again replaces this clip's own file, never someone else's
    n = fileName(c);
    for (let i = 2; await folder.getFileHandle(n).then(() => true, e => { if (e.name === 'NotFoundError') return false; if (e.name === 'TypeMismatchError') return true; throw e; }); i++) n = fileName(c).replace('.mp4', ` ${i}.mp4`);
  }
  const w = await (await folder.getFileHandle(n, { create: true })).createWritable(); await w.write(c.blob); await w.close();
  c.dir = folder; c.file = n; saved(c);
}
const download = c => { const a = document.createElement('a'); a.href = c.url; a.download = fileName(c); a.click(); saved(c); };
let queue = Promise.resolve();
/** Saves clips one after another, so two quick presses can't pick the same file name. */
const said = t => $('csub').textContent = $('lsay').textContent = t; // whichever list you're looking at
const save = list => queue = queue.then(async () => {
  if (canPick && !folder && !await pickFolder() && canPick) return said('Nothing was saved yet, because no folder was picked. Press save again, then make a folder or pick one.');
  if (!folder) { for (const c of list) { await ensure(c); download(c); if (list.length > 1) await new Promise(r => setTimeout(r, 400)); } return said(`${count(list.length, 'clip')} sent to your downloads folder.`); }
  try {
    if (!await allowed()) return said(`Not saved. Your browser needs your OK to use the “${folder.name}” folder. Press save again and allow it.`);
    for (const c of list) { await ensure(c); await put(c); }
    said(`${count(list.length, 'clip')} saved in your “${folder.name}” folder.`);
  } catch (e) { if (e instanceof lib.NeedSignIn) return trouble(e); console.error(e); said(`That didn’t save to “${folder.name}”. The folder may have been moved, or the disk may be full. Press Change folder to pick another one.`); }
});
const saveOne = c => save([c]);
$('all').onclick = async () => {
  $('all').disabled = true; await save(clips.filter(c => c.blob && !c.el.hidden)); $('all').disabled = false;
};

// ---------- filters ----------
const seen = list => list.filter(c => !c.el.hidden);
/** The drop-down menu. Turning a style off hides clips that have nothing else to show. */
function filters(box, list, changed) {
  const off = new Set(), only = new Set(), has = id => list.filter(c => c.styles?.[id]).length, old = list.filter(c => !c.styles).length;
  const save = box.closest('section').querySelector('.hd .btn'), drop = box.closest('section').querySelector('.drop-all');
  const open = document.createElement('summary'), panel = document.createElement('div'), note = document.createElement('p'), switches = [];
  panel.className = 'menu'; note.className = 'found'; note.setAttribute('role', 'status');
  const row = (id, name, set, on) => {
    const l = document.createElement('label'), t = document.createElement('span'), i = document.createElement('input');
    l.className = 'sw'; t.textContent = `${name} (${has(id)})`; i.type = 'checkbox'; i.checked = on; i.setAttribute('role', 'switch');
    i.onchange = () => { i.checked === on ? set.delete(id) : set.add(id); update(); }; switches.push([i, on]); l.append(t, i); return l;
  };
  const part = (title, rows) => { if (!rows.length) return; const f = document.createElement('fieldset'), g = document.createElement('legend'); g.textContent = title; f.append(g, ...rows); panel.append(f); };
  part('Kinds of kills', STYLES.filter(([id]) => has(id)).map(([id, name]) => row(id, name, off, true)));
  part('Only show', ONLY.filter(([id]) => has(id)).map(([id, name]) => row(id, name, only, false)));
  const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'txt'; reset.textContent = 'Show everything';
  reset.onclick = () => { off.clear(); only.clear(); for (const [i, on] of switches) i.checked = on; update(); }; panel.append(reset);
  function update() {
    const on = off.size + only.size > 0;
    for (const c of list) {
      const s = c.styles || {};
      c.el.hidden = on && (!STYLES.some(([id]) => s[id] && !off.has(id)) || [...only].some(id => !s[id]));
      if (c.el.hidden) c.el.querySelector('video')?.pause();
    }
    const n = seen(list).length; open.textContent = on ? `Filter clips: ${n} of ${list.length} showing` : 'Filter clips';
    save.textContent = on ? `Save these ${n}` : 'Save all'; save.disabled = !n;
    changed(on);
    if (drop) { drop.words = on ? `Delete these ${n}` : 'Delete all'; calm(drop); drop.disabled = !n; }
    reset.hidden = !on;
    note.textContent = !on ? '' : [!n && 'No clips match. Turn something back on.', has('wall') && !off.has('wall') && n && 'He can’t be sure about wall-bangs, so check those.', old && `${count(old, 'older clip')} made before filters can’t be sorted.`].filter(Boolean).join(' ');
  }
  box.replaceChildren(open, panel); box.open = false; box.hidden = !switches.length;
  (box.nextElementSibling?.className === 'found' ? box.nextElementSibling : null)?.remove(); box.after(note); update();
}
addEventListener('click', e => document.querySelectorAll('.filter[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; }));
addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.filter[open]').forEach(d => { d.open = false; d.querySelector('summary').focus(); }); });

// ---------- My clips ----------
let shelfUrls = [], shown = [];
const kept = () => clips.some(c => c.id);
/** Every finished clip is kept in this browser, so closing the page doesn't lose it. */
async function keep(c, stream) {
  c.name = fileName(c);
  const rec = { stream, name: c.name, title: c.el.querySelector('h4').textContent, victims: c.run.map(k => k.victim).join(', '), at: c.run[0].t - video.start, made: Date.now(), styles: c.styles, blob: c.blob, ...(account && { send: account }) }; // whose library it's waiting for
  if (account) send([rec]);
  try {
    rec.id = c.id = await shelf('readwrite', s => s.add({ ...rec }), 'clips');
    if (account && !rec.send) sent(rec); // it reached the library before it was shelved
    navigator.storage?.persist?.().catch(() => { }); // ask the browser not to clear them when space runs low
  } catch (e) { console.error(e); $('last').textContent = 'There wasn’t room to keep this clip in My clips. Save it before you close the page.'; }
}
let turn = 0;
async function showLibrary() {
  const mine = ++turn; let all = [];
  try { all = await shelf('readonly', s => s.getAll(), 'clips'); } catch (e) { console.error(e); }
  if (mine !== turn) return;
  const cloud = new Map(remote.map(f => [lib.keyOf(f), f])), here = new Set(all.map(lib.keyOf));
  for (const c of all) { c.saved_ = cloud.get(lib.keyOf(c)); }
  waiting = all.filter(c => !c.saved_); const mb = all.reduce((n, c) => n + c.blob.size, 0), local = all.length;
  shelfUrls.forEach(URL.revokeObjectURL); shelfUrls = []; shown = [];
  const now = new Set(clips.map(c => c.id)); all = [...all.filter(c => !now.has(c.id)), ...remote.filter(f => !here.has(lib.keyOf(f)) && !gone.has(f.key)).map(f => ({ ...f, saved_: f }))]; // the ones above aren't shown twice
  $('library').hidden = !all.length; $('examples').hidden = !!all.length || !$('clips').hidden; // examples are for people with no clips yet
  $('tomine').hidden = !all.length; $('shelves').replaceChildren(); $('lsay').textContent = ''; calm($('dropall'));
  $('lsub').textContent = lib.signedIn() ? `${count(all.length, 'clip')}. ${waiting.length ? `${count(waiting.length, 'clip')} on this device ${waiting.length === 1 ? 'isn’t' : 'aren’t'} in your library yet.` : 'They’re all in your library, so you can open them on any device.'} The library deletes clips after 60 days unless you press Keep.`
    : `${count(all.length, 'clip')}${local ? `, using ${size(mb)}` : ''}. They’re kept in this browser on this device only. Clearing your browser data erases them, so save the ones you care about.`;
  showAccount();
  const streams = new Map();
  for (const c of all) { if (!streams.has(c.stream.id)) streams.set(c.stream.id, []); streams.get(c.stream.id).push(c); }
  const when = l => l[0].stream.day || new Date(l[0].stream.id - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  for (const list of [...streams.values()].sort((a, b) => when(b).localeCompare(when(a)) || b[0].stream.id - a[0].stream.id)) {
    const h = document.createElement('h3'), ol = document.createElement('ol'); h.className = 'sec'; ol.className = 'grid';
    h.textContent = list[0].stream.day ? nice(list[0].stream.day) : 'Made ' + nice(when(list));
    for (const c of list.sort((a, b) => a.at - b.at)) ol.append(shelfCard(c));
    $('shelves').append(h, ol);
  }
  filters($('lfilter'), shown, () => {
    calm($('dropall'));
    for (const ol of $('shelves').querySelectorAll('ol')) ol.hidden = ol.previousSibling.hidden = !ol.querySelector('li:not([hidden])');
  });
}
function shelfCard(c) {
  const li = c.el = document.createElement('li'), v = document.createElement('video'), b = document.createElement('button'), x = document.createElement('button');
  li.innerHTML = '<div class="pic"></div><h4></h4><p class="how"></p><p></p>'; li.querySelector('h4').textContent = c.title; li.querySelector('.how').textContent = inWords(c.styles || {}); li.querySelector('p:not(.how)').textContent = c.victims;
  c.more = []; c.btn = b; shown.push(c); player(v, c); v.removeAttribute('src');
  if (c.blob) { c.url = URL.createObjectURL(c.blob); shelfUrls.push(c.url); li.querySelector('.pic').append(v); near.observe(v); v.later = c.url; }
  else {
    const q = document.createElement('div'), play = document.createElement('button'), big = document.createElement('b');
    q.className = 'q'; big.textContent = c.title.split(',')[0]; play.type = 'button'; play.className = 'btn'; play.textContent = 'Play'; play.setAttribute('aria-label', 'Play ' + c.title); q.append(big, play); li.querySelector('.pic').append(q);
    c.fetched = () => { c.url = URL.createObjectURL(c.blob); shelfUrls.push(c.url); v.src = c.url; q.replaceWith(v); };
    play.onclick = async () => { play.disabled = true; play.textContent = 'Getting it'; try { await ensure(c); v.play().catch(() => { }); } catch (e) { play.disabled = false; play.textContent = 'Play'; trouble(e); } };
  }
  b.className = 'btn'; b.type = 'button'; b.textContent = 'Save clip'; b.onclick = () => saveOne(c);
  x.className = 'txt'; x.type = 'button'; twice(x, 'Delete', () => discard([c]));
  li.append(b, posting(c));
  if (c.saved_ && lib.signedIn()) {
    const f = c.saved_, left = document.createElement('p'), k = document.createElement('button'); left.className = 'left'; k.type = 'button'; k.className = 'txt';
    const show = () => { const d = Math.ceil((f.until - Date.now()) / 864e5); left.textContent = f.kept ? 'Kept. It won’t be deleted.' : d > 1 ? `The library deletes it in ${d} days` : 'The library deletes it within a day'; k.textContent = f.kept ? 'Stop keeping' : 'Keep'; left.classList.toggle('soon', !f.kept && d <= 7); };
    k.onclick = async () => { k.disabled = true; try { await lib.keep(lib.keyOf(c), !f.kept); f.kept = !f.kept; show(); } catch (e) { trouble(e); } k.disabled = false; };
    show(); li.append(left, k);
  }
  li.append(x);
  return li;
}
const near = new IntersectionObserver(l => { for (const e of l) if (e.isIntersecting) { near.unobserve(e.target); e.target.src = e.target.later; } }, { rootMargin: '600px' }); // a long list only loads what you scroll to
/** A delete button that has to be pressed twice. */
function twice(b, text, act) { b.words = text; calm(b); b.onclick = () => { if (!b.sure) { b.sure = true; b.textContent = 'Press again to delete for good'; b.timer = setTimeout(calm, 5000, b); } else { calm(b); act().catch(e => { console.error(e); e instanceof lib.NeedSignIn ? trouble(e) : said('That didn’t delete. Refresh the page and try again.'); }); } }; }
function calm(b) { clearTimeout(b.timer); b.sure = false; b.textContent = b.words; }
twice($('dropall'), 'Delete all', () => discard(seen(shown)));
/** Deletes from this browser, and from the library when it's there too. */
async function discard(list) {
  for (const c of list) {
    if (c.saved_) { const key = lib.keyOf(c); await lib.remove(key); gone.add(key); remote = remote.filter(f => f.key !== key); }
    if (c.id) await shelf('readwrite', s => s.delete(c.id), 'clips');
  }
  showLibrary();
}

// ---------- the account ----------
let account = lib.name(), remote = [], waiting = [], gone = new Set(), sending = Promise.resolve(), toSend = 0; // account is the name that goes with their code, or empty
const canSignIn = lib.ready();
const cloudSays = t => { for (const p of document.querySelectorAll('.cloudsay')) { p.textContent = t; p.hidden = !t; } };
/** Once it's in the library, it's never sent again by itself, so deleting it on another device sticks. */
const sent = c => c.id && shelf('readwrite', s => s.put({ ...c, send: false, saved_: undefined, fetched: undefined, el: undefined, btn: undefined, more: undefined, url: undefined }), 'clips').catch(console.error);
const trouble = e => { console.error(e); cloudSays(e.message); showAccount(); };
/** Fetches a clip that's only in the library. */
async function ensure(c) { if (!c.blob) { c.blob = await lib.download(lib.keyOf(c)); c.fetched?.(); } }
function showAccount() {
  if (!canSignIn) return;
  const on = lib.signedIn();
  $('acct').hidden = $('cloud').hidden = false;
  $('acct').textContent = on ? 'Sign out' : 'Sign in';
  $('cloudtext').textContent = on ? `Signed in as ${account}. New clips save to your library by themselves.` : account ? `Your sign-in ran out, ${account}. Sign in again to see your library.` : 'Got a library code? Sign in with it to open your clips on any device.';
  $('codeform').hidden = on; $('move').hidden = !on || !waiting.length || toSend > 0; $('move').textContent = `Move ${count(waiting.length, 'clip')} to my library`;
}
async function connect() {
  const code = $('code').value.trim(); cloudSays(code ? '' : 'Type your code first.'); if (!code) return $('code').focus();
  $('signin').disabled = true;
  try {
    const who = await lib.signIn(code); $('code').value = '';
    if (who !== account) { remote = []; gone.clear(); }
    account = who; showAccount(); await refresh();
    send(waiting.filter(c => c.send === account)); // this person's clips from while their sign-in had run out
  } catch (e) { trouble(e); } finally { $('signin').disabled = false; }
}
let looked = 0;
async function refresh() { looked = Date.now(); const who = account, l = await lib.list(); if (who !== account) return; remote = l; await showLibrary(); }
/** Sends clips one at a time. A clip that's already there is skipped. */
function send(list) {
  const who = account; toSend += list.length; if (list.length) showAccount();
  for (const c of list) sending = sending.then(async () => {
    if (who !== account) { if (!--toSend) showLibrary(); return; } // someone else signed in, or they signed out
    try {
      if (!remote.some(f => lib.keyOf(f) === lib.keyOf(c))) {
        cloudSays(`Saving to your library. ${count(toSend, 'clip')} to go.`);
        const { blob, id, ...rest } = c; const until = await lib.upload(c); if (who === account) remote.push({ ...rest, key: lib.keyOf(c), size: blob.size, until, kept: false });
      }
      if (c.send) { c.send = false; await sent(c); }
      if (!--toSend) { cloudSays('Saved to your library.'); showLibrary(); }
    } catch (e) { toSend--; trouble(e instanceof lib.NeedSignIn ? Error('Your sign-in ran out. Sign in again and the rest will save to your library.') : e); if (!toSend) showLibrary(); }
  });
}
$('codeform').onsubmit = e => { e.preventDefault(); connect(); };
$('move').onclick = () => send([...waiting]);
$('acct').onclick = () => {
  if (!lib.signedIn()) { $('cloud').scrollIntoView({ block: 'center' }); return $('code').focus({ preventScroll: true }); }
  lib.signOut(); account = ''; remote = []; gone.clear(); cloudSays('Signed out. Clips in your library are still there.'); showLibrary();
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && lib.signedIn() && !toSend && !stopper && Date.now() - looked > 3e4) refresh().catch(trouble); }); // clips added on another device
showAccount(); if (lib.ready() && lib.signedIn()) refresh().then(() => send(waiting.filter(c => c.send === account))).catch(trouble);

$('saveall').onclick = async () => { $('saveall').disabled = true; await save(seen(shown)); $('saveall').disabled = false; };
showLibrary();

// ---------- posting ----------
const SITES = [
  ['Instagram', 'https://www.instagram.com/', 'Press Create, choose Post, then pick the clip.'],
  ['Facebook', 'https://www.facebook.com/reels/create', 'Pick the clip there.'],
  ['TikTok', 'https://www.tiktok.com/tiktokstudio/upload', 'Pick the clip there.'],
];
/** Buttons that take a clip to each site. A website can't put a video on your account by itself, so you always press the last button. */
function posting(c) {
  const d = document.createElement('div'), note = document.createElement('p');
  d.className = 'post'; d.innerHTML = '<b>Post to</b>'; note.setAttribute('role', 'status');
  for (const [name, link, next] of SITES) {
    const a = document.createElement('a'); a.href = link; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = name;
    a.onclick = async e => {
      if (!c.blob) { // it's only in the library, and phones need the video in hand before they'll share it
        e.preventDefault(); note.textContent = 'Getting it from your library.';
        try { await ensure(c); note.textContent = `Ready. Press ${name} again.`; } catch (x) { note.textContent = x.message; }
        return;
      }
      const f = new File([c.blob], fileName(c), { type: 'video/mp4' });
      if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [f] })) { // phones can hand the clip straight to the app
        e.preventDefault(); note.textContent = `Choose ${name} in the share menu.`;
        try { await navigator.share({ files: [f] }); note.textContent = ''; }
        catch (x) { note.textContent = x.name === 'AbortError' ? '' : `Your phone couldn’t share it. Save the clip, then add it in ${name}.`; }
        return;
      }
      const wait = !c.saved && canPick && !granted; // the browser has to ask you something first, so stay on this page
      if (wait) e.preventDefault();
      if (!c.saved) await save([c]);
      if (!c.saved) return note.textContent = 'The clip didn’t save, so there’s nothing to post yet. Press Save clip and try again.';
      note.textContent = `${wait ? `Saved. Press ${name} again to open it. ` : ''}${next} It’s “${c.file || fileName(c)}” in your ${c.dir ? `“${c.dir.name}”` : 'downloads'} folder.`;
    };
    d.append(a);
  }
  d.append(note);
  return d;
}
const safe = () => !toSend && clips.every(c => !c.blob || c.saved || c.id);
$('again').onclick = () => {
  if (stopper || (!safe() && !confirm('Some clips aren’t saved yet. Clear them anyway?'))) return;
  wipe(); clear(); show('ready'); tell(''); file = video = null; $('file').value = ''; $('day').value = $('when').value = '';
  $('drop').classList.remove('has'); $('fname').textContent = 'Drop your recording here'; $('fsub').textContent = 'or click to choose the file'; scrollTo({ top: 0 });
};
$('stop').onclick = () => stopper?.abort();
$('form').onsubmit = e => { e.preventDefault(); run(); };
document.querySelectorAll('#examples video').forEach(v => { v.onplay = () => document.querySelectorAll('video').forEach(o => o !== v && o.pause()); });
addEventListener('beforeunload', e => { if (stopper || !safe()) e.preventDefault(); });
