// ClipSquire's own library, for people who have a code. Nothing here runs until they press the button.
export const LIBRARY = 'https://clipsquire-library.clipsquire.workers.dev'; // where the library lives

const at = () => LIBRARY, box = { get: () => { try { return JSON.parse(localStorage.getItem('clipsquire-library')) || {}; } catch { return {}; } }, set: v => { try { v ? localStorage.setItem('clipsquire-library', JSON.stringify(v)) : localStorage.removeItem('clipsquire-library'); } catch { } } };
let me = box.get();
export const ready = () => !!at(), signedIn = () => !!me.session, name = () => me.name || '';
export class NeedSignIn extends Error { }

/** Swaps a code for a sign-in this browser remembers for 30 days. The code itself isn't kept. */
export async function signIn(code) {
  const r = await (await call('login', { method: 'POST', body: JSON.stringify({ code }) }, false)).json();
  me = { session: r.session, name: r.name }; box.set(me); return me.name;
}
export function signOut() { me = {}; box.set(null); }

async function call(path, o = {}, mine = true) {
  let r;
  try { r = await fetch(`${at()}/${path}`, { ...o, headers: { ...o.headers, ...(mine && { Authorization: 'Bearer ' + me.session }) } }); }
  catch { throw Error('Couldn’t reach the ClipSquire library. Check your connection and try again.'); }
  if (r.ok) return r;
  const { why, text } = await r.json().catch(() => ({}));
  if (mine && r.status === 401) { signOut(); throw new NeedSignIn(text); }
  const e = Error(text || 'The ClipSquire library didn’t answer. Try again in a minute.'); e.why = why; throw e;
}
/** Every clip has a key made from its stream and its place in it, so the same clip is never saved twice. */
export const keyOf = c => c.key || `${c.stream.id}-${Math.round(c.at * 10)}`;
const pack = o => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const unpack = s => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))));

export async function upload(c) {
  const about = { name: c.name, title: c.title, victims: c.victims.slice(0, 200), at: c.at, stream: c.stream.id, day: c.stream.day, styles: c.styles };
  return (await (await call('clips/' + keyOf(c), { method: 'PUT', body: c.blob, headers: { 'Content-Type': 'video/mp4', 'X-Clip': pack(about) } })).json()).until;
}
const text = v => typeof v === 'string' ? v.slice(0, 300) : '';
export async function list() {
  return (await (await call('clips')).json()).clips.flatMap(f => {
    // anyone with the code could have written these details, so only plain text, numbers and safe file names come through
    try {
      const a = unpack(f.about), s = a.styles && typeof a.styles === 'object' ? a.styles : {}, name = text(a.name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/(\.mp4)?[. ]*$/i, '') || 'Clip';
      return [{ key: f.key, size: f.size, until: f.until, kept: f.kept, name: name + '.mp4', title: text(a.title) || 'Clip', victims: text(a.victims), at: +a.at || 0, stream: { id: +a.stream || 0, day: /^\d{4}-\d\d-\d\d$/.test(a.day) ? a.day : '' }, styles: s }];
    } catch { return []; }
  });
}
export const download = async key => new Blob([await (await call('clips/' + key)).blob()], { type: 'video/mp4' });
export const remove = key => call('clips/' + key, { method: 'DELETE' });
export const keep = (key, on) => call('keep/' + key, { method: on ? 'PUT' : 'DELETE' });
