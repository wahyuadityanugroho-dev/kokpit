// Menjalankan Kokpit dengan tiga router tiruan dan riwayat contoh, di folder data terpisah.
// Pakai: npm run simulasi   lalu buka http://127.0.0.1:3090 (admin / kokpit-demo)
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { fakeRouter } from './router-palsu.js';

// Port web menentukan folder data dan port SNMP, jadi dua simulasi bisa berjalan bersamaan.
const port = Number(process.env.PORT) || 3090;
const dataDir = join(tmpdir(), `kokpit-simulasi-${port}`);
rmSync(dataDir, { recursive: true, force: true });
const kokpit = createApp({ dataDir, interval: 2000, adminPassword: 'kokpit-demo' });
const { db, history } = kokpit;

const plan = [
  { name: 'Core Pusat', model: 'CCR2116-12G-4S+', port: 21301, cores: 4, cpu: 38, mem: 46, temp: 52, vlans: [['vlan100-warga', 'Warga RW 05', 300], ['vlan110-kantor', 'Kantor Desa', 100], ['vlan120-sekolah', 'SMK Nusantara', 200]] },
  { name: 'Distribusi Utara', model: 'RB5009UG+S+', port: 21302, cores: 4, cpu: 61, mem: 63, temp: 58, vlans: [['vlan210-mitra', 'Mitra Jaya Net', 500], ['vlan220-hotel', 'Hotel Melati', 150]] },
  { name: 'Distribusi Selatan', model: 'RB4011iGS+', port: 21303, cores: 4, cpu: 24, mem: 35, temp: 47, vlans: [['vlan310-kafe', 'Kafe Senja', 50], ['vlan320-klinik', 'Klinik Sehat', 100]] },
];
// Pola harian: sepi menjelang subuh, ramai sekitar jam 20.
const daily = (ts) => { const hr = ((ts + 7 * 3600) % 86400) / 3600; return 0.45 + 0.38 * Math.cos(((hr - 20) / 24) * 2 * Math.PI); };
const noise = (t, seed) => 0.09 * Math.sin(t / 37 + seed) + 0.06 * Math.sin(t / 11 + seed * 3) + (Math.random() - 0.5) * 0.06;
const now = Math.floor(Date.now() / 1000);
const mid = ((now + 7 * 3600) % 86400);

plan.forEach((r, n) => {
  r.port += (port - 3090) * 10;
  const ifaces = r.vlans.map(([name, comment], i) => ({ index: 20 + i, name, comment, type: 135 }));
  r.sim = fakeRouter({ port: r.port, name: r.name, model: r.model, ifaces: [{ index: 1, name: 'ether1', type: 6, speed: 1000 }, ...ifaces], cpu: Array(r.cores).fill(r.cpu), mem: r.mem, disk: 22 + n * 9, temp: r.temp });
  const dev = Number(db.run("INSERT INTO devices (name, host, port, community) VALUES (?, '127.0.0.1', ?, 'public')", r.name, r.port).lastInsertRowid);
  r.dev = dev;
  r.ids = r.vlans.map(([name, label, cap]) => Number(db.run("INSERT INTO interfaces (device_id, name, type, label, monitored, side, cap_down, cap_up) VALUES (?,?,135,?,1,'customer',?,?)", dev, name, label, cap, cap / 2).lastInsertRowid));
  r.total = r.vlans.map(() => [0, 0]);
  db.tx(() => {
    const seed = (key, a, b) => {
      for (let t = now - 2 * 86400 + 60; t < now; t += t > now - 1200 ? 5 : 30) history.write(key, t, ...at(t, a, b));
      const id = db.get('SELECT id FROM series WHERE key=?', key).id;
      const put = (tb, t, step) => { const [x, y] = at(t, a, b); db.run(`INSERT OR IGNORE INTO ${tb} VALUES (?,?,?,?,?,?,?)`, id, t, x, y, x * 1.18, y * 1.18, step); };
      for (let t = now - (now % 300) - 8 * 86400; t < now - 2 * 86400; t += 300) put('m5', t, 60);
      for (let t = now - (now % 3600) - 32 * 86400; t < now - 2 * 86400; t += 3600) put('h1', t, 720);
      for (let d = 200; d > 2; d--) { const t = now - mid - d * 86400; const k = 0.55 + 0.35 * (1 - d / 200); const [x, y] = [a * k, b * k]; db.run('INSERT OR IGNORE INTO d1 VALUES (?,?,?,?,?,?,?)', id, t, x, y, x * 1.6, y * 1.5, 17280); }
    };
    const at = (t, a, b) => { const k = Math.max(0.03, daily(t) + noise(t, n)); return [a * k, b * Math.max(0.03, k + noise(t, n + 5) * 0.8)]; };
    r.vlans.forEach(([, , cap], i) => seed(`if:${r.ids[i]}`, cap * 1e6 * 0.85, cap * 0.5e6 * 0.45));
    seed(`load:${dev}`, r.cpu * 1.5, r.mem);
  });
});
history.rollup(now);

const p = (type, x, y, w, h, cfg = {}) => ({ id: Math.random().toString(16).slice(2, 10), type, x, y, w, h, cfg });
const [a, b, c] = plan;
const dash = (name, panels) => Number(db.run('INSERT INTO dashboards (name, position, panels) VALUES (?,?,?)', name, 9, JSON.stringify(panels)).lastInsertRowid);
db.run("UPDATE dashboards SET name='Ruang NOC', panels=? WHERE name='Utama'", JSON.stringify([
  p('cluster', 0, 0, 5, 6, { device: a.dev }), p('gauge', 5, 0, 2, 3, { src: `dev:${b.dev}:cpu` }), p('gauge', 7, 0, 2, 3, { src: `dev:${c.dev}:cpu` }),
  p('gauge', 5, 3, 2, 3, { src: `if:${b.ids[0]}:dl` }), p('gauge', 7, 3, 2, 3, { src: `if:${a.ids[0]}:dl` }),
  p('clock', 9, 0, 3, 2), p('status', 9, 2, 3, 4, { devices: plan.map((r) => r.dev) }),
  p('traffic', 0, 6, 5, 6, { iface: a.ids[0], range: 'day' }), p('traffic', 5, 6, 4, 6, { iface: b.ids[0], range: '15m' }), p('top', 9, 6, 3, 6, { ifaces: plan.flatMap((r) => r.ids) })]));
dash('Trafik VLAN', plan.flatMap((r) => r.ids).slice(0, 6).map((id, i) => p('traffic', (i % 3) * 4, Math.floor(i / 3) * 6, 4, 6, { iface: id, range: i < 3 ? 'day' : 'week' })));
const mitra = dash('Mitra Jaya Net', [p('gauge', 0, 0, 3, 5, { src: `if:${b.ids[0]}:dl` }), p('gauge', 0, 5, 3, 5, { src: `if:${b.ids[0]}:ul` }), p('traffic', 3, 0, 9, 5, { iface: b.ids[0], range: '15m' }), p('traffic', 3, 5, 9, 5, { iface: b.ids[0], range: 'week' })]);
db.run("INSERT INTO users (username, password, role, dashboard_id) VALUES ('mitra', ?, 'mitra', ?)", hashPassword('mitra-demo'), mitra);

let last = Date.now();
setInterval(() => {
  const t = Date.now() / 1000, dt = (Date.now() - last) / 1000;
  last = Date.now();
  plan.forEach((r, n) => {
    if (r.dead) return;
    const k = Math.max(0.05, daily(t) + noise(t, n));
    r.vlans.forEach(([, , cap], i) => {
      r.total[i][0] += (cap * 1e6 * 0.85 * Math.min(1.17, Math.max(0.03, k + noise(t, i * 2) * 0.6)) * dt) / 8;
      r.total[i][1] += (cap * 0.5e6 * 0.45 * k * dt) / 8;
      r.sim.counters(20 + i, Math.max(0, Math.round(r.total[i][1])), Math.max(0, Math.round(r.total[i][0])));
    });
    r.sim.cpu(Math.min(99, Math.max(3, (r.hot ?? r.cpu) + noise(t, n) * 70)));
    r.sim.temp(r.temp + noise(t, n) * 12);
  });
}, 500);

// Ketik di terminal: "panas" = CPU tinggi, "mati" = router mati, "normal" = kembali.
const act = (cmd) => {
  if (cmd === 'panas') b.hot = 96;
  if (cmd === 'mati' && !c.dead) { c.dead = true; c.sim.close(); }
  if (cmd === 'normal') b.hot = undefined;
};
process.stdin.on('data', (d) => act(String(d).trim()));
for (const [at, cmd] of (process.env.SKENARIO || '').split(',').filter(Boolean).map((x) => x.split(':'))) setTimeout(() => act(cmd), at * 1000);

kokpit.app.listen(port, '127.0.0.1', () => { kokpit.poller.startAll(); console.log(`Simulasi di http://127.0.0.1:${port}\n  admin / kokpit-demo\n  mitra / mitra-demo`); });
