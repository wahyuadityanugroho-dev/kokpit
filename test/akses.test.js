import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { setThresholds, DEFAULTS } from '../src/db.js';
import { fakeRouter } from '../tools/router-palsu.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('tidak tercapai: ' + fn); await wait(50); }
}

describe('aplikasi dengan router tiruan', () => {
  let app, server, base, r1, r2, admin, devId, vlanA, vlanB, dashA, dashB;
  const call = async (path, { method = 'GET', body, cookie = admin, headers = {} } = {}) => {
    const r = await fetch(base + path, { method, headers: { cookie: cookie || '', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const login = async (username, password) => (await call('/api/login', { method: 'POST', body: { username, password }, cookie: '' })).cookie;
  function stream(path, cookie) {
    const ctl = new AbortController(); const s = { events: [], done: false, close: () => ctl.abort() };
    fetch(base + path, { headers: { cookie }, signal: ctl.signal }).then(async (r) => {
      let buf = '';
      for await (const chunk of r.body) {
        buf += Buffer.from(chunk).toString();
        const parts = buf.split('\n\n'); buf = parts.pop();
        for (const p of parts) { const m = /event: (.+)\ndata: (.+)/.exec(p); if (m) s.events.push({ event: m[1], data: JSON.parse(m[2]) }); }
      }
      s.done = true;
    }).catch(() => { s.done = true; });
    return s;
  }

  before(async () => {
    r1 = fakeRouter({ port: 21161, name: 'inti', cpu: [10, 30], ifaces: [
      { index: 1, name: 'ether1', type: 6, speed: 1000 }, { index: 10, name: 'vlan-mitra', comment: 'Mitra A' },
      { index: 11, name: 'vlan-rahasia', comment: 'Rahasia' }, { index: 50, name: '<pppoe-budi>', type: 23 }] });
    r2 = fakeRouter({ port: 21162, name: 'cabang', ifaces: [{ index: 1, name: 'ether1', type: 6, speed: 100 }] });
    app = createApp({ interval: 300, adminPassword: 'admin-uji-123' });
    setThresholds(app.db, { ...DEFAULTS, hold: 0 }); app.poller.reloadLimits();
    await new Promise((ok) => { server = app.app.listen(0, '127.0.0.1', ok); });
    base = `http://127.0.0.1:${server.address().port}`;
    app.poller.startAll();
    admin = await login('admin', 'admin-uji-123');
    devId = (await call('/api/devices', { method: 'POST', body: { name: 'Inti', host: '127.0.0.1', port: 21161, community: 'public' } })).body.id;
    (await call('/api/devices', { method: 'POST', body: { name: 'Cabang', host: '127.0.0.1', port: 21162, community: 'public' } })).body.id;
    const d = await until(async () => { const x = (await call('/api/devices')).body.find((y) => y.id === devId); return x.ifaces.length && x; });
    assert.deepEqual(d.ifaces.map((i) => i.name).sort(), ['ether1', 'vlan-mitra', 'vlan-rahasia'], 'sesi PPP dinamis tidak ikut');
    vlanA = d.ifaces.find((i) => i.name === 'vlan-mitra').id; vlanB = d.ifaces.find((i) => i.name === 'vlan-rahasia').id;
    const put = await call(`/api/devices/${devId}/interfaces`, { method: 'PUT', body: d.ifaces.filter((i) => i.name !== 'ether1').map((i) => ({ ...i, monitored: true })) });
    assert.equal(put.status, 200);
    dashA = (await call('/api/dashboards', { method: 'POST', body: { name: 'Mitra A', panels: [{ type: 'traffic', x: 0, y: 0, w: 6, h: 4, cfg: { iface: vlanA, range: '1h' } }, { type: 'alarms', x: 6, y: 0, w: 3, h: 3 }] } })).body.id;
    dashB = (await call('/api/dashboards', { method: 'POST', body: { name: 'Internal', panels: [{ type: 'cluster', x: 0, y: 0, w: 6, h: 4, cfg: { device: devId } }] } })).body.id;
    assert.equal((await call('/api/users', { method: 'POST', body: { username: 'mitra', password: 'mitra-uji-1', role: 'mitra', dashboard_id: dashA } })).status, 200);
    assert.equal((await call('/api/users', { method: 'POST', body: { username: 'noc', password: 'noc-uji-123', role: 'noc' } })).status, 200);
  });
  after(async () => { app.close(); server.closeAllConnections(); server.close(); r1.close(); r2.close(); });

  test('resource terbaca dari OID MikroTik', async () => {
    const d = await until(() => { const x = app.poller.devices.get(devId); return x.cpu != null && x; });
    assert.equal(d.cpu, 20); assert.equal(d.mem, 40); assert.equal(d.disk, 30); assert.equal(d.temp, 45);
    assert.equal(d.model, 'RB5009UG+S+'); assert.equal(d.version, '7.20.6');
  });

  test('VLAN pelanggan: TX router menjadi download', async () => {
    let rx = 0, tx = 0; const t0 = Date.now();
    const timer = setInterval(() => { const s = (Date.now() - t0) / 1000; rx = Math.round(s * 125_000); tx = Math.round(s * 1_250_000); r1.counters(10, rx, tx); }, 20);
    await wait(1200);
    const i = app.poller.ifaces.get(vlanA);
    assert.ok(i.dl > 7e6 && i.dl < 13e6, `download ${i.dl}`); assert.ok(i.ul > 0.7e6 && i.ul < 1.3e6, `upload ${i.ul}`);
    clearInterval(timer);
  });

  test('mitra hanya mendapat satu dashboard dan datanya', async () => {
    const m = await login('mitra', 'mitra-uji-1');
    assert.deepEqual((await call('/api/dashboards', { cookie: m })).body.map((d) => d.id), [dashA]);
    assert.equal((await call(`/api/dashboards/${dashA}`, { cookie: m })).body.kiosk, undefined);
    assert.equal((await call(`/api/dashboards/${dashB}`, { cookie: m })).status, 404);
    assert.equal((await call(`/api/history?key=if:${vlanA}&range=day`, { cookie: m })).status, 200);
    for (const key of [`if:${vlanB}`, `load:${devId}`, `env:${devId}`]) assert.equal((await call(`/api/history?key=${key}&range=day`, { cookie: m })).status, 404, key);
    for (const p of ['/api/devices', '/api/users', '/api/settings', '/api/alarms']) assert.equal((await call(p, { cookie: m })).status, 403, p);
    for (const [method, p] of [['POST', '/api/dashboards'], ['PUT', `/api/dashboards/${dashA}`], ['DELETE', `/api/dashboards/${dashA}`], ['POST', `/api/dashboards/${dashA}/kiosk`]]) assert.equal((await call(p, { method, body: {}, cookie: m })).status, 403, `${method} ${p}`);
    const s = stream('/api/stream', m);
    await until(() => s.events.filter((e) => e.event === 'tick').length > 2);
    s.close();
    const text = JSON.stringify(s.events);
    assert.ok(text.includes('Mitra A'));
    for (const secret of ['Rahasia', 'rahasia', 'Inti', 'Cabang', '127.0.0.1', 'vlan-mitra', 'public', 'RB5009']) assert.ok(!text.includes(secret), `bocor: ${secret}`);
  });

  test('NOC melihat semua tetapi tidak bisa mengubah', async () => {
    const n = await login('noc', 'noc-uji-123');
    assert.equal((await call('/api/dashboards', { cookie: n })).body.length, 3);
    assert.equal((await call('/api/alarms', { cookie: n })).status, 200);
    assert.equal((await call('/api/devices', { cookie: n })).status, 403);
    assert.equal((await call(`/api/dashboards/${dashA}`, { method: 'PUT', body: { name: 'x' }, cookie: n })).status, 403);
  });

  test('tanpa login ditolak, community tidak pernah dikirim, form lintas situs ditolak', async () => {
    assert.equal((await call('/api/dashboards', { cookie: '' })).status, 401);
    assert.equal((await call('/api/stream', { cookie: '' })).status, 401);
    assert.ok(!JSON.stringify((await call('/api/devices')).body).includes('public'));
    assert.equal((await call('/api/logout', { method: 'POST', headers: { 'content-type': 'text/plain' } })).status, 415);
  });

  test('link layar hanya membuka satu dashboard dan bisa dicabut', async () => {
    const k = (await call(`/api/dashboards/${dashA}/kiosk`, { method: 'POST', body: { enabled: true } })).body.kiosk;
    assert.equal((await call(`/api/dashboards/${dashA}?k=${k}`, { cookie: '' })).status, 200);
    assert.equal((await call(`/api/dashboards/${dashB}?k=${k}`, { cookie: '' })).status, 404);
    assert.equal((await call(`/api/devices?k=${k}`, { cookie: '' })).status, 403);
    // Kuki admin di browser yang sama tidak boleh menaikkan hak link layar.
    assert.equal((await call(`/api/devices?k=${k}`)).status, 403);
    const s = stream(`/api/stream?k=${k}`, '');
    await until(() => s.events.length);
    await call(`/api/dashboards/${dashA}/kiosk`, { method: 'POST', body: { enabled: false } });
    await until(() => s.done);
    assert.equal(s.events.at(-1).event, 'logout');
    assert.equal((await call(`/api/dashboards/${dashA}?k=${k}`, { cookie: '' })).status, 401);
  });

  test('ifIndex berubah setelah reboot: VLAN tetap terbaca, tanpa lonjakan', async () => {
    const seen = []; const onTick = () => { const i = app.poller.ifaces.get(vlanA); if (i.dl != null) seen.push(i.dl); };
    app.poller.bus.on('tick', onTick);
    r1.renumber(10, { index: 77, rx: 9e14, tx: 9e14 }); r1.reboot();
    await until(() => app.db.get('SELECT if_index FROM interfaces WHERE id=?', vlanA).if_index === 77);
    await until(() => app.poller.ifaces.get(vlanA).link === true && app.poller.ifaces.get(vlanA).dl != null);
    app.poller.bus.off('tick', onTick);
    assert.ok(Math.max(...seen) < 1e9, `lonjakan ${Math.max(...seen)}`);
  });

  test('link putus menjadi alarm dan pulih', async () => {
    r1.link(77, false);
    await until(() => app.poller.alarms.list().some((a) => a.iface === vlanA && a.metric === 'link'));
    r1.link(77, true);
    await until(() => !app.poller.alarms.list().some((a) => a.iface === vlanA));
  });

  test('menghapus pengguna memutus stream yang sedang terbuka', async () => {
    const m = await login('mitra', 'mitra-uji-1');
    const s = stream('/api/stream', m);
    await until(() => s.events.length);
    const u = (await call('/api/users')).body.find((x) => x.username === 'mitra');
    await call(`/api/users/${u.id}`, { method: 'DELETE', body: {} });
    await until(() => s.done);
    assert.equal((await call('/api/dashboards', { cookie: m })).status, 401);
  });

  test('admin terakhir tidak bisa dihapus dan salah sandi berulang dikunci', async () => {
    const u = (await call('/api/users')).body.find((x) => x.username === 'admin');
    assert.equal((await call(`/api/users/${u.id}`, { method: 'DELETE', body: {} })).status, 400);
    let last; for (let i = 0; i < 6; i++) last = await call('/api/login', { method: 'POST', body: { username: 'noc', password: 'salah' }, cookie: '' });
    assert.equal(last.status, 429);
  });
});
