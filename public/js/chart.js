import uPlot from '/vendor/uplot/uPlot.esm.js';
import { h, api, bps, bpsText, fmt, setText } from './util.js';

export const RANGES = [['15m', '15 menit terakhir'], ['1h', '1 jam terakhir'], ['6h', '6 jam terakhir'], ['day', '24 jam terakhir'], ['week', '7 hari terakhir'], ['month', '30 hari terakhir'], ['year', '1 tahun terakhir']];
const REFRESH = { '15m': 0, '1h': 15, '6h': 60, day: 60, week: 300, month: 900, year: 3600 };
// Penghalusan hanya untuk gambar: tooltip dan statistik tetap memakai data asli.
// Angkanya jumlah titik tetangga di tiap sisi, kecil pada rentang panjang supaya pola harian tidak rata.
const SOFT = { '15m': 3, '1h': 5, '6h': 4, day: 4, week: 2, month: 1, year: 1 };
export function smooth(list, r) {
  const w = Array.from({ length: r + 1 }, (_, i) => Math.exp(-(i * i) / (2 * (r / 2) ** 2)));
  return list.map((v, i) => {
    if (v == null) return null;
    let sum = v, total = 1;
    for (const dir of [-1, 1]) {
      for (let k = 1; k <= r && list[i + dir * k] != null; k++) { sum += list[i + dir * k] * w[k]; total += w[k]; } // berhenti di jeda
    }
    return sum / total;
  });
}
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const two = (n) => String(n).padStart(2, '0');
const DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

/** Tengah malam waktu lokal, dijarangkan supaya labelnya muat. */
function midnights(from, to, room) {
  const every = Math.max(1, Math.ceil((to - from) / 86400 / Math.max(2, room)));
  const d = new Date(from * 1000);
  d.setHours(24, 0, 0, 0);
  const out = [];
  for (; d / 1000 <= to; d.setDate(d.getDate() + every)) out.push(d / 1000);
  return out;
}

function timeLabel(ts, range, full) {
  const d = new Date(ts * 1000);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (full) return range === 'year' ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${clock}`;
  if (range === 'week') return `${DAYS[d.getDay()]} ${d.getDate()}`;
  if (range === 'month') return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  if (range === 'year') return MONTHS[d.getMonth()];
  return clock;
}

/** Grafik dua deret. mode 'bps' untuk trafik, 'pct' untuk CPU dan RAM. */
export function createChart({ key, range = '1h', mode = 'bps', names = ['Download', 'Upload'], pickRange = true, onRange }) {
  const format = mode === 'bps' ? bpsText : (v) => (v == null ? '–' : `${fmt(v)}%`);
  const holder = h('div', { class: 'plot' });
  const tip = h('div', { class: 'tip', hidden: true });
  const note = h('p', { class: 'plot-note', hidden: true });
  const cells = [0, 1].map(() => ({ now: h('td', { class: 'now' }), avg: h('td'), max: h('td'), p95: h('td') }));
  const table = h('table', { class: 'stats' },
    h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, 'Saat ini'), h('th', {}, 'Rata-rata'), h('th', {}, 'Maksimum'), h('th', { title: 'Persentil ke-95: 95% sampel berada di bawah nilai ini' }, '95th'))),
    h('tbody', {}, cells.map((c, i) => h('tr', {}, h('th', { scope: 'row' }, h('i', { class: `key key-${i ? 'b' : 'a'}` }), names[i]), c.now, c.avg, c.max, c.p95))));
  const picker = pickRange && h('select', { class: 'range', 'aria-label': 'Rentang waktu', onchange: (e) => { range = e.target.value; onRange?.(range); load(); } },
    RANGES.map(([v, t]) => h('option', { value: v, selected: v === range }, t)));
  holder.append(tip, note);
  const el = h('div', { class: 'chart' }, table, holder);

  let plot = null, data = null, timer = null, dead = false, seq = 0;
  const colorA = css('--in'), colorB = css('--out'), grid = css('--grid'), ink = css('--ink-dim');
  const drawn = () => [data.t, smooth(data.a, SOFT[range]), smooth(data.b, SOFT[range])];
  const shade = (color, alpha) => (u) => {
    const g = u.ctx.createLinearGradient(0, u.bbox.top, 0, u.bbox.top + u.bbox.height);
    g.addColorStop(0, color + alpha); g.addColorStop(1, `${color}00`);
    return g;
  };
  /** Titik pada nilai terakhir, supaya ujung grafik mudah ditemukan dari jauh. */
  function lastDot(u) {
    for (const [i, color] of [[1, colorA], [2, colorB]]) {
      const n = u.data[i].findLastIndex((v) => v != null);
      if (n < 0 || u.data[0].at(-1) - u.data[0][n] > data.span / 20) continue;
      const x = u.valToPos(u.data[0][n], 'x', true), y = u.valToPos(u.data[i][n], 'y', true), k = devicePixelRatio;
      u.ctx.save();
      u.ctx.fillStyle = `${color}40`; u.ctx.beginPath(); u.ctx.arc(x, y, 7 * k, 0, 7); u.ctx.fill();
      u.ctx.fillStyle = color; u.ctx.beginPath(); u.ctx.arc(x, y, 3 * k, 0, 7); u.ctx.fill();
      u.ctx.restore();
    }
  }
  const px = () => parseFloat(getComputedStyle(document.documentElement).fontSize);

  function build() {
    plot?.destroy();
    const w = holder.clientWidth, hh = holder.clientHeight;
    if (w < 40 || hh < 40) { plot = null; return; }
    const f = Math.max(11, px() * 0.86), font = `500 ${f}px 'Hanken Grotesk Variable'`;
    const axis = { stroke: ink, font, grid: { stroke: grid, width: 1 }, ticks: { show: false } };
    plot = new uPlot({
      width: w, height: hh, legend: { show: false }, padding: [f * 0.8, f * 1.1, 0, 0],
      cursor: { y: false, drag: { x: false, y: false }, points: { size: 8 } },
      scales: {
        x: { time: true, range: () => [data.from, data.to] },
        y: { range: (u, min, max) => (mode === 'pct' ? [0, 100] : [0, Math.max(1000, (max || 0) * 1.12)]) },
      },
      axes: [
        { ...axis, grid: { show: false }, size: f * 1.9, gap: 4, space: f * 6, ...(range === 'week' || range === 'month' ? { splits: (u) => midnights(data.from, data.to, u.bbox.width / devicePixelRatio / (f * 6)) } : {}), values: (u, v) => v.map((t) => timeLabel(t, range)) },
        { ...axis, size: f * 5, gap: 8, space: f * 2.7, values: (u, v) => v.map((x) => (mode === 'pct' ? `${x}%` : x === 0 ? '0' : bps(x).join(' ').replace(/,0+ /, ' '))) },
      ],
      series: [{}, { stroke: colorA, fill: shade(colorA, '59'), width: 2, paths: uPlot.paths.spline(), points: { show: false } }, { stroke: colorB, fill: shade(colorB, '30'), width: 2, paths: uPlot.paths.spline(), points: { show: false } }],
      hooks: { setCursor: [hover], draw: [lastDot] },
    }, drawn(), holder);
  }
  function hover(u) {
    const i = u.cursor.idx;
    if (i == null || u.cursor.left < 0 || (data.a[i] == null && data.b[i] == null)) { tip.hidden = true; return; }
    tip.replaceChildren(h('b', {}, timeLabel(data.t[i], range, true)),
      h('span', {}, h('i', { class: 'key key-a' }), `${names[0]} ${format(data.a[i])}`), h('span', {}, h('i', { class: 'key key-b' }), `${names[1]} ${format(data.b[i])}`));
    tip.hidden = false;
    const x = u.bbox.left / devicePixelRatio + u.cursor.left;
    tip.style.left = `${x > holder.clientWidth / 2 ? x - tip.offsetWidth - 12 : x + 12}px`;
  }
  function showStats() {
    ['a', 'b'].forEach((k, i) => { for (const m of ['avg', 'max', 'p95']) setText(cells[i][m], format(data.stats[k][m])); });
  }
  async function load() {
    clearTimeout(timer);
    const mine = ++seq;
    try {
      const d = await api(`/history?key=${key}&range=${range}`);
      if (dead || mine !== seq) return;
      const rebuild = !plot || !data || data.range !== d.range;
      data = d;
      note.hidden = d.a.some((x) => x != null);
      note.textContent = 'Belum ada data pada rentang waktu ini';
      showStats();
      if (rebuild) build(); else plot.setData(drawn());
    } catch (e) {
      if (dead || mine !== seq) return;
      if (!data) { note.hidden = false; note.textContent = e.message; }
      timer = setTimeout(load, 10_000);
      return;
    }
    if (REFRESH[range]) timer = setTimeout(load, REFRESH[range] * 1000);
    else timer = setTimeout(load, 60_000); // menyegarkan statistik; titik baru masuk lewat push()
  }
  let frame = 0;
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { if (data && !dead) build(); });
  });
  ro.observe(holder);
  document.fonts.ready.then(() => { if (!dead) load(); });

  return {
    el, picker,
    /** Titik terbaru dari siaran langsung. */
    push(ts, a, b) {
      setText(cells[0].now, format(a));
      setText(cells[1].now, format(b));
      if (!data || range !== '15m' || !ts || a == null || ts <= (data.t.at(-1) ?? 0)) return;
      if (data.t.length && ts - data.t.at(-1) > 25) { data.t.push(data.t.at(-1) + 1); data.a.push(null); data.b.push(null); }
      data.t.push(ts); data.a.push(a); data.b.push(b);
      data.to = ts; data.from = ts - data.span;
      while (data.t[0] < data.from) { data.t.shift(); data.a.shift(); data.b.shift(); }
      note.hidden = true;
      if (plot) plot.setData(drawn()); else build();
    },
    destroy() { dead = true; clearTimeout(timer); ro.disconnect(); plot?.destroy(); },
  };
}
