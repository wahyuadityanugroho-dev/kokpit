// Menentukan data apa saja yang boleh dilihat seseorang.
// Admin dan NOC melihat semua. Mitra dan link layar hanya melihat isi satu dashboard.

const FULL = ['cpu', 'mem', 'disk', 'temp', 'info'];

export function isFull(who) {
  return who.role === 'admin' || who.role === 'noc';
}

export function scopeFor(db, who) {
  if (isFull(who)) return { all: true };
  const scope = { all: false, ifaces: new Set(), devices: new Map() };
  const row = who.dashboardId && db.get('SELECT panels FROM dashboards WHERE id=?', who.dashboardId);
  if (!row) return scope;
  const allow = (id, fields) => {
    const set = scope.devices.get(id) || new Set();
    fields.forEach((f) => set.add(f));
    scope.devices.set(id, set);
  };
  for (const { type, cfg = {} } of JSON.parse(row.panels)) {
    if (type === 'gauge') {
      const [kind, id, field] = String(cfg.src || '').split(':');
      if (kind === 'if') scope.ifaces.add(+id);
      else if (kind === 'dev') allow(+id, [field]);
    } else if (type === 'traffic') scope.ifaces.add(+cfg.iface);
    else if (type === 'top') (cfg.ifaces || []).forEach((i) => scope.ifaces.add(+i));
    else if (type === 'cluster') allow(+cfg.device, FULL);
    else if (type === 'load') allow(+cfg.device, ['cpu', 'mem']);
    else if (type === 'status') (cfg.devices || []).forEach((d) => allow(+d, FULL));
  }
  return scope;
}

/** Menyaring satu objek router; null bila tidak boleh dilihat. */
export function filterDevice(scope, d) {
  if (scope.all) return d;
  const f = scope.devices.get(d.id);
  if (!f) return null;
  const out = { id: d.id, name: d.name, up: d.up, ts: d.ts };
  for (const k of ['cpu', 'mem', 'disk', 'temp']) if (f.has(k)) out[k] = d[k];
  if (f.has('info')) Object.assign(out, { uptime: d.uptime, version: d.version, model: d.model });
  return out;
}

export function filterAlarms(scope, alarms, ifacesOfDevice) {
  if (scope.all) return alarms;
  const out = [];
  for (const a of alarms) {
    if (a.iface) { if (scope.ifaces.has(a.iface)) out.push(a); continue; }
    const f = scope.devices.get(a.device);
    if (a.metric === 'down') {
      if (f) { out.push(a); continue; }
      // Jangan sebut nama router kepada orang yang hanya boleh melihat VLAN-nya.
      const mine = ifacesOfDevice(a.device).filter((i) => scope.ifaces.has(i.id)).map((i) => i.label);
      if (mine.length) out.push({ ...a, text: `${mine.join(', ')}: layanan tidak terpantau` });
    } else if (f && f.has(a.metric)) out.push(a);
  }
  return out;
}

export function canReadSeries(scope, key) {
  if (scope.all) return true;
  const [kind, id] = key.split(':');
  if (kind === 'if') return scope.ifaces.has(+id);
  const f = scope.devices.get(+id);
  return kind === 'load' && !!f && f.has('cpu') && f.has('mem');
}
