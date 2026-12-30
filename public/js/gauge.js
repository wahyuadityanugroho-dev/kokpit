import { s, setText } from './util.js';

const START = -135, SWEEP = 270, C = 100, R = 87;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const bootAt = performance.now();

const polar = (deg, r) => { const a = ((deg - 90) * Math.PI) / 180; return [C + r * Math.cos(a), C + r * Math.sin(a)]; };
const arc = (from, to, r) => {
  const [x1, y1] = polar(from, r), [x2, y2] = polar(to, r);
  return `M${x1} ${y1}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2} ${y2}`;
};
const FULL = arc(START, START + SWEEP, R);

// Bilah dan gradasi dipakai bersama oleh semua gauge, cukup dibuat sekali.
const BLADES = 60;
document.body.append(s('svg', { width: 0, height: 0, style: 'position:absolute', 'aria-hidden': 'true' }, s('defs', {},
  s('mask', { id: 'g-blades', maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 200, height: 200 },
    s('path', { d: FULL, fill: 'none', stroke: '#fff', 'stroke-width': 17, pathLength: BLADES * 3 - 1, 'stroke-dasharray': '2 1' })),
  s('linearGradient', { id: 'g-flow', gradientUnits: 'userSpaceOnUse', x1: 15, y1: 160, x2: 185, y2: 60 },
    s('stop', { offset: 0, 'stop-color': '#1c4fb8' }), s('stop', { offset: 0.55, 'stop-color': '#3a86ff' }), s('stop', { offset: 1, 'stop-color': '#7fd4ff' })))));

/** Skala bulat dengan 4 sampai 7 angka: 100 -> 20, 300 -> 50, 1000 -> 200. */
export function niceScale(max) {
  const p = 10 ** Math.floor(Math.log10(max));
  const step = [0.1, 0.2, 0.25, 0.5, 1, 2, 5].map((m) => m * p).find((x) => max / x <= 6.01);
  return { step, top: Math.ceil(max / step - 1e-9) * step };
}

/**
 * Gauge digital: bilah menyala mengikuti nilai, penunjuk di tepi, angka besar di tengah.
 * set(posisi, teks, satuan, level); posisi null = tidak ada data.
 */
export function createGauge({ max, warn, crit, scale, caption = '' }) {
  const { step, top } = scale || niceScale(max);
  const clamp = (v) => Math.min(top, Math.max(0, v)) / top;
  const angle = (v) => START + clamp(v) * SWEEP;
  const numerals = s('g', { class: 'numerals' });
  for (let i = 0, n = Math.round(top / step); i <= n; i++) {
    const [x, y] = polar(START + (i / n) * SWEEP, 65);
    const t = s('text', { x, y });
    t.textContent = String(+(i * step).toFixed(2)).replace('.', ',');
    numerals.append(t);
  }
  const zone = (from, to, cls) => (from < to ? [s('path', { d: arc(angle(from) + 0.8, angle(to), 98.6), class: `zone ${cls}` })] : []);
  const fill = s('path', { d: FULL, class: 'flow', pathLength: 100, 'stroke-dasharray': '100 100', 'stroke-dashoffset': 100 });
  const pointer = s('g', { class: 'pointer' }, s('path', { d: 'M98.2 1.5H101.8L100.9 27H99.1Z' }));
  const value = s('text', { x: C, y: 113, class: 'readout' });
  const unit = s('text', { x: C, y: 131, class: 'readout-unit' });
  const cap = s('text', { x: C, y: 164, class: 'dial-caption' });
  cap.textContent = caption;

  const el = s('svg', { viewBox: '0 0 200 174', class: 'gauge', role: 'img' },
    s('g', { mask: 'url(#g-blades)' }, s('path', { d: FULL, class: 'track' }), fill),
    ...zone(warn, Math.min(crit, top), 'zone-warn'), ...zone(crit, top, 'zone-crit'), numerals, pointer, value, unit, cap);

  const point = (v) => {
    pointer.style.transform = `rotate(${angle(v)}deg)`;
    fill.style.strokeDashoffset = 100 - clamp(v) * 100;
  };
  point(0);
  // Sapuan penuh satu kali saat halaman dibuka, seperti panel instrumen yang baru dinyalakan.
  let sweeping = !calm.matches && performance.now() - bootAt < 4000;
  let current = 0;
  if (sweeping) {
    requestAnimationFrame(() => requestAnimationFrame(() => point(top)));
    setTimeout(() => { sweeping = false; point(current); }, 900);
  }
  return {
    el,
    set(v, text, unitText, level) {
      current = v ?? 0;
      if (!sweeping) point(current);
      setText(value, v == null ? '--' : text);
      setText(unit, v == null ? 'No data' : unitText);
      el.dataset.level = v == null ? 'off' : level || '';
      el.setAttribute('aria-label', `${caption} ${v == null ? 'tidak ada data' : `${text} ${unitText}`}`);
    },
  };
}
