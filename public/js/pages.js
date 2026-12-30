import { h, api, toast, dialog, confirmDialog, field, select, when, fmt } from './util.js';
import { live, on, isStale } from './live.js';
import { createChart } from './chart.js';

const page = (title, action, ...body) => h('div', { class: 'page' }, h('div', { class: 'page-head' }, h('h1', {}, title), action), body);
const DB_LONG = [['day', 'Harian', 'Interval 5 menit'], ['week', 'Mingguan', 'Interval 30 menit'], ['month', 'Bulanan', 'Interval 2 jam'], ['year', 'Tahunan', 'Interval 1 hari']];

// ---------- Trafik (MRTG) ----------
export function trafficPage(root, id) {
  const charts = [];
  const all = [...live.ifaces.values()].sort((a, b) => a.label.localeCompare(b.label));
  const add = (iface, opt) => { const c = createChart({ key: `if:${iface}`, pickRange: false, ...opt }); charts.push([iface, c]); return c.el; };
  if (id) {
    const i = live.ifaces.get(id);
    root.replaceChildren(page(i ? i.label : 'Interface tidak ditemukan', h('a', { href: '#/trafik', class: 'button' }, 'Semua Interface'),
      i && h('div', { class: 'mrtg' }, DB_LONG.map(([r, t, d]) => h('section', { class: 'plate' }, h('div', { class: 'plate-head' }, h('h2', {}, t), h('small', {}, d)), h('div', { class: 'plate-body' }, add(id, { range: r })))))));
  } else {
    const cards = all.map((i) => {
      const box = h('div', { class: 'plate-body' });
      return { i, box, el: h('section', { class: 'plate' }, h('div', { class: 'plate-head' }, h('h2', {}, h('a', { href: `#/trafik/${i.id}` }, i.label)), h('small', {}, live.devices.get(i.dev)?.name)), box) };
    });
    // Grafik baru dibuat saat kartunya terlihat, jadi ratusan VLAN tetap ringan.
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); const c = cards.find((x) => x.el === e.target); c.box.append(add(c.i.id, { range: 'day' })); update(); } }), { rootMargin: '300px' });
    const search = h('input', { type: 'search', placeholder: 'Cari interface', 'aria-label': 'Cari interface', oninput: (e) => { const q = e.target.value.toLowerCase(); cards.forEach((c) => { c.el.hidden = !c.i.label.toLowerCase().includes(q); }); } });
    root.replaceChildren(page('Trafik Interface', all.length > 3 && search, all.length ? h('div', { class: 'mrtg' }, cards.map((c) => c.el)) : h('div', { class: 'blank' }, h('h2', {}, 'Belum ada interface yang dipantau'), h('p', {}, 'Aktifkan pemantauan interface melalui menu Perangkat.'))));
    cards.forEach((c) => io.observe(c.el));
    charts.stop = () => io.disconnect();
  }
  function update() { for (const [k, c] of charts) { const i = live.ifaces.get(k); const off = isStale(i) || !i.link; c.push(i?.ts, off ? null : i.dl, off ? null : i.ul); } }
  update();
  const off = on('tick', update);
  return { destroy() { off(); charts.stop?.(); charts.forEach(([, c]) => c.destroy()); } };
}

// ---------- Riwayat alarm ----------
export function alarmPage(root) {
  const body = h('tbody');
  const load = async () => {
    try {
      const list = await api('/alarms');
      body.replaceChildren(...(list.length ? list.map((a) => h('tr', { 'data-level': a.end ? '' : a.level },
        h('td', {}, h('span', { class: `tag tag-${a.level}` }, a.level === 'crit' ? 'Critical' : 'Warning')), h('td', {}, a.text), h('td', {}, when(a.start)),
        h('td', {}, a.end ? duration(a.end - a.start) : 'Aktif'))) : [h('tr', {}, h('td', { colspan: 4 }, 'Belum ada alarm tercatat.'))]));
    } catch (e) { toast(e.message, true); }
  };
  root.replaceChildren(page('Riwayat Alarm', null, h('div', { class: 'scroll' }, h('table', { class: 'list' }, h('thead', {}, h('tr', {}, ['Severity', 'Deskripsi', 'Waktu', 'Durasi'].map((t) => h('th', {}, t)))), body))));
  load();
  const off = on('alarms', load);
  return { destroy: off };
}
const duration = (s) => (s < 60 ? `${s} detik` : s < 3600 ? `${Math.round(s / 60)} menit` : `${fmt(s / 3600, 1)} jam`);

// ---------- Router ----------
export function routerPage(root) {
  const list = h('div', { class: 'routers' });
  let devices = [], timer = null, dead = false;
  const load = async () => {
    clearTimeout(timer);
    try { devices = await api('/devices'); } catch (e) { return toast(e.message, true); }
    if (dead) return;
    list.replaceChildren(...(devices.length ? devices.map(row) : [h('div', { class: 'blank' }, h('h2', {}, 'Belum ada perangkat terdaftar'), h('p', {}, 'Aktifkan SNMP pada perangkat MikroTik, lalu daftarkan alamat IP dan community di sini.'))]));
    if (devices.some((d) => d.enabled && d.up == null)) timer = setTimeout(load, 2000);
  };
  const row = (d) => {
    const n = d.ifaces.filter((i) => i.monitored).length;
    const state = !d.enabled ? 'Nonaktif' : d.up == null ? 'Menghubungkan' : d.up ? 'Online' : 'Offline';
    return h('section', { class: 'router-row', 'data-level': d.enabled && d.up === false ? 'crit' : '' },
      h('div', {}, h('h2', {}, d.name), h('p', {}, `${d.host}:${d.port}, SNMP v${d.version}${d.model ? `, ${d.model}` : ''}`)),
      h('b', { class: 'state', 'data-state': !d.enabled || d.up == null ? 'off' : d.up ? 'up' : 'down' }, state), h('span', {}, `${n} interface dipantau`),
      h('div', { class: 'row' }, h('button', { class: n ? '' : 'primary', disabled: !d.ifaces.length, onclick: () => interfaces(d) }, 'Interface'), h('button', { onclick: () => form(d) }, 'Edit'),
        h('button', { class: 'danger', onclick: () => confirmDialog(`Hapus perangkat ${d.name}?`, 'Seluruh histori trafik dan resource perangkat ini akan dihapus permanen.', 'Hapus Perangkat', async () => { await api(`/devices/${d.id}`, 'DELETE'); load(); }) }, 'Hapus')));
  };
  function form(d) {
    const v3 = d?.v3 || {};
    const keep = d ? 'Kosongkan untuk mempertahankan' : '';
    const c2 = h('div', {}, field('Community', h('input', { name: 'community', type: 'password', autocomplete: 'new-password', placeholder: d?.version === '2c' ? keep : '' })));
    const c3 = h('div', { class: 'cols' }, field('Username', h('input', { name: 'user', value: v3.user || '' })), h('span'),
      field('Autentikasi', select({ name: 'auth' }, [['sha', 'SHA1'], ['sha256', 'SHA256'], ['md5', 'MD5']], v3.auth)), field('Password autentikasi', h('input', { name: 'authKey', type: 'password', autocomplete: 'new-password', placeholder: keep })),
      field('Enkripsi', select({ name: 'priv' }, [['aes', 'AES'], ['des', 'DES']], v3.priv)), field('Password enkripsi', h('input', { name: 'privKey', type: 'password', autocomplete: 'new-password', placeholder: keep })));
    const version = select({ name: 'version', onchange: () => show() }, [['2c', 'v2c'], ['3', 'v3 (terenkripsi)']], d?.version || '2c');
    const show = () => { c2.hidden = version.value !== '2c'; c3.hidden = version.value !== '3'; };
    show();
    const result = h('p', { class: 'test-result' });
    const read = (f) => ({ id: d?.id, name: f.get('name'), host: f.get('host')?.trim(), port: f.get('port'), version: f.get('version'), community: f.get('community'), enabled: f.get('enabled') === 'on',
      v3: { user: f.get('user'), auth: f.get('auth'), authKey: f.get('authKey'), priv: f.get('priv'), privKey: f.get('privKey') } });
    const dlg = dialog(d ? `Edit ${d.name}` : 'Tambah Perangkat', [
      field('Nama perangkat', h('input', { name: 'name', value: d?.name || '', required: true, maxlength: 60 })),
      h('div', { class: 'cols' }, field('IP address atau hostname', h('input', { name: 'host', value: d?.host || '', required: true })), field('Port UDP', h('input', { name: 'port', type: 'number', value: d?.port || 161, min: 1, max: 65535, required: true }))),
      field('Versi SNMP', version), c2, c3,
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'enabled', checked: d ? d.enabled : true }), 'Aktifkan pemantauan'),
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: async (e) => {
        e.target.disabled = true; result.textContent = 'Menghubungkan…';
        try { const r = await api('/devices/test', 'POST', { ...read(new FormData(dlg.querySelector('form'))), name: 'tes' }); result.textContent = `Terhubung: ${r.name}, ${r.model}, RouterOS ${r.version || '?'}`; } catch (err) { result.textContent = err.message; }
        e.target.disabled = false;
      } }, 'Uji Koneksi'), result),
    ], { onSave: async (f) => { await (d ? api(`/devices/${d.id}`, 'PUT', read(f)) : api('/devices', 'POST', read(f))); load(); } });
  }
  function interfaces(d) {
    const rows = d.ifaces.map((i) => {
      const f = { monitored: h('input', { type: 'checkbox', checked: i.monitored, 'aria-label': `Pantau ${i.name}` }), label: h('input', { value: i.label, maxlength: 80, 'aria-label': 'Nama tampilan' }),
        side: select({ 'aria-label': 'Arah' }, [['customer', 'Pelanggan'], ['uplink', 'Uplink']], i.side),
        cap_down: h('input', { type: 'number', step: 'any', min: 0.01, value: i.cap_down, 'aria-label': 'Kapasitas download' }), cap_up: h('input', { type: 'number', step: 'any', min: 0.01, value: i.cap_up, 'aria-label': 'Kapasitas upload' }),
        alarm: h('input', { type: 'checkbox', checked: i.alarm, 'aria-label': 'Alarm' }) };
      return { i, f, tr: h('tr', {}, h('td', {}, f.monitored), h('td', {}, h('b', {}, i.name), i.comment && h('small', {}, i.comment)), h('td', {}, f.label), h('td', {}, f.side), h('td', {}, f.cap_down), h('td', {}, f.cap_up), h('td', {}, f.alarm)) };
    });
    const search = h('input', { type: 'search', placeholder: 'Cari interface', 'aria-label': 'Cari interface', oninput: (e) => { const q = e.target.value.toLowerCase(); rows.forEach((r) => { r.tr.hidden = !`${r.i.name} ${r.i.comment}`.toLowerCase().includes(q); }); } });
    dialog(`Interface ${d.name}`, [
      h('p', {}, 'Bandwidth menentukan skala gauge dan ambang alarm. Pilih arah Pelanggan untuk interface yang menghadap pelanggan, atau Uplink untuk interface ke provider.'),
      search,
      h('div', { class: 'scroll if-table' }, h('table', { class: 'list' }, h('thead', {}, h('tr', {}, ['Pantau', 'Interface', 'Alias', 'Arah', 'Download (Mbps)', 'Upload (Mbps)', 'Alarm'].map((t) => h('th', {}, t)))), h('tbody', {}, rows.map((r) => r.tr)))),
    ], { wide: true, onSave: async () => {
      await api(`/devices/${d.id}/interfaces`, 'PUT', rows.map(({ i, f }) => ({ id: i.id, monitored: f.monitored.checked, alarm: f.alarm.checked, label: f.label.value.trim() || i.name, side: f.side.value, cap_down: f.cap_down.value, cap_up: f.cap_up.value })));
      toast('Konfigurasi interface disimpan'); load();
    } });
  }
  root.replaceChildren(page('Perangkat', h('button', { class: 'primary', onclick: () => form() }, 'Tambah Perangkat'), list));
  load();
  return { destroy() { dead = true; clearTimeout(timer); } };
}

// ---------- Pengguna ----------
const ROLES = { admin: 'Administrator', noc: 'NOC', mitra: 'Mitra' };
export function userPage(root) {
  const body = h('tbody');
  let dashboards = [];
  const load = async () => {
    try {
      const [users, ds] = await Promise.all([api('/users'), api('/dashboards')]);
      dashboards = ds;
      body.replaceChildren(...users.map((u) => h('tr', {}, h('th', { scope: 'row' }, u.username), h('td', {}, ROLES[u.role]),
        h('td', {}, u.role === 'mitra' ? ds.find((d) => d.id === u.dashboard_id)?.name ?? 'Belum ditetapkan' : 'Semua dashboard'),
        h('td', {}, h('div', { class: 'row' }, h('button', { onclick: () => form(u) }, 'Edit'), h('button', { class: 'danger', onclick: () => confirmDialog(`Hapus pengguna ${u.username}?`, 'Semua sesi pengguna ini akan langsung diakhiri.', 'Hapus Pengguna', async () => { await api(`/users/${u.id}`, 'DELETE'); load(); }) }, 'Hapus'))))));
    } catch (e) { toast(e.message, true); }
  };
  function form(u) {
    const dash = field('Akses dashboard', select({ name: 'dashboard_id' }, [['', 'Pilih dashboard'], ...dashboards.map((d) => [d.id, d.name])], u?.dashboard_id ?? ''), 'Akun Mitra hanya dapat mengakses data pada dashboard ini.');
    const role = select({ name: 'role', onchange: () => { dash.hidden = role.value !== 'mitra'; } }, [['mitra', 'Mitra (satu dashboard, read-only)'], ['noc', 'NOC (semua dashboard, read-only)'], ['admin', 'Administrator (akses penuh)']], u?.role || 'mitra');
    dash.hidden = role.value !== 'mitra';
    dialog(u ? `Edit ${u.username}` : 'Tambah Pengguna', [
      field('Username', h('input', { name: 'username', value: u?.username || '', required: true, maxlength: 40, autocomplete: 'off' })),
      field('Password', h('input', { name: 'password', type: 'password', minlength: 8, required: !u, autocomplete: 'new-password', placeholder: u ? 'Kosongkan untuk mempertahankan' : '' }), 'Minimal 8 karakter.'),
      field('Peran', role), dash,
    ], { onSave: async (f) => { await api(u ? `/users/${u.id}` : '/users', u ? 'PUT' : 'POST', Object.fromEntries(f)); load(); } });
  }
  root.replaceChildren(page('Pengguna', h('button', { class: 'primary', onclick: () => form() }, 'Tambah Pengguna'),
    h('div', { class: 'scroll' }, h('table', { class: 'list' }, h('thead', {}, h('tr', {}, ['Username', 'Peran', 'Akses', ''].map((t) => h('th', {}, t)))), body))));
  load();
  return { destroy() {} };
}

// ---------- Batas alarm ----------
export function limitPage(root) {
  const names = { cpu: 'CPU (%)', mem: 'Memori (%)', disk: 'Disk (%)', temp: 'Suhu (°C)', traffic: 'Bandwidth (%)' };
  const box = h('div');
  root.replaceChildren(page('Ambang Alarm', null, box));
  api('/settings').then((v) => {
    const inp = (k, l) => h('input', { type: 'number', name: `${k}.${l}`, value: v[k][l], min: 1, max: 200, required: true, 'aria-label': `${names[k]} ${l === 'warn' ? 'Warning' : 'Critical'}` });
    box.append(h('form', { class: 'limits', onsubmit: async (e) => {
      e.preventDefault();
      const f = new FormData(e.target), out = { hold: f.get('hold') };
      for (const k of Object.keys(names)) out[k] = { warn: f.get(`${k}.warn`), crit: f.get(`${k}.crit`) };
      try { await api('/settings', 'PUT', out); toast('Ambang alarm disimpan'); } catch (err) { toast(err.message, true); }
    } },
    h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th'), h('th', {}, 'Warning'), h('th', {}, 'Critical'))), h('tbody', {}, Object.keys(names).map((k) => h('tr', {}, h('th', { scope: 'row' }, names[k]), h('td', {}, inp(k, 'warn')), h('td', {}, inp(k, 'crit')))))),
    field('Durasi pemicu (detik)', h('input', { type: 'number', name: 'hold', value: v.hold, min: 0, max: 3600, required: true }), 'Alarm aktif setelah nilai melampaui ambang selama durasi ini.'),
    h('button', { class: 'primary' }, 'Simpan')));
  }).catch((e) => toast(e.message, true));
  return { destroy() {} };
}

export function passwordDialog() {
  dialog('Ubah Password', [field('Password saat ini', h('input', { name: 'current', type: 'password', required: true, autocomplete: 'current-password' })), field('Password baru', h('input', { name: 'password', type: 'password', minlength: 8, required: true, autocomplete: 'new-password' }), 'Minimal 8 karakter. Sesi di perangkat lain akan diakhiri.')],
    { onSave: async (f) => { await api('/me/password', 'POST', Object.fromEntries(f)); toast('Password diperbarui'); } });
}
