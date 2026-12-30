import { EventEmitter } from 'node:events';
import * as router from './snmp.js';
import { createAlarms } from './alarms.js';
import { getThresholds } from './db.js';

const FAILS_TO_DOWN = 3;
const RESCAN_MS = 5 * 60_000;
const VLAN_TYPES = new Set([135, 136]);
const sec = () => Math.floor(Date.now() / 1000);

/** bit per detik, atau null bila counter mundur (router reboot) atau belum ada pembanding. */
export function rate(prev, cur, seconds) {
  if (prev == null || cur < prev || seconds <= 0) return null;
  return (Number(cur - prev) * 8) / seconds;
}

/** Menyimpan daftar interface dari router. Nama adalah identitas; ifIndex hanya alamat sementara. */
export function saveInterfaces(db, deviceId, list) {
  db.tx(() => {
    db.run('UPDATE interfaces SET if_index=NULL WHERE device_id=?', deviceId);
    for (const i of list) {
      const cap = i.speed > 0 ? i.speed : 100;
      db.run(`INSERT INTO interfaces (device_id, name, if_index, type, comment, label, side, cap_down, cap_up)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(device_id, name) DO UPDATE SET if_index=excluded.if_index, type=excluded.type, comment=excluded.comment`,
      deviceId, i.name, i.index, i.type, i.comment, i.comment || i.name, VLAN_TYPES.has(i.type) ? 'customer' : 'uplink', cap, cap);
    }
    db.run('DELETE FROM interfaces WHERE device_id=? AND if_index IS NULL AND monitored=0', deviceId);
  });
}

export function createPoller(db, history, { interval = 5000, timeout } = {}) {
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  const devices = new Map(); // id -> keadaan terakhir router
  const ifaces = new Map(); // id -> keadaan terakhir interface
  const loops = new Map();
  let limits = getThresholds(db);
  const alarms = createAlarms(db, () => limits, () => bus.emit('alarms'));

  const view = (row) => ({
    id: row.id, dev: row.device_id, label: row.label || row.name, name: row.name, link: null, dl: null, ul: null, ts: 0,
    capDl: row.cap_down * 1e6, capUl: row.cap_up * 1e6,
  });

  function loadIfaces(devId) {
    const rows = db.all('SELECT * FROM interfaces WHERE device_id=? AND monitored=1', devId);
    const keep = new Set(rows.map((r) => r.id));
    for (const [id, i] of ifaces) {
      if (i.dev === devId && !keep.has(id)) { ifaces.delete(id); alarms.forgetIface(devId, id, sec()); }
    }
    for (const r of rows) {
      const old = ifaces.get(r.id);
      ifaces.set(r.id, old ? { ...view(r), link: old.link, dl: old.dl, ul: old.ul, ts: old.ts } : view(r));
    }
    return rows;
  }

  function start(row) {
    stop(row.id);
    const d = { id: row.id, name: row.name, up: null, ts: 0, cpu: null, mem: null, disk: null, temp: null, uptime: null, version: '', model: '' };
    devices.set(row.id, d);
    let rows = loadIfaces(row.id);
    const loop = { stopped: false, timer: null, session: null, reload: () => { rows = loadIfaces(row.id); } };
    loops.set(row.id, loop);
    let prev = new Map(), fails = 0, tick = 0, scannedAt = 0;

    async function scan() {
      Object.assign(d, await router.readInfo(loop.session), { name: row.name });
      const list = await router.listInterfaces(loop.session);
      if (loop.stopped) return;
      saveInterfaces(db, row.id, list);
      rows = loadIfaces(row.id);
      scannedAt = Date.now();
    }

    async function poll() {
      loop.session ||= router.openSession(row, timeout);
      if (!scannedAt || Date.now() - scannedAt > RESCAN_MS) await scan();
      let t = await router.readTraffic(loop.session, rows.filter((r) => r.if_index != null).map((r) => r.if_index));
      if (d.uptime != null && t.uptime < d.uptime) { // baru reboot: ifIndex bisa berubah
        prev = new Map();
        await scan();
        t = await router.readTraffic(loop.session, rows.filter((r) => r.if_index != null).map((r) => r.if_index));
      }
      const at = performance.now();
      const res = tick++ % 2 === 0 ? await router.readResources(loop.session) : null;
      if (loop.stopped) return;

      const now = sec();
      const cur = new Map();
      db.tx(() => {
        for (const r of rows) {
          const i = ifaces.get(r.id);
          if (!i) continue;
          const c = t.ifaces.get(r.if_index);
          i.ts = now;
          if (!c) {
            Object.assign(i, { link: false, dl: null, ul: null });
            scannedAt = Math.min(scannedAt, Date.now() - RESCAN_MS + 60_000);
          } else {
            const p = prev.get(r.id);
            const rx = rate(p?.rx, c.rx, (at - p?.at) / 1000);
            const tx = rate(p?.tx, c.tx, (at - p?.at) / 1000);
            const ok = rx != null && tx != null;
            const customer = r.side === 'customer';
            Object.assign(i, { link: c.link, dl: ok ? (customer ? tx : rx) : null, ul: ok ? (customer ? rx : tx) : null });
            if (ok) history.write(`if:${r.id}`, now, i.dl, i.ul);
            cur.set(r.id, { rx: c.rx, tx: c.tx, at });
          }
          alarms.iface(i, r, now);
        }
        if (res) {
          Object.assign(d, res);
          history.write(`load:${d.id}`, now, d.cpu, d.mem);
          history.write(`env:${d.id}`, now, d.disk, d.temp);
          alarms.resources(d, now);
        }
        Object.assign(d, { up: true, ts: now, uptime: t.uptime });
        alarms.deviceUp(d, now);
      });
      prev = cur;
      fails = 0;
    }

    async function run() {
      const began = Date.now();
      try {
        await poll();
      } catch (e) {
        if (loop.stopped) return;
        try { loop.session?.close(); } catch { /* sudah tertutup */ }
        loop.session = null;
        if (++fails >= FAILS_TO_DOWN) {
          if (d.up !== false) console.warn(`[${row.name}] tidak menjawab: ${e.message}`);
          prev = new Map();
          Object.assign(d, { up: false, cpu: null, mem: null, disk: null, temp: null });
          for (const i of ifaces.values()) if (i.dev === d.id) Object.assign(i, { link: null, dl: null, ul: null });
          alarms.deviceDown(d, sec());
        }
      }
      if (loop.stopped) return;
      bus.emit('tick', d.id);
      loop.timer = setTimeout(run, Math.max(500, interval - (Date.now() - began)));
    }
    // Disebar supaya semua router tidak ditanya pada saat yang sama.
    loop.timer = setTimeout(run, Math.random() * Math.min(1000, interval));
  }

  function stop(id) {
    const l = loops.get(id);
    if (!l) return;
    l.stopped = true;
    clearTimeout(l.timer);
    try { l.session?.close(); } catch { /* sudah tertutup */ }
    loops.delete(id);
  }

  const timers = [];
  return {
    bus, devices, ifaces, alarms,
    limits: () => limits,
    reloadLimits() { limits = getThresholds(db); },
    startAll() {
      for (const r of db.all('SELECT * FROM devices WHERE enabled=1')) start(r);
      const safe = (fn) => () => { try { fn(sec()); } catch (e) { console.error('[riwayat]', e.message); } };
      safe(history.rollup)();
      timers.push(setInterval(safe(history.rollup), 60_000), setInterval(safe(history.prune), 3600_000));
    },
    stopAll() {
      timers.forEach(clearInterval);
      for (const id of [...loops.keys()]) stop(id);
    },
    restart(id) {
      const row = db.get('SELECT * FROM devices WHERE id=?', id);
      stop(id);
      alarms.forgetDevice(id, sec());
      devices.delete(id);
      for (const [k, i] of ifaces) if (i.dev === id) ifaces.delete(k);
      if (row?.enabled) start(row);
    },
    reloadIfaces: (id) => loops.get(id)?.reload(),
  };
}
