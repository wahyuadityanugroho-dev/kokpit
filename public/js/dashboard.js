import '/vendor/gridstack/gridstack-all.js';
import { h, api, toast, dialog, confirmDialog, field, select, setText } from './util.js';
import { live, on } from './live.js';
import { PANELS } from './panels.js';
import { RANGES } from './chart.js';

const { GridStack } = window;
const NARROW = 760;
const uid = () => Math.random().toString(16).slice(2, 10);

/** Menampilkan satu dashboard. edit() membuka mode susun. */
export function mountDashboard(root, dash, { onEditEnd } = {}) {
  const host = h('div', { class: 'grid-stack' });
  const empty = h('div', { class: 'blank', hidden: true });
  const wrap = h('div', { class: 'deck' }, host, empty);
  root.replaceChildren(wrap);
  let editing = false;
  const items = new Map(); // id -> { panel, el, plate, inst }

  const grid = GridStack.init({
    column: 12, margin: 5, cellHeight: 60, float: false, staticGrid: true, animate: false,
    draggable: { handle: '.plate-head' }, resizable: { handles: 'se,sw,e,s' },
  }, host);

  /** Tinggi baris dihitung supaya seluruh dashboard pas satu layar, tanpa menggulung. */
  function fit() {
    const rows = Math.max(1, ...[...items.values()].map(({ el }) => { const n = el.gridstackNode; return n ? n.y + n.h : 1; }));
    if (innerWidth <= NARROW) grid.cellHeight(68);
    else {
      const box = getComputedStyle(wrap);
      const free = wrap.clientHeight - parseFloat(box.paddingTop) - parseFloat(box.paddingBottom) - (editing ? bar.offsetHeight : 0);
      const min = document.fullscreenElement || document.body.classList.contains('kiosk') ? 24 : 46;
      grid.cellHeight(Math.max(min, Math.floor(free / (editing ? Math.max(rows + 2, 12) : rows))));
    }
  }

  function fill(item) {
    const { panel, el } = item;
    item.inst?.destroy?.();
    const def = PANELS[panel.type];
    const inst = (item.inst = def.make(panel.cfg));
    const title = h('h2');
    const plate = (item.plate = h('section', { class: `plate plate-${panel.type}` },
      h('div', { class: 'plate-head' }, title, inst.tools,
        h('span', { class: 'plate-edit' },
          h('button', { type: 'button', onclick: () => configure(panel, () => { fill(item); draw(); }) }, 'Konfigurasi'),
          h('button', { type: 'button', onclick: () => remove(panel.id) }, 'Hapus'))),
      h('div', { class: 'plate-body' }, inst.el)));
    item.title = title;
    el.querySelector('.grid-stack-item-content').replaceChildren(plate);
  }
  function add(panel) {
    const el = grid.addWidget({ id: panel.id, x: panel.x, y: panel.y, w: panel.w, h: panel.h, minW: narrow ? 1 : 2, minH: 2, autoPosition: panel.y == null });
    const item = { panel, el };
    items.set(panel.id, item);
    fill(item);
  }
  function remove(id) {
    const it = items.get(id);
    it.inst.destroy?.();
    grid.removeWidget(it.el);
    items.delete(id);
    showEmpty(); fit();
  }
  function draw() {
    for (const { panel, inst, plate, title } of items.values()) {
      const t = panel.cfg.title || PANELS[panel.type].title(panel.cfg);
      setText(title, t);
      plate.classList.toggle('no-title', !t);
      const level = inst.update() || '';
      if (plate.dataset.level !== level) plate.dataset.level = level;
    }
  }
  function showEmpty() {
    empty.hidden = items.size > 0;
    empty.replaceChildren(h('h2', {}, 'Dashboard belum memiliki widget'),
      h('p', {}, editing ? 'Tambahkan widget, lalu atur posisi dan ukurannya.' : onEditEnd ? 'Tambahkan widget untuk mulai memantau perangkat dan trafik.' : 'Hubungi administrator untuk konfigurasi dashboard.'),
      onEditEnd && h('button', { class: 'primary', onclick: () => { if (!editing) edit(); addDialog(); } }, 'Tambah Widget'));
  }

  let narrow = null;
  const load = (list) => {
    narrow = innerWidth <= NARROW;
    for (const id of [...items.keys()]) { items.get(id).inst.destroy?.(); items.delete(id); }
    grid.removeAll();
    grid.column(narrow ? 1 : 12, 'none');
    grid.batchUpdate();
    // Satu kolom di layar sempit: urut dari kiri atas, seperti membaca susunan aslinya.
    let y = 0;
    for (const p of [...list].sort((a, b) => a.y - b.y || a.x - b.x)) {
      add(structuredClone(narrow ? { ...p, x: 0, y, w: 1 } : p));
      y += p.h;
    }
    grid.batchUpdate(false);
    showEmpty(); fit(); draw();
  };
  load(dash.panels);

  function addDialog() {
    const d = dialog('Tambah Widget', h('div', { class: 'picker' }, Object.entries(PANELS).map(([type, p]) =>
      h('button', { type: 'button', onclick: () => {
        d.close();
        const panel = { id: uid(), type, w: p.size[0], h: p.size[1], cfg: {} };
        configure(panel, () => { add(panel); showEmpty(); fit(); draw(); items.get(panel.id).el.scrollIntoView({ block: 'nearest' }); });
      } }, h('b', {}, p.name), h('span', {}, p.desc)))));
  }

  const bar = h('div', { class: 'editbar', hidden: true },
    h('button', { class: 'primary', onclick: addDialog }, 'Tambah Widget'),
    h('span', {}, 'Seret judul widget untuk memindahkan. Tarik tepinya untuk mengubah ukuran.'),
    h('button', { onclick: () => { stopEdit(); load(dash.panels); } }, 'Batal'),
    h('button', { class: 'primary', onclick: save }, 'Simpan Layout'));
  wrap.prepend(bar);

  function edit() {
    if (innerWidth <= NARROW) return toast('Edit layout memerlukan layar dengan lebar minimal 760 px.', true);
    editing = true;
    bar.hidden = false; wrap.classList.add('is-editing');
    grid.setStatic(false);
    showEmpty(); fit();
  }
  function stopEdit() {
    editing = false;
    bar.hidden = true; wrap.classList.remove('is-editing');
    grid.setStatic(true);
    showEmpty(); fit();
  }
  async function save() {
    const list = [...items.values()].map(({ panel, el }) => { const n = el.gridstackNode; return { ...panel, x: n.x, y: n.y, w: n.w, h: n.h }; });
    try {
      await api(`/dashboards/${dash.id}`, 'PUT', { panels: list });
      dash.panels = list;
      stopEdit(); toast('Layout disimpan'); onEditEnd?.();
    } catch (e) { toast(e.message, true); }
  }

  const offs = [on('tick', draw), on('alarms', draw), on('second', draw)];
  const ro = new ResizeObserver(() => { if (!editing && narrow !== innerWidth <= NARROW) load(dash.panels); else fit(); });
  ro.observe(wrap);
  return {
    edit, isEditing: () => editing,
    destroy() { offs.forEach((f) => f()); ro.disconnect(); items.forEach((i) => i.inst.destroy?.()); grid.destroy(false); },
  };
}

/** Formulir isi panel; pilihan diambil dari router dan VLAN yang sedang dipantau. */
function configure(panel, done) {
  const def = PANELS[panel.type], cfg = panel.cfg;
  const devices = [...live.devices.values()].sort((a, b) => a.name.localeCompare(b.name));
  const ifaces = [...live.ifaces.values()].sort((a, b) => a.label.localeCompare(b.label));
  const devName = (i) => live.devices.get(i.dev)?.name ?? '';
  const group = (label, options) => h('optgroup', { label }, options.map(([v, t]) => h('option', { value: v, selected: v === cfg.src }, t)));
  const checks = (name, list, text) => {
    const boxes = list.map((x) => h('input', { type: 'checkbox', name, value: x.id, checked: (cfg[name] || []).includes(x.id) }));
    return h('fieldset', { class: 'checks' }, h('legend', {}, name === 'devices' ? 'Perangkat' : 'Interface'),
      h('button', { type: 'button', onclick: () => { const all = boxes.every((b) => b.checked); boxes.forEach((b) => { b.checked = !all; }); } }, 'Pilih semua'),
      h('div', {}, list.map((x, i) => h('label', {}, boxes[i], text(x)))));
  };
  const F = {
    src: () => field('Sumber data', h('select', { name: 'src', required: true },
      devices.map((d) => group(d.name, [['cpu', 'CPU'], ['mem', 'Memori'], ['disk', 'Disk'], ['temp', 'Suhu']].map(([m, t]) => [`dev:${d.id}:${m}`, `${t} ${d.name}`]))),
      ifaces.map((i) => group(`${i.label} (${devName(i)})`, [[`if:${i.id}:dl`, `Download ${i.label}`], [`if:${i.id}:ul`, `Upload ${i.label}`]])))),
    iface: () => field('Interface', select({ name: 'iface', required: true }, ifaces.map((i) => [i.id, `${i.label} (${devName(i)})`]), cfg.iface)),
    device: () => field('Perangkat', select({ name: 'device', required: true }, devices.map((d) => [d.id, d.name]), cfg.device)),
    range: () => field('Rentang waktu', select({ name: 'range' }, RANGES, cfg.range || '1h')),
    devices: () => checks('devices', devices, (d) => d.name),
    ifaces: () => checks('ifaces', ifaces, (i) => `${i.label} (${devName(i)})`),
  };
  const needs = def.fields.some((f) => ['iface', 'ifaces'].includes(f)) ? ifaces : def.fields.some((f) => ['device', 'devices', 'src'].includes(f)) ? devices : null;
  if (needs && !needs.length) {
    dialog(def.name, h('p', {}, needs === ifaces ? 'Belum ada interface yang dipantau. Aktifkan pemantauan interface melalui menu Perangkat.' : 'Belum ada perangkat terdaftar. Tambahkan melalui menu Perangkat.'));
    return;
  }
  dialog(def.name, [def.fields.map((f) => F[f]()), panel.type !== 'clock' && field('Judul', h('input', { name: 'title', value: cfg.title || '', maxlength: 80, placeholder: 'Otomatis' }))], {
    save: 'Terapkan',
    onSave(form) {
      const next = {};
      if (form.get('title')?.trim()) next.title = form.get('title').trim();
      for (const f of def.fields) {
        if (f === 'devices' || f === 'ifaces') {
          next[f] = form.getAll(f).map(Number);
          if (!next[f].length) throw new Error('Pilih minimal satu item.');
        } else next[f] = f === 'iface' || f === 'device' ? Number(form.get(f)) : form.get(f);
      }
      panel.cfg = next;
      done();
    },
  });
}

export function dashboardSettings(dash, reload) {
  const link = h('div', { class: 'kiosk-link' });
  const drawLink = () => {
    const url = dash.kiosk && `${location.origin}/layar/${dash.kiosk}`;
    link.replaceChildren(h('h3', {}, 'Display link'), h('p', {}, 'Akses read-only tanpa login untuk layar monitor. Siapa pun yang memiliki link ini dapat membuka dashboard.'),
      url ? h('input', { readonly: true, value: url, onfocus: (e) => e.target.select() }) : null,
      h('div', { class: 'row' },
        h('button', { type: 'button', onclick: () => set(true) }, url ? 'Buat Ulang Link' : 'Buat Link'), url && h('button', { type: 'button', onclick: () => set(false) }, 'Nonaktifkan')));
  };
  const set = async (enabled) => { try { dash.kiosk = (await api(`/dashboards/${dash.id}/kiosk`, 'POST', { enabled })).kiosk; drawLink(); } catch (e) { toast(e.message, true); } };
  drawLink();
  const d = dialog('Pengaturan Dashboard', [
    field('Nama', h('input', { name: 'name', value: dash.name, required: true, maxlength: 60 })), link,
    h('button', { type: 'button', class: 'danger', onclick: () => confirmDialog(`Hapus dashboard ${dash.name}?`, 'Layout dashboard akan dihapus permanen. Histori trafik tidak terpengaruh.', 'Hapus Dashboard', async () => { await api(`/dashboards/${dash.id}`, 'DELETE'); d.close(); reload(null); }) }, 'Hapus Dashboard'),
  ], { onSave: async (f) => { await api(`/dashboards/${dash.id}`, 'PUT', { name: f.get('name') }); reload(dash.id); } });
}
