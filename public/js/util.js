/** Membuat elemen. Teks selalu lewat textContent, jadi komentar interface dari router aman ditampilkan. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(9).filter((c) => c != null && c !== false));
  return el;
}
export function s(tag, props = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}
export const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };

const nf = [0, 1, 2].map((d) => new Intl.NumberFormat('id-ID', { maximumFractionDigits: d, minimumFractionDigits: d }));
export const fmt = (v, d = 0) => nf[d].format(v);
/** 84200000 -> ['84,2', 'Mbps'] */
export function bps(v) {
  if (v == null) return ['–', ''];
  const [div, unit] = v >= 1e9 ? [1e9, 'Gbps'] : v >= 1e6 ? [1e6, 'Mbps'] : v >= 1e3 ? [1e3, 'kbps'] : [1, 'bps'];
  const n = v / div;
  return [fmt(n, div === 1 || n >= 100 ? 0 : n >= 10 ? 1 : 2), unit];
}
export const bpsText = (v) => bps(v).join(' ').trim();
export const pct = (v) => (v == null ? '–' : `${fmt(v)}%`);
export function uptime(sec) {
  if (sec == null) return '–';
  const d = Math.floor(sec / 86400), hh = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} hari ${hh} jam` : hh ? `${hh} jam ${m} mnt` : `${m} mnt`;
}
export const when = (ts) => new Date(ts * 1000).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(/(\d\d)\.(\d\d)$/, '$1:$2');

const kioskToken = /^\/layar\/([\w-]+)/.exec(location.pathname)?.[1] || null;
export const isKiosk = !!kioskToken;
export const withKey = (path) => (kioskToken ? `${path}${path.includes('?') ? '&' : '?'}k=${kioskToken}` : path);

export async function api(path, method = 'GET', body) {
  let r;
  try {
    r = await fetch(withKey(`/api${path}`), { method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  } catch { throw Object.assign(new Error('Server tidak dapat dihubungi.'), { status: 0 }); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Permintaan gagal (${r.status})`), { status: r.status });
  return data;
}

export function toast(text, isError) {
  const el = h('div', { class: `toast${isError ? ' is-error' : ''}`, role: 'status' }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), isError ? 6000 : 2500);
}

/** Dialog berisi formulir. onSave melempar galat untuk tetap terbuka. */
export function dialog(title, body, { save = 'Simpan', onSave, wide } = {}) {
  const error = h('p', { class: 'form-error', role: 'alert' });
  const dlg = h('dialog', { class: wide ? 'is-wide' : '' },
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      const btn = dlg.querySelector('button.primary');
      if (btn) btn.disabled = true;
      try { await onSave?.(new FormData(e.target)); dlg.close(); } catch (err) { error.textContent = err.message; }
      if (btn) btn.disabled = false;
    } },
    h('h2', {}, title), body, error,
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dlg.close() }, onSave ? 'Batal' : 'Tutup'),
      onSave && h('button', { class: 'primary' }, save))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
export const confirmDialog = (title, text, yes, onYes) => dialog(title, h('p', {}, text), { save: yes, onSave: onYes });
export const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint && h('small', {}, hint));
export const select = (props, options, value) => h('select', props, options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)));
