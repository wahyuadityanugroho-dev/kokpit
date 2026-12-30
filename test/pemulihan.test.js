import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { fakeRouter } from '../tools/router-palsu.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('tidak tercapai: ' + fn); await wait(50); }
}

test('router mati menjadi alarm, lalu pulih sendiri', { timeout: 60000 }, async () => {
  const make = () => fakeRouter({ port: 21262, name: 'cabang', ifaces: [{ index: 1, name: 'ether1', type: 6, speed: 100 }] });
  let r = make();
  const app = createApp({ interval: 300, timeout: 300, adminPassword: 'admin-uji-123' });
  try {
    app.db.run("INSERT INTO devices (id, name, host, port, community) VALUES (1, 'Cabang', '127.0.0.1', 21262, 'public')");
    app.poller.startAll();
    await until(() => app.poller.devices.get(1).cpu != null);
    r.close();
    await until(() => app.poller.alarms.list().some((a) => a.device === 1 && a.metric === 'down'), 25000);
    assert.equal(app.poller.devices.get(1).cpu, null);
    r = make();
    await until(() => app.poller.devices.get(1).up === true);
    assert.equal(app.poller.alarms.list().length, 0);
  } finally { app.close(); r.close(); }
});
