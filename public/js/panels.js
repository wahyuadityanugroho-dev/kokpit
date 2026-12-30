import { h, setText, bps, bpsText, pct, fmt, uptime, when } from './util.js';
import { live, isStale } from './live.js';
import { createGauge, niceScale } from './gauge.js';
import { createChart } from './chart.js';

const METRIC = { cpu: 'CPU', mem: 'Memori', disk: 'Disk', temp: 'Suhu' };
const DIR = { dl: 'Download', ul: 'Upload' };
const dev = (id) => live.devices.get(+id);
const ifc = (id) => live.ifaces.get(+id);
const lim = (m) => live.limits?.[m] || { warn: 80, crit: 95 };
const levelOf = (v, l) => (v == null ? '' : v >= l.crit ? 'crit' : v >= l.warn ? 'warn' : '');
const worst = (test) => { const l = live.alarms.filter(test).map((a) => a.level); return l.includes('crit') ? 'crit' : l.includes('warn') ? 'warn' : ''; };
const missing = (what) => h('p', { class: 'empty' }, `${what} tidak lagi dipantau. Perbarui konfigurasi widget.`);

function metricGauge(m) {
  const l = lim(m);
  const g = createGauge({ max: 100, warn: l.warn, crit: l.crit, caption: METRIC[m] });
  return { el: g.el, set(d) {
    const v = isStale(d) || d.up === false ? null : d[m];
    const level = levelOf(v, l);
    g.set(v, v == null ? '' : fmt(v), m === 'temp' ? '°C' : '%', level);
    return v == null ? 'off' : level;
  } };
}

/** Tiap jenis panel: name, size [lebar, tinggi], fields, title(cfg), make(cfg) -> { el, update() -> level, destroy } */
export const PANELS = {
  gauge: {
    name: 'Gauge', desc: 'CPU, memori, disk, suhu, atau bandwidth', size: [3, 4], fields: ['src'],
    title(cfg) {
      const [k, id, f] = (cfg.src || '').split(':');
      return k === 'dev' ? `${METRIC[f]} ${dev(id)?.name ?? ''}` : `${DIR[f] ?? ''} ${ifc(id)?.label ?? ''}`;
    },
    make(cfg) {
      const [k, id, f] = (cfg.src || '').split(':');
      if (k === 'dev') {
        const g = metricGauge(f);
        return { el: g.el, update: () => g.set(dev(id)) };
      }
      const cap = ifc(id)?.[f === 'dl' ? 'capDl' : 'capUl'];
      if (!cap) return { el: missing('Interface'), update: () => 'off' };
      const [div, unit] = cap >= 1e9 ? [1e9, 'Gbps'] : cap >= 1e6 ? [1e6, 'Mbps'] : [1e3, 'kbps'];
      const l = lim('traffic'), max = cap / div;
      const g = createGauge({ max, scale: niceScale(max), warn: (max * l.warn) / 100, crit: (max * l.crit) / 100, caption: `/ ${String(+max.toFixed(2)).replace(".", ",")} ${unit}` });
      return { el: g.el, update() {
        const i = ifc(id);
        const v = isStale(i) || i.link === false ? null : i[f];
        const [t, u] = bps(v);
        const level = v == null ? 'off' : levelOf((v / cap) * 100, l);
        g.set(v == null ? null : v / div, t, u, level);
        return level;
      } };
    },
  },
  cluster: {
    name: 'Ringkasan Perangkat', desc: 'CPU, memori, suhu, uptime, dan versi RouterOS', size: [6, 5], fields: ['device'],
    title: (cfg) => dev(cfg.device)?.name ?? 'Perangkat',
    make(cfg) {
      const cpu = metricGauge('cpu'), mem = metricGauge('mem');
      let third = null, thirdName = '';
      const right = h('div', { class: 'cluster-side' });
      const facts = { model: h('dd'), version: h('dd'), uptime: h('dd'), disk: h('dd') };
      const el = h('div', { class: 'cluster' },
        h('div', { class: 'cluster-dials' }, h('div', { class: 'cluster-side' }, mem.el), h('div', { class: 'cluster-main' }, cpu.el), right),
        h('dl', {}, [['Model', 'model'], ['RouterOS', 'version'], ['Uptime', 'uptime'], ['Disk', 'disk']].map(([t, k]) => h('div', {}, h('dt', {}, t), facts[k]))));
      return { el, update() {
        const d = dev(cfg.device);
        // Router tanpa sensor suhu memakai dial ketiga untuk disk.
        const want = d?.temp != null || (thirdName === 'temp' && d?.cpu == null) ? 'temp' : 'disk';
        if (want !== thirdName) { third = metricGauge(want); thirdName = want; right.replaceChildren(third.el); }
        const levels = [cpu.set(d), mem.set(d), third.set(d)];
        setText(facts.model, d?.model || '–'); setText(facts.version, d?.version || '–');
        setText(facts.uptime, d?.up ? uptime(d.uptime) : 'Offline'); setText(facts.disk, pct(d?.disk));
        return ['crit', 'warn'].find((l) => levels.includes(l)) || (levels[0] === 'off' ? 'off' : '');
      } };
    },
  },
  traffic: {
    name: 'Grafik Trafik', desc: 'Download dan upload per interface, real-time hingga 1 tahun', size: [6, 5], fields: ['iface', 'range'],
    title: (cfg) => ifc(cfg.iface)?.label ?? 'Interface',
    make(cfg) {
      if (!ifc(cfg.iface)) return { el: missing('Interface'), update: () => 'off' };
      const c = createChart({ key: `if:${cfg.iface}`, range: cfg.range });
      return { el: c.el, tools: c.picker, destroy: c.destroy, update() {
        const i = ifc(cfg.iface);
        const off = isStale(i) || !i.link;
        c.push(i?.ts, off ? null : i.dl, off ? null : i.ul);
        return worst((a) => a.iface === +cfg.iface) || (off ? 'off' : '');
      } };
    },
  },
  load: {
    name: 'Utilisasi CPU & Memori', desc: 'Histori beban perangkat', size: [6, 4], fields: ['device', 'range'],
    title: (cfg) => `${dev(cfg.device)?.name ?? ''} CPU & Memori`,
    make(cfg) {
      const c = createChart({ key: `load:${cfg.device}`, range: cfg.range, mode: 'pct', names: ['CPU', 'Memori'] });
      return { el: c.el, tools: c.picker, destroy: c.destroy, update() {
        const d = dev(cfg.device), off = isStale(d) || d.up === false;
        c.push(d?.ts, off ? null : d.cpu, off ? null : d.mem);
        return off ? 'off' : worst((a) => a.device === +cfg.device && ['cpu', 'mem'].includes(a.metric));
      } };
    },
  },
  status: {
    name: 'Status Perangkat', desc: 'Ketersediaan, uptime, dan beban CPU', size: [4, 4], fields: ['devices'],
    title: () => 'Status Perangkat',
    make(cfg) {
      const rows = (cfg.devices || []).map((id) => {
        const c = { state: h('td', { class: 'state' }), up: h('td'), cpu: h('td'), name: h('th', { scope: 'row' }) };
        return { id, c, tr: h('tr', {}, c.name, c.state, c.up, c.cpu) };
      });
      const el = h('div', { class: 'scroll' }, h('table', { class: 'list' },
        h('thead', {}, h('tr', {}, ['Perangkat', 'Status', 'Uptime', 'CPU'].map((t) => h('th', {}, t)))), h('tbody', {}, rows.map((r) => r.tr))));
      return { el, update() {
        let level = '';
        for (const { id, c, tr } of rows) {
          const d = dev(id), down = d?.up === false, off = !down && isStale(d);
          setText(c.name, d?.name ?? 'Perangkat dihapus');
          setText(c.state, down ? 'Offline' : off ? 'Menunggu' : 'Online');
          setText(c.up, down || off ? '–' : uptime(d.uptime)); setText(c.cpu, down || off ? '–' : pct(d.cpu));
          tr.dataset.level = down ? 'crit' : off ? 'off' : '';
          if (down) level = 'crit';
        }
        return level;
      } };
    },
  },
  top: {
    name: 'Top Bandwidth', desc: 'Interface dengan penggunaan bandwidth tertinggi', size: [4, 5], fields: ['ifaces'],
    title: () => 'Top Bandwidth',
    make(cfg) {
      const body = h('ol', { class: 'top' });
      const rows = new Map((cfg.ifaces || []).map((id) => {
        const r = { name: h('b'), dl: h('span'), ul: h('span'), a: h('i', { class: 'fill-a' }), b: h('i', { class: 'fill-b' }) };
        r.li = h('li', {}, r.name, h('span', { class: 'top-num' }, h('i', { class: 'key key-a', title: 'Download' }), r.dl, h('i', { class: 'key key-b', title: 'Upload' }), r.ul), h('div', { class: 'bars' }, h('div', {}, r.a), h('div', {}, r.b)));
        return [id, r];
      }));
      return { el: h('div', { class: 'scroll' }, body), update() {
        const list = [...rows.keys()].map(ifc).filter((i) => i && !isStale(i)).sort((a, b) => (b.dl + b.ul) - (a.dl + a.ul));
        const max = Math.max(1, ...list.map((i) => Math.max(i.dl, i.ul)));
        list.forEach((i, n) => {
          const r = rows.get(i.id);
          setText(r.name, i.label); setText(r.dl, i.link ? bpsText(i.dl) : 'Down'); setText(r.ul, i.link ? bpsText(i.ul) : 'Down');
          r.a.style.transform = `scaleX(${(i.dl || 0) / max})`; r.b.style.transform = `scaleX(${(i.ul || 0) / max})`;
          if (body.children[n] !== r.li) body.insertBefore(r.li, body.children[n] || null);
        });
        while (body.children.length > list.length) body.lastChild.remove();
        return list.length ? '' : 'off';
      } };
    },
  },
  alarms: {
    name: 'Alarm Aktif', desc: 'Gangguan yang sedang berlangsung', size: [4, 4], fields: [],
    title: () => 'Alarm Aktif',
    make() {
      const el = h('div', { class: 'scroll' });
      let last = null;
      return { el, update() {
        const key = JSON.stringify(live.alarms);
        if (key !== last) {
          last = key;
          el.replaceChildren(live.alarms.length ? h('ul', { class: 'alarm-list' }, live.alarms.map((a) => h('li', { 'data-level': a.level },
            h('strong', {}, a.level === 'crit' ? 'Critical' : 'Warning'), h('span', {}, a.text), h('time', {}, when(a.start)))))
            : h('p', { class: 'all-clear' }, 'Tidak ada alarm aktif'));
        }
        return worst(() => true);
      } };
    },
  },
  clock: {
    name: 'Jam', desc: 'Waktu dan tanggal lokal', size: [3, 2], fields: [],
    title: () => '',
    make() {
      const time = h('b'), date = h('span');
      return { el: h('div', { class: 'clock' }, time, date), update() {
        const d = new Date();
        setText(time, [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'));
        setText(date, d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
        return '';
      } };
    },
  },
};
