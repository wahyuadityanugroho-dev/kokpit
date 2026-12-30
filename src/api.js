import express from 'express';
import { randomBytes } from 'node:crypto';
import { hashPassword } from './auth.js';
import { scopeFor, filterDevice, filterAlarms, canReadSeries, isFull } from './scope.js';
import { RANGES } from './history.js';
import { getThresholds, setThresholds, DEFAULTS } from './db.js';
import * as router from './snmp.js';

const PANELS = new Set(['gauge', 'cluster', 'traffic', 'load', 'status', 'top', 'alarms', 'clock']);
const PING_MS = 15_000;

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const str = (v, name, max = 100) => {
  const s = String(v ?? '').trim();
  if (!s) throw bad(`${name} wajib diisi.`);
  if (s.length > max) throw bad(`${name} terlalu panjang.`);
  return s;
};
const number = (v, name, min, max) => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < min || n > max) throw bad(`${name} harus antara ${min} dan ${max}.`);
  return n;
};

function cleanPanels(list) {
  if (!Array.isArray(list) || list.length > 60) throw bad('Layout dashboard tidak valid.');
  return list.map((p) => {
    if (!PANELS.has(p?.type)) throw bad('Jenis widget tidak dikenal.');
    const int = (v, min, max) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));
    const c = p.cfg || {};
    const cfg = {};
    if (c.title) cfg.title = String(c.title).slice(0, 80);
    if (/^(dev:\d+:(cpu|mem|disk|temp)|if:\d+:(dl|ul))$/.test(c.src)) cfg.src = c.src;
    if (c.iface) cfg.iface = int(c.iface, 1, 1e9);
    if (c.device) cfg.device = int(c.device, 1, 1e9);
    if (Object.hasOwn(RANGES, c.range)) cfg.range = c.range;
    for (const k of ['ifaces', 'devices']) if (Array.isArray(c[k])) cfg[k] = c[k].slice(0, 200).map((x) => int(x, 1, 1e9));
    return { id: String(p.id || randomBytes(4).toString('hex')).slice(0, 16), type: p.type, x: int(p.x, 0, 11), y: int(p.y, 0, 500), w: int(p.w, 1, 12), h: int(p.h, 1, 50), cfg };
  });
}

export function createApi({ db, auth, poller, history }) {
  const api = express.Router();
  const clients = new Set();
  const j = express.json({ limit: '200kb' });
  const now = () => Math.floor(Date.now() / 1000);

  // ---------- Siaran langsung ----------
  const ifacesOf = (dev) => [...poller.ifaces.values()].filter((i) => i.dev === dev);
  const pickIfaces = (scope, list) => (scope.all ? list : list.filter((i) => scope.ifaces.has(i.id)).map(({ name, ...i }) => i));
  const send = (c, event, data) => c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const sendAlarms = (c) => send(c, 'alarms', filterAlarms(c.scope, poller.alarms.list(), ifacesOf));
  const sendState = (c) => {
    send(c, 'state', {
      devices: [...poller.devices.values()].map((d) => filterDevice(c.scope, d)).filter(Boolean),
      ifaces: pickIfaces(c.scope, [...poller.ifaces.values()]),
      limits: poller.limits(),
    });
    sendAlarms(c);
  };
  poller.bus.on('tick', (id) => {
    const d = poller.devices.get(id);
    if (!d) return;
    const list = ifacesOf(id);
    for (const c of clients) {
      const device = filterDevice(c.scope, d);
      const ifaces = pickIfaces(c.scope, list);
      if (device || ifaces.length) send(c, 'tick', { devices: device ? [device] : [], ifaces });
    }
  });
  poller.bus.on('alarms', () => clients.forEach(sendAlarms));

  /** Dipanggil setiap kali pengguna, dashboard, atau router berubah: hak akses dihitung ulang seketika. */
  function configChanged() {
    for (const c of [...clients]) {
      c.who = auth.identify(c.req);
      if (!c.who) { send(c, 'logout', {}); c.res.end(); clients.delete(c); continue; }
      c.scope = scopeFor(db, c.who);
      send(c, 'config', {});
      sendState(c);
    }
  }
  const pinger = setInterval(() => {
    for (const c of [...clients]) {
      if (!auth.identify(c.req)) { send(c, 'logout', {}); c.res.end(); clients.delete(c); } else send(c, 'ping', {});
    }
  }, PING_MS);

  // ---------- Umum ----------
  api.post('/login', j, async (req, res) => {
    const token = await auth.login(req.body?.username, req.body?.password, req.ip);
    res.setHeader('Set-Cookie', auth.cookieHeader(token, req.secure));
    res.json({ ok: true });
  });
  api.use((req, res, next) => {
    req.who = auth.identify(req);
    if (!req.who) throw bad('Sesi berakhir. Silakan masuk kembali.', 401);
    // Isi JSON memaksa pemeriksaan lintas situs oleh browser.
    if (req.method !== 'GET' && !req.is('application/json')) throw bad('Permintaan harus berformat JSON.', 415);
    if (req.method !== 'GET' && req.who.role === 'layar') throw bad('Display link bersifat read-only.', 403);
    next();
  });
  api.use(j);
  api.post('/logout', (req, res) => {
    auth.logout(req);
    res.setHeader('Set-Cookie', auth.cookieHeader('', req.secure));
    res.json({ ok: true });
    configChanged();
  });
  api.get('/me', (req, res) => res.json({ name: req.who.name, role: req.who.role }));
  api.post('/me/password', async (req, res) => {
    const password = String(req.body.password ?? '');
    if (password.length < 8) throw bad('Password minimal 8 karakter.');
    const token = await auth.login(req.who.name, req.body.current, req.ip);
    db.run('UPDATE users SET password=? WHERE id=?', hashPassword(password), req.who.id);
    db.run('DELETE FROM sessions WHERE user_id=?', req.who.id);
    void token;
    const fresh = await auth.login(req.who.name, password, req.ip);
    res.setHeader('Set-Cookie', auth.cookieHeader(fresh, req.secure));
    res.json({ ok: true });
    api.onPasswordChange?.(req.who);
  });

  const mayOpen = (who, id) => isFull(who) || who.dashboardId === id;
  const present = (who, d) => ({ id: d.id, name: d.name, panels: JSON.parse(d.panels), ...(who.role === 'admin' ? { kiosk: d.kiosk_token } : {}) });
  api.get('/dashboards', (req, res) => {
    const rows = db.all('SELECT id, name FROM dashboards ORDER BY position, id');
    res.json(rows.filter((d) => mayOpen(req.who, d.id)));
  });
  api.get('/dashboards/:id', (req, res) => {
    const id = +req.params.id;
    const d = mayOpen(req.who, id) && db.get('SELECT * FROM dashboards WHERE id=?', id);
    if (!d) throw bad('Dashboard tidak ditemukan.', 404);
    res.json(present(req.who, d));
  });
  api.get('/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    const c = { req, res, who: req.who, scope: scopeFor(db, req.who) };
    clients.add(c);
    sendState(c);
    res.on('close', () => clients.delete(c));
    res.on('error', () => clients.delete(c));
  });
  api.get('/history', (req, res) => {
    const key = String(req.query.key || '');
    const range = String(req.query.range || '');
    if (!/^(if|load|env):\d+$/.test(key) || !Object.hasOwn(RANGES, range)) throw bad('Rentang waktu tidak valid.');
    if (!canReadSeries(scopeFor(db, req.who), key)) throw bad('Data tidak ditemukan.', 404);
    res.json(history.query(key, range, now()));
  });

  // ---------- Admin dan NOC ----------
  api.use((req, res, next) => { if (!isFull(req.who)) throw bad('Akses ditolak.', 403); next(); });
  api.get('/alarms', (req, res) => res.json(db.all('SELECT level, text, start, end FROM alarm_log ORDER BY start DESC, id DESC LIMIT 300')));

  // ---------- Khusus admin ----------
  api.use((req, res, next) => { if (req.who.role !== 'admin') throw bad('Tindakan ini memerlukan hak akses Administrator.', 403); next(); });

  api.post('/dashboards', (req, res) => {
    const name = str(req.body.name, 'Nama dashboard', 60);
    const panels = cleanPanels(req.body.panels || []);
    const pos = db.get('SELECT COALESCE(MAX(position),0)+1 AS p FROM dashboards').p;
    const r = db.run('INSERT INTO dashboards (name, position, panels) VALUES (?,?,?)', name, pos, JSON.stringify(panels));
    configChanged();
    res.json({ id: Number(r.lastInsertRowid) });
  });
  api.put('/dashboards/:id', (req, res) => {
    const d = db.get('SELECT * FROM dashboards WHERE id=?', +req.params.id);
    if (!d) throw bad('Dashboard tidak ditemukan.', 404);
    const name = req.body.name === undefined ? d.name : str(req.body.name, 'Nama dashboard', 60);
    const panels = req.body.panels === undefined ? d.panels : JSON.stringify(cleanPanels(req.body.panels));
    db.run('UPDATE dashboards SET name=?, panels=? WHERE id=?', name, panels, d.id);
    configChanged();
    res.json({ ok: true });
  });
  api.delete('/dashboards/:id', (req, res) => {
    db.run('DELETE FROM dashboards WHERE id=?', +req.params.id);
    configChanged();
    res.json({ ok: true });
  });
  api.post('/dashboards/:id/kiosk', (req, res) => {
    const token = req.body.enabled ? randomBytes(24).toString('base64url') : null;
    db.run('UPDATE dashboards SET kiosk_token=? WHERE id=?', token, +req.params.id);
    configChanged();
    res.json({ kiosk: token });
  });

  const publicDevice = (d) => {
    const v3 = JSON.parse(d.v3);
    const live = poller.devices.get(d.id);
    return {
      id: d.id, name: d.name, host: d.host, port: d.port, version: d.version, enabled: !!d.enabled,
      v3: { user: v3.user || '', auth: v3.auth || 'sha', priv: v3.priv || 'aes' },
      up: live?.up ?? null, model: live?.model || '',
      ifaces: db.all('SELECT * FROM interfaces WHERE device_id=? ORDER BY monitored DESC, type=135 DESC, name', d.id)
        .map((i) => ({ ...i, monitored: !!i.monitored, alarm: !!i.alarm })),
    };
  };
  function readDevice(b, old) {
    const version = b.version === '3' ? '3' : '2c';
    const oldV3 = old ? JSON.parse(old.v3) : {};
    const host = str(b.host, 'Host', 255);
    if (!/^[A-Za-z0-9.:-]+$/.test(host)) throw bad('Host tidak valid.');
    // Rahasia yang dikosongkan berarti tidak diubah.
    const community = version === '2c' ? (b.community || (old?.version === '2c' ? old.community : '')) : '';
    const v3 = version !== '3' ? {} : {
      user: str(b.v3?.user, 'Username SNMP v3'),
      auth: ['md5', 'sha', 'sha256'].includes(b.v3?.auth) ? b.v3.auth : 'sha', authKey: b.v3?.authKey || oldV3.authKey || '',
      priv: ['des', 'aes'].includes(b.v3?.priv) ? b.v3.priv : 'aes', privKey: b.v3?.privKey || oldV3.privKey || '',
    };
    if (version === '2c') str(community, 'Community');
    return { name: str(b.name, 'Nama perangkat', 60), host, port: number(b.port ?? 161, 'Port', 1, 65535), version, community, v3: JSON.stringify(v3), enabled: b.enabled === false ? 0 : 1 };
  }
  const deviceRow = (id) => {
    const d = db.get('SELECT * FROM devices WHERE id=?', +id);
    if (!d) throw bad('Perangkat tidak ditemukan.', 404);
    return d;
  };
  api.get('/devices', (req, res) => res.json(db.all('SELECT * FROM devices ORDER BY name').map(publicDevice)));
  api.post('/devices/test', async (req, res) => {
    const d = readDevice({ name: 'tes', ...req.body }, req.body.id ? deviceRow(req.body.id) : null);
    let s;
    try {
      s = router.openSession(d);
      res.json(await router.readInfo(s));
    } catch (e) {
      throw bad(`Perangkat tidak merespons (${e.message}). Periksa host, community, dan firewall UDP ${d.port}.`, 502);
    } finally { try { s?.close(); } catch { /* sudah tertutup */ } }
  });
  api.post('/devices', (req, res) => {
    const d = readDevice(req.body);
    const r = db.run('INSERT INTO devices (name, host, port, version, community, v3, enabled) VALUES (?,?,?,?,?,?,?)', d.name, d.host, d.port, d.version, d.community, d.v3, d.enabled);
    const id = Number(r.lastInsertRowid);
    poller.restart(id);
    configChanged();
    res.json({ id });
  });
  api.put('/devices/:id', (req, res) => {
    const old = deviceRow(req.params.id);
    const d = readDevice(req.body, old);
    db.run('UPDATE devices SET name=?, host=?, port=?, version=?, community=?, v3=?, enabled=? WHERE id=?', d.name, d.host, d.port, d.version, d.community, d.v3, d.enabled, old.id);
    poller.restart(old.id);
    configChanged();
    res.json({ ok: true });
  });
  api.delete('/devices/:id', (req, res) => {
    const d = deviceRow(req.params.id);
    const ifs = db.all('SELECT id FROM interfaces WHERE device_id=?', d.id);
    db.run('DELETE FROM devices WHERE id=?', d.id);
    poller.restart(d.id);
    db.tx(() => { ifs.forEach((i) => history.forget(`if:${i.id}`)); history.forget(`load:${d.id}`); history.forget(`env:${d.id}`); });
    configChanged();
    res.json({ ok: true });
  });
  api.put('/devices/:id/interfaces', (req, res) => {
    const d = deviceRow(req.params.id);
    if (!Array.isArray(req.body)) throw bad('Daftar interface tidak valid.');
    db.tx(() => {
      for (const i of req.body) {
        db.run('UPDATE interfaces SET monitored=?, label=?, side=?, cap_down=?, cap_up=?, alarm=? WHERE id=? AND device_id=?',
          i.monitored ? 1 : 0, str(i.label, 'Alias', 80), i.side === 'uplink' ? 'uplink' : 'customer',
          number(i.cap_down, `Kapasitas download ${i.label}`, 0.01, 1e6), number(i.cap_up, `Kapasitas upload ${i.label}`, 0.01, 1e6), i.alarm ? 1 : 0, +i.id, d.id);
      }
    });
    poller.reloadIfaces(d.id);
    configChanged();
    res.json({ ok: true });
  });

  const lastAdmin = (id) => !db.get("SELECT 1 FROM users WHERE role='admin' AND id<>?", id);
  function readUser(b, old) {
    const role = ['admin', 'noc', 'mitra'].includes(b.role) ? b.role : 'mitra';
    const dashboard = role === 'mitra' && b.dashboard_id ? +b.dashboard_id : null;
    if (role === 'mitra' && !db.get('SELECT 1 FROM dashboards WHERE id=?', dashboard)) throw bad('Pilih dashboard untuk akun Mitra.');
    const password = String(b.password ?? '');
    if ((!old || password) && password.length < 8) throw bad('Password minimal 8 karakter.');
    const username = str(b.username, 'Username', 40);
    if (db.get('SELECT 1 FROM users WHERE username=? AND id<>?', username, old?.id ?? 0)) throw bad('Username sudah digunakan.');
    return { username, role, dashboard, password: password ? hashPassword(password) : old.password, changed: !!password };
  }
  api.get('/users', (req, res) => res.json(db.all('SELECT id, username, role, dashboard_id FROM users ORDER BY role, username')));
  api.post('/users', (req, res) => {
    const u = readUser(req.body);
    db.run('INSERT INTO users (username, password, role, dashboard_id) VALUES (?,?,?,?)', u.username, u.password, u.role, u.dashboard);
    res.json({ ok: true });
  });
  api.put('/users/:id', (req, res) => {
    const old = db.get('SELECT * FROM users WHERE id=?', +req.params.id);
    if (!old) throw bad('Pengguna tidak ditemukan.', 404);
    const u = readUser(req.body, old);
    if (old.role === 'admin' && u.role !== 'admin' && lastAdmin(old.id)) throw bad('Sistem memerlukan minimal satu Administrator.');
    db.run('UPDATE users SET username=?, password=?, role=?, dashboard_id=? WHERE id=?', u.username, u.password, u.role, u.dashboard, old.id);
    if (u.changed && old.id !== req.who.id) db.run('DELETE FROM sessions WHERE user_id=?', old.id);
    configChanged();
    res.json({ ok: true });
  });
  api.delete('/users/:id', (req, res) => {
    const old = db.get('SELECT * FROM users WHERE id=?', +req.params.id);
    if (old?.role === 'admin' && lastAdmin(old.id)) throw bad('Sistem memerlukan minimal satu Administrator.');
    db.run('DELETE FROM users WHERE id=?', +req.params.id);
    configChanged();
    res.json({ ok: true });
  });

  api.get('/settings', (req, res) => res.json(getThresholds(db)));
  api.put('/settings', (req, res) => {
    const out = { hold: number(req.body.hold, 'Durasi pemicu', 0, 3600) };
    for (const k of Object.keys(DEFAULTS)) {
      if (k === 'hold') continue;
      const warn = number(req.body[k]?.warn, 'Ambang Warning', 1, 200);
      const crit = number(req.body[k]?.crit, 'Ambang Critical', 1, 200);
      if (warn >= crit) throw bad('Ambang Warning harus lebih rendah dari Critical.');
      out[k] = { warn, crit };
    }
    setThresholds(db, out);
    poller.reloadLimits();
    configChanged();
    res.json({ ok: true });
  });

  api.use((req, res) => res.status(404).json({ error: 'Alamat tidak ditemukan.' }));
  api.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    if (status >= 500 && status !== 502) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Terjadi kesalahan pada server. Periksa log aplikasi.' : err.message });
  });
  api.shutdown = () => { clearInterval(pinger); clients.forEach((c) => c.res.end()); clients.clear(); };
  return api;
}
