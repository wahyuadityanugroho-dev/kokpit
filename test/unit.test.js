import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, DEFAULTS } from '../src/db.js';
import { createHistory } from '../src/history.js';
import { createAlarms } from '../src/alarms.js';
import { rate } from '../src/poller.js';

test('laju trafik: normal, melewati 32-bit, dan counter mundur', () => {
  assert.equal(rate(0n, 1_250_000n, 1), 10_000_000);
  assert.equal(rate(2n ** 40n, 2n ** 40n + 1000n, 2), 4000);
  assert.equal(rate(5000n, 10n, 5), null);
  assert.equal(rate(undefined, 10n, 5), null);
});

describe('riwayat', () => {
  const T0 = 1_750_000_200 - (1_750_000_200 % 300);
  test('ringkasan menyimpan rata-rata dan puncak, dan aman diulang', () => {
    const db = openDb(':memory:'); const h = createHistory(db, 0);
    for (let i = 0; i < 60; i++) h.write('if:1', T0 + i * 5, 100, i === 30 ? 900 : 100);
    h.rollup(T0 + 299); h.rollup(T0 + 299);
    const r = db.get('SELECT * FROM m5');
    assert.equal(r.n, 60); assert.equal(r.a, 100); assert.equal(r.bmax, 900);
    assert.ok(Math.abs(r.b - (59 * 100 + 900) / 60) < 1e-9);
    assert.equal(db.get('SELECT n FROM d1').n, 60);
    const q = h.query('if:1', 'day', T0 + 299);
    assert.equal(q.stats.b.max, 900); assert.equal(q.stats.a.avg, 100);
  });
  test('data yang terlewat saat aplikasi mati tetap diringkas', () => {
    const db = openDb(':memory:'); const h = createHistory(db, 0);
    h.write('if:1', T0, 1, 1); h.write('if:1', T0 + 3000, 2, 2);
    h.rollup(T0 + 50000);
    assert.equal(db.get('SELECT COUNT(*) AS c FROM m5').c, 2);
  });
  test('jeda tanpa data menjadi null, bukan garis lurus', () => {
    const db = openDb(':memory:'); const h = createHistory(db, 0);
    h.write('if:1', T0, 5, 5); h.write('if:1', T0 + 5, 5, 5); h.write('if:1', T0 + 200, 5, 5);
    assert.deepEqual(h.query('if:1', '15m', T0 + 200).a, [5, 5, null, 5]);
  });
  test('hari dipotong menurut jam lokal', () => {
    const db = openDb(':memory:'); const h = createHistory(db, 7 * 3600);
    h.write('if:1', T0, 1, 1); h.rollup(T0);
    assert.equal((db.get('SELECT ts FROM d1').ts + 7 * 3600) % 86400, 0);
  });
});

describe('alarm', () => {
  const setup = () => { const db = openDb(':memory:'); return { db, a: createAlarms(db, () => DEFAULTS, () => {}) }; };
  const d = (cpu) => ({ id: 1, name: 'R1', cpu, mem: 1, disk: 1, temp: null });
  test('lonjakan sesaat diabaikan, yang bertahan menjadi alarm, lalu selesai', () => {
    const { db, a } = setup();
    a.resources(d(95), 100); a.resources(d(20), 110); a.resources(d(95), 120); a.resources(d(95), 140);
    assert.equal(a.list().length, 0);
    a.resources(d(95), 150);
    assert.equal(a.list()[0].level, 'crit');
    a.resources(d(88), 160); assert.equal(a.list()[0].level, 'crit', 'tidak berkedip di sekitar batas');
    a.resources(d(10), 170); assert.equal(a.list().length, 0);
    assert.equal(db.get('SELECT end FROM alarm_log').end, 170);
  });
  test('router mati menggantikan alarm lain dari router itu', () => {
    const { a } = setup();
    a.resources(d(95), 0); a.resources(d(95), 40); a.deviceDown(d(null), 50);
    assert.deepEqual(a.list().map((x) => x.metric), ['down']);
  });
});
