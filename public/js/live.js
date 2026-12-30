import { api, withKey } from './util.js';

const STALE_MS = 25_000;
const LOST_MS = 40_000;
export const live = { devices: new Map(), ifaces: new Map(), alarms: [], limits: null, lostSince: null };
const subs = new Map();
export function on(event, fn) {
  if (!subs.has(event)) subs.set(event, new Set());
  subs.get(event).add(fn);
  return () => subs.get(event).delete(fn);
}
const emit = (event, data) => [...(subs.get(event) || [])].forEach((fn) => fn(data));

let source = null, lastEvent = 0, retry = null;

function merge(map, list) {
  for (const x of list) {
    const old = map.get(x.id);
    // Umur data dihitung dari saat nilainya berubah di sini, supaya jam server dan layar tidak perlu sama.
    x.seen = old && old.ts === x.ts ? old.seen : Date.now();
    map.set(x.id, x);
  }
}
export const isStale = (x) => !x || !x.ts || Date.now() - x.seen > STALE_MS;

export function connect() {
  source?.close();
  clearTimeout(retry);
  lastEvent = Date.now();
  source = new EventSource(withKey('/api/stream'));
  const listen = (name, fn) => source.addEventListener(name, (e) => {
    lastEvent = Date.now();
    if (live.lostSince) { live.lostSince = null; emit('conn'); }
    fn(JSON.parse(e.data));
  });
  listen('state', (d) => {
    live.limits = d.limits;
    for (const [map, list] of [[live.devices, d.devices], [live.ifaces, d.ifaces]]) {
      const ids = new Set(list.map((x) => x.id));
      for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
      merge(map, list);
    }
    emit('tick');
  });
  listen('tick', (d) => { merge(live.devices, d.devices); merge(live.ifaces, d.ifaces); emit('tick', d); });
  listen('alarms', (d) => { live.alarms = d; emit('alarms'); });
  listen('config', () => emit('config'));
  listen('ping', () => {});
  listen('logout', () => { disconnect(); emit('logout'); });
  source.onerror = () => {
    if (!live.lostSince) { live.lostSince = Date.now(); emit('conn'); }
    // Balasan 502 dari proxy menutup EventSource untuk selamanya, jadi disambung ulang sendiri.
    if (source?.readyState === EventSource.CLOSED) {
      clearTimeout(retry);
      retry = setTimeout(async () => {
        try { await api('/me'); } catch (e) { if (e.status === 401) { disconnect(); emit('logout'); return; } }
        connect();
      }, 3000);
    }
  };
}
export function disconnect() { source?.close(); source = null; clearTimeout(retry); live.lostSince = null; }

setInterval(() => {
  if (source && Date.now() - lastEvent > LOST_MS) {
    if (!live.lostSince) { live.lostSince = lastEvent; emit('conn'); }
    const since = live.lostSince;
    connect();
    live.lostSince = since;
  }
  emit('second');
}, 1000);
