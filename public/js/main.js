import { h, s, api, field, isKiosk, dialog, toast } from './util.js';
import { live, on, connect, disconnect } from './live.js';
import { onSound, soundState, toggleSound, unlock } from './alarm.js';
import { mountDashboard, dashboardSettings } from './dashboard.js';
import * as pages from './pages.js';

const bar = document.getElementById('bar'), main = document.getElementById('main');
let me = null, dashboards = [], view = null, current = null, rotateTimer = null;
const isAdmin = () => me?.role === 'admin';
const isStaff = () => isAdmin() || me?.role === 'noc';
document.body.classList.toggle('kiosk', isKiosk);

const mark = () => { const i = h('img', { src: '/ikon.svg', alt: '', class: 'mark' }); return i; };

function show(next) { view?.destroy?.(); view = next; }

// ---------- Masuk ----------
function loginPage() {
  disconnect(); show(null); clearInterval(rotateTimer);
  document.body.dataset.page = 'login';
  document.getElementById('ribbon').hidden = true;
  bar.replaceChildren();
  document.getElementById('rail').hidden = true;
  if (isKiosk) {
    main.replaceChildren(h('div', { class: 'blank' }, h('h2', {}, 'Display link tidak berlaku'), h('p', {}, 'Hubungi administrator untuk mendapatkan link baru.')));
    return;
  }
  const error = h('p', { class: 'form-error', role: 'alert' });
  main.replaceChildren(h('form', { class: 'login', onsubmit: async (e) => {
    e.preventDefault(); unlock(); error.textContent = '';
    try { await api('/login', 'POST', Object.fromEntries(new FormData(e.target))); start(); } catch (err) { error.textContent = err.message; }
  } }, h('h1', {}, mark(), 'Kokpit'), field('Username', h('input', { name: 'username', required: true, autocomplete: 'username', autofocus: true })),
  field('Password', h('input', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' })), error, h('button', { class: 'primary' }, 'Masuk')));
}

// ---------- Bilah atas ----------
// Tombol suara diperbarui di tempat. Menggambar ulang bilah di sini akan membuang tombol
// yang sedang ditekan, karena klik pertama di halaman juga membuka kunci suara.
const soundButton = h('button', { onclick: toggleSound });
function drawSound() {
  const state = soundState();
  soundButton.textContent = { nyala: 'Audio: On', mati: 'Audio: Off', terkunci: 'Aktifkan Audio' }[state];
  soundButton.classList.toggle('attention', state === 'terkunci');
}
onSound(drawSound);
const ICONS = {
  dash: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z', trafik: 'M3 17l5-6 4 3 5-8 4 5M3 21h18', alarm: 'M6 17V11a6 6 0 0 1 12 0v6l2 2H4zM10 21h4',
  router: 'M3 13h18v7H3zM7 16.5h.01M11 16.5h.01M8 13V6M16 13V6M5 6h6M13 6h6', pengguna: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6M16 4.5a3.5 3.5 0 0 1 0 6M18 14.5c2.3.8 3.5 2.7 3.5 5.5', batas: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
};
const icon = (name) => s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, s('path', { d: ICONS[name] }));

function drawRail() {
  const rail = document.getElementById('rail');
  rail.hidden = !isStaff();
  if (rail.hidden) return;
  const here = location.hash.split('/')[1] || 'd';
  const item = (key, href, text, name = key) => h('a', { href, 'aria-current': (key === 'dash' ? here === 'd' : here === name) ? 'page' : null }, icon(key), h('span', {}, text));
  rail.replaceChildren(h('a', { href: '#/', class: 'brand', 'aria-label': 'Kokpit' }, mark()),
    item('dash', '#/', 'Dashboard'), item('trafik', '#/trafik', 'Trafik'), item('alarm', '#/alarm', 'Alarm'),
    ...(isAdmin() ? [item('router', '#/router', 'Perangkat'), item('pengguna', '#/pengguna', 'Pengguna'), item('batas', '#/batas', 'Ambang')] : []));
}
function drawBar() {
  drawRail();
  drawSound();
  const onDash = !!current;
  const rotate = Number(localStorage.getItem('putar')) || 0;
  bar.replaceChildren(
    ...(isStaff() ? [] : [h('span', { class: 'brand' }, mark(), 'Kokpit')]),
    h('nav', { 'aria-label': 'Dashboard' }, dashboards.map((d) => h('a', { href: `#/d/${d.id}`, 'aria-current': current?.id === d.id ? 'page' : null }, d.name)),
      isAdmin() && h('button', { class: 'quiet', onclick: newDashboard, title: 'Buat dashboard baru', 'aria-label': 'Buat dashboard baru' }, '+')),
    h('div', { class: 'tools' },
      onDash && isStaff() && dashboards.length > 1 && h('select', { 'aria-label': 'Rotasi dashboard', onchange: (e) => { localStorage.setItem('putar', e.target.value); setRotate(); } },
        [[0, 'Rotasi: Off'], [15, 'Rotasi: 15 detik'], [30, 'Rotasi: 30 detik'], [60, 'Rotasi: 1 menit'], [300, 'Rotasi: 5 menit']].map(([v, t]) => h('option', { value: v, selected: v === rotate }, t))),
      soundButton,
      onDash && isAdmin() && h('button', { onclick: () => view.edit?.() }, 'Edit Layout'),
      onDash && isAdmin() && h('button', { onclick: () => dashboardSettings(current, reloadList) }, 'Pengaturan'),
      onDash && h('button', { class: 'primary', onclick: fullscreen }, 'Fullscreen'),
      !isKiosk && menu()));
}
function menu() {
  const d = h('details', { class: 'menu' }, h('summary', { 'aria-label': 'Akun' }, me.name), h('div', { onclick: () => { d.open = false; } },
    h('button', { onclick: pages.passwordDialog }, 'Ubah Password'),
    h('button', { onclick: async () => { try { await api('/logout', 'POST'); } catch { /* sesi sudah habis */ } location.hash = ''; loginPage(); } }, 'Logout')));
  return d;
}
addEventListener('click', (e) => { const m = document.querySelector('.menu[open]'); if (m && !m.contains(e.target)) m.open = false; });

function newDashboard() {
  dialog('Dashboard Baru', field('Nama dashboard', h('input', { name: 'name', required: true, maxlength: 60, autofocus: true })), { save: 'Buat Dashboard', onSave: async (f) => { const { id } = await api('/dashboards', 'POST', { name: f.get('name') }); await reloadList(id); } });
}
async function reloadList(id) {
  dashboards = await api('/dashboards');
  const target = id ? `#/d/${id}` : '#/';
  if (location.hash === target) route(); else location.hash = target;
}

// ---------- Layar penuh dan 24 jam ----------
let wake = null;
async function fullscreen() {
  unlock();
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); } catch { toast('Mode fullscreen ditolak browser. Gunakan tombol F11.', true); }
}
const keepAwake = async () => { try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; } };
addEventListener('fullscreenchange', () => {
  const full = !!document.fullscreenElement;
  document.body.classList.toggle('fullscreen', full);
  if (full) keepAwake(); else { wake?.release(); wake = null; }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && document.fullscreenElement) keepAwake(); });
if (isKiosk) keepAwake();
const exit = h('button', { class: 'exit-full', onclick: fullscreen }, 'Keluar Fullscreen');
document.body.append(exit);
let idle = null;
addEventListener('pointermove', () => {
  document.body.classList.add('is-moving');
  clearTimeout(idle);
  idle = setTimeout(() => document.body.classList.remove('is-moving'), 2500);
});
// Gambar digeser beberapa piksel secara berkala supaya layar NOC tidak berbekas.
let step = 0;
setInterval(() => {
  const still = document.body.classList.contains('fullscreen') || isKiosk;
  const [x, y] = [[0, 0], [2, 1], [3, 3], [1, 2]][step++ % 4];
  main.style.transform = still && step % 4 !== 1 ? `translate(${x}px, ${y}px)` : '';
}, 120_000);

function setRotate() {
  clearInterval(rotateTimer);
  const every = Number(localStorage.getItem('putar')) || 0;
  if (!every || !isStaff()) return;
  rotateTimer = setInterval(() => {
    if (!current || view?.isEditing?.() || document.querySelector('dialog[open]') || dashboards.length < 2) return;
    const i = dashboards.findIndex((d) => d.id === current.id);
    location.hash = `#/d/${dashboards[(i + 1) % dashboards.length].id}`;
  }, every * 1000);
}

// ---------- Alamat halaman ----------
let turn = 0;
async function route() {
  const mine = ++turn;
  const [, name, id] = location.hash.split('/');
  document.body.dataset.page = name && name !== 'd' ? 'page' : 'dash';
  const staff = { trafik: pages.trafficPage, alarm: pages.alarmPage }, admin = { router: pages.routerPage, pengguna: pages.userPage, batas: pages.limitPage };
  const p = (isStaff() && staff[name]) || (isAdmin() && admin[name]);
  if (p) { current = null; show(null); show(p(main, Number(id) || null)); drawBar(); return; }
  document.body.dataset.page = 'dash';
  const wanted = Number(id) || Number(localStorage.getItem('terakhir'));
  const pick = dashboards.find((d) => d.id === wanted) || dashboards[0];
  if (!pick) {
    current = null; show(null); drawBar();
    main.replaceChildren(h('div', { class: 'blank' }, h('h2', {}, 'Dashboard belum tersedia'), h('p', {}, isAdmin() ? 'Klik + untuk membuat dashboard baru.' : 'Hubungi administrator untuk mendapatkan akses dashboard.')));
    return;
  }
  try {
    const d = await api(`/dashboards/${pick.id}`);
    if (mine !== turn) return;
    current = d;
    localStorage.setItem('terakhir', d.id);
    document.title = `${d.name} | Kokpit`;
    show(null); show(mountDashboard(main, d, isAdmin() ? { onEditEnd: () => {} } : {})); drawBar();
  } catch (e) {
    if (mine !== turn) return;
    if (e.status === 401) loginPage(); else { toast(e.message, true); setTimeout(() => { if (mine === turn) route(); }, 5000); }
  }
}
addEventListener('hashchange', () => { if (me) route(); });

on('logout', loginPage);
on('conn', () => document.body.classList.toggle('is-lost', !!live.lostSince));
// Admin mengubah sesuatu: layar NOC ikut berubah tanpa disentuh.
let configTimer = null;
on('config', () => {
  clearTimeout(configTimer);
  configTimer = setTimeout(async () => {
    if (view?.isEditing?.()) return;
    try {
      dashboards = await api('/dashboards');
      if (document.body.dataset.page === 'dash') {
        const d = current && dashboards.some((x) => x.id === current.id) ? await api(`/dashboards/${current.id}`) : null;
        if (view?.isEditing?.()) return;
        const same = d && JSON.stringify(d) === JSON.stringify(current) && !structureChanged();
        if (!same) route(); else drawBar();
      } else drawBar();
    } catch { /* akan dicoba lagi saat perubahan berikutnya atau koneksi pulih */ }
  }, 300);
});
let lastShape = '';
function structureChanged() {
  const shape = JSON.stringify([live.limits, [...live.devices.values()].map((d) => [d.id, d.name]), [...live.ifaces.values()].map((i) => [i.id, i.label, i.capDl, i.capUl])]);
  const diff = shape !== lastShape;
  lastShape = shape;
  return diff;
}

async function start() {
  try { me = await api('/me'); } catch (e) {
    if (e.status === 401) return loginPage();
    main.replaceChildren(h('div', { class: 'blank' }, h('h2', {}, 'Server tidak dapat dihubungi'), h('p', {}, 'Menghubungkan kembali…')));
    return void setTimeout(start, 3000);
  }
  dashboards = await api('/dashboards');
  // Halaman baru digambar setelah keadaan pertama diterima, supaya nama dan skala langsung benar.
  const off = on('tick', () => { off(); structureChanged(); route(); setRotate(); });
  connect();
}
start();
