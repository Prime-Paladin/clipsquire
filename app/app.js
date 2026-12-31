import { open, findKills, group, cut, label, namesSeen } from './engine.js?v=11';
import { favorites } from './judge.js?v=11';

const $ = i => document.getElementById(i), pad = n => String(n).padStart(2, '0');
const store = { get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { } } };
let file = null, video = null, stopper = null, clips = [], urls = [], savedAll = true;
$('me').value = store.get('clipsquire-name');
$('quiet').checked = store.get('clipsquire-quiet') === 'on';
$('quiet').onchange = () => store.set('clipsquire-quiet', $('quiet').checked ? 'on' : '');

// ---------- choosing a recording ----------
const size = b => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
function choose(f) {
  if (!f) return;
  file = f; video = null; tell('');
  $('drop').classList.add('has'); $('fname').textContent = f.name; $('fsub').textContent = size(f.size) + '. Click to choose a different one';
  // OBS puts the start time in the file name
  const m = f.name.match(/(20\d\d)-(\d\d)-(\d\d)[ _T](\d\d)[-:.](\d\d)/);
  if (m) $('when').value = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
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
function at(t) {
  const start = $('when').value ? new Date($('when').value) : null;
  if (!start || isNaN(start)) return { show: into(t) + ' into the stream', file: into(t).replaceAll(':', '-') };
  const d = new Date(+start + t * 1000), clock = `${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
  return { show: clock, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, file: clock.replace(':', '-') };
}
const fileName = c => { const a = at(c.run[0].t - video.start); return `${a.date ? a.date + ' ' : ''}${label(c.run.length)}${a.date ? ' ' : ' at '}${a.file}.mp4`; };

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
    cards(); savedAll = false;
    $('head').textContent = 'Cutting your clips'; show('cutting'); $('clips').hidden = false;
    $('all').disabled = true; $('ctitle').textContent = count(clips.length, 'clip') + ' from ' + count(kills.length, 'kill'); $('clips').scrollIntoView();
    let made = 0;
    for (const c of clips) {
      $('stat').textContent = $('csub').textContent = `Cutting clip ${clips.indexOf(c) + 1} of ${clips.length}. ${quiet ? 'Taking out voices too, so this is slower.' : 'You can watch each one as soon as it’s ready.'}`;
      try { const r = await cut(video, c.run, p => c.bar.value = p, s.signal, { quiet }); done(c, r); made++; }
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
const tidy = () => { for (const g of GROUPS) $(g).hidden = !$(g).querySelector('li'); };
function wipe() { urls.forEach(URL.revokeObjectURL); urls = []; clips = []; savedAll = true; for (const g of GROUPS) { $(g).querySelector('ol').replaceChildren(); $(g).hidden = true; } $('favlist').replaceChildren(); $('favs').hidden = true; $('clips').hidden = true; }
function cards() {
  for (const c of clips) {
    const li = c.el = document.createElement('li');
    li.innerHTML = '<div class="pic"><div class="q"><b></b><progress max="1" value="0" aria-label="Cutting"></progress></div></div><h4></h4><p></p>';
    c.q = li.querySelector('.q'); c.bar = li.querySelector('progress'); li.querySelector('b').textContent = label(c.run.length);
    li.querySelector('h4').textContent = `${label(c.run.length)}, ${at(c.run[0].t - video.start).show}`;
    li.querySelector('p').textContent = c.run.map(k => k.victim).join(', ');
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
function saved(c) { c.saved = true; for (const b of [c.btn, ...c.more]) b.textContent = 'Save again'; savedAll = clips.every(c => c.saved || !c.blob); }
function finish(made) {
  tidy(); showFavorites();
  show('done'); $('head').textContent = made ? 'Your clips are ready' : 'He couldn’t save these clips'; $('stat').textContent = made ? 'Watch them below and save the good ones.' : 'Update your browser, or try Chrome or Edge on a computer.'; $('last').textContent = '';
  $('csub').textContent = made ? $('quiet').checked ? 'Voices were removed. Listen to each one before you post it, in case a trace is left.' : 'Watch them, then save the ones you want to post.' : ''; $('all').disabled = !made; $('ctitle').textContent = count(made, 'clip') + (made === 1 ? ' is' : ' are') + ' ready';
}
// ---------- where clips get saved ----------
let canPick = !!window.showDirectoryPicker; const places = document.querySelectorAll('.where');
let folder = null; // the folder you made or chose. Browsers that can't use one send clips to downloads
/** The folder is kept in this browser, so it's still chosen next time. */
const shelf = (mode, act) => new Promise((yes, no) => {
  const o = indexedDB.open('clipsquire', 1);
  o.onupgradeneeded = () => o.result.createObjectStore('kept');
  o.onerror = () => no(o.error);
  o.onsuccess = () => { const t = o.result.transaction('kept', mode), q = act(t.objectStore('kept')); t.oncomplete = () => { o.result.close(); yes(q.result); }; t.onerror = () => no(t.error); };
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
const save = list => queue = queue.then(async () => {
  if (canPick && !folder && !await pickFolder() && canPick) return $('csub').textContent = 'Nothing was saved yet, because no folder was picked. Press save again, then make a folder or pick one.';
  if (!folder) { for (const c of list) { download(c); if (list.length > 1) await new Promise(r => setTimeout(r, 400)); } return $('csub').textContent = `${count(list.length, 'clip')} sent to your downloads folder.`; }
  try {
    if (!await allowed()) return $('csub').textContent = `Not saved. Your browser needs your OK to use the “${folder.name}” folder. Press save again and allow it.`;
    for (const c of list) await put(c);
    $('csub').textContent = `${count(list.length, 'clip')} saved in your “${folder.name}” folder.`;
  } catch (e) { console.error(e); $('csub').textContent = `That didn’t save to “${folder.name}”. The folder may have been moved, or the disk may be full. Press Change folder to pick another one.`; }
});
const saveOne = c => save([c]);
$('all').onclick = async () => {
  $('all').disabled = true; await save(clips.filter(c => c.blob)); $('all').disabled = false;
};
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
$('again').onclick = () => {
  if (stopper || (!savedAll && !confirm('Some clips aren’t saved yet. Clear them anyway?'))) return;
  wipe(); clear(); show('ready'); tell(''); file = video = null; $('file').value = ''; $('when').value = '';
  $('drop').classList.remove('has'); $('fname').textContent = 'Drop your recording here'; $('fsub').textContent = 'or click to choose the file'; scrollTo({ top: 0 });
};
$('stop').onclick = () => stopper?.abort();
$('form').onsubmit = e => { e.preventDefault(); run(); };
addEventListener('beforeunload', e => { if (stopper || !savedAll) e.preventDefault(); });
