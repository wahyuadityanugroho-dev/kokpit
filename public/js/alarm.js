import { h } from './util.js';
import { live, on } from './live.js';

let ctx = null;
let enabled = localStorage.getItem('suara') !== 'mati';
const silenced = new Set();
const chimed = new Set();
const subs = new Set();
const changed = () => subs.forEach((f) => f());
export const onSound = (f) => subs.add(f);

const all = () => {
  const lost = live.lostSince && Date.now() - live.lostSince > 20_000;
  return lost ? [{ id: `putus-${live.lostSince}`, level: 'crit', text: 'Koneksi ke server terputus' }, ...live.alarms] : live.alarms;
};
export const loud = () => all().filter((a) => !silenced.has(a.id));

/** 'mati' | 'terkunci' (browser menunggu satu klik) | 'nyala' */
export const soundState = () => (!enabled ? 'mati' : ctx?.state === 'running' ? 'nyala' : 'terkunci');
let unlockedAt = 0;
export function unlock() {
  if (!enabled) return;
  if (ctx?.state !== 'running') unlockedAt = Date.now();
  if (!ctx) { ctx = new AudioContext(); ctx.onstatechange = changed; }
  if (ctx.state !== 'running') ctx.resume();
  changed();
}
export function toggleSound() {
  // Klik ini sendiri yang baru saja membuka kunci suara, jadi jangan langsung mematikannya.
  if (soundState() === 'terkunci' || Date.now() - unlockedAt < 700) return unlock();
  enabled = !enabled;
  localStorage.setItem('suara', enabled ? 'nyala' : 'mati');
  if (enabled) { unlock(); beep([[660, 0, 0.12]]); }
  changed();
}
export function silence() { all().forEach((a) => silenced.add(a.id)); changed(); drawRibbon(); }

function beep(notes, volume = 0.35) {
  if (ctx?.state !== 'running') return;
  for (const [freq, at, dur] of notes) {
    const osc = ctx.createOscillator(), gain = ctx.createGain(), t = ctx.currentTime + at;
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.015);
    gain.gain.setValueAtTime(volume, t + dur - 0.04);
    gain.gain.linearRampToValueAtTime(0, t + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur);
  }
}
const CRIT = [[880, 0, 0.18], [660, 0.22, 0.18], [880, 0.44, 0.18], [660, 0.66, 0.24]];
const WARN = [[587, 0, 0.16], [784, 0.2, 0.3]];

let count = 0, lastText = '';
on('second', () => {
  const list = loud();
  drawRibbon();
  if (!enabled || ctx?.state !== 'running') return;
  if (list.some((a) => a.level === 'crit')) { if (count++ % 3 === 0) beep(CRIT, 0.5); } else {
    count = 0;
    const fresh = list.filter((a) => !chimed.has(a.id));
    if (fresh.length) beep(WARN);
  }
  list.forEach((a) => chimed.add(a.id));
  if (chimed.size > 500 || silenced.size > 500) {
    const ids = new Set(all().map((a) => a.id));
    for (const set of [chimed, silenced]) for (const id of set) if (!ids.has(id)) set.delete(id);
  }
});
on('alarms', () => drawRibbon());
for (const e of ['pointerdown', 'keydown']) addEventListener(e, unlock, { capture: true });

/** Pita di bawah layar: tampil selama ada alarm yang belum disenyapkan di layar ini. */
export function drawRibbon() {
  const el = document.getElementById('ribbon');
  const list = document.body.dataset.page === 'login' ? [] : loud();
  const key = JSON.stringify(list.map((a) => [a.id, a.text, a.level]));
  if (key === lastText) return;
  lastText = key;
  el.hidden = !list.length;
  if (!list.length) return;
  el.dataset.level = list.some((a) => a.level === 'crit') ? 'crit' : 'warn';
  el.replaceChildren(
    h('strong', {}, el.dataset.level === 'crit' ? 'Critical' : 'Warning'),
    h('span', { class: 'ribbon-text' }, list.slice(0, 4).map((a) => h('span', {}, a.text)), list.length > 4 && h('span', {}, `+${list.length - 4} alarm lain`)),
    h('button', { onclick: silence }, 'Bisukan'));
}
