// Mesin alarm. Menyimpan alarm aktif di memori dan riwayatnya di database.

const NAMES = { cpu: 'utilisasi CPU', mem: 'utilisasi memori', disk: 'utilisasi disk', temp: 'suhu' };
const RANK = { warn: 1, crit: 2 };

export function createAlarms(db, thresholds, onChange) {
  const active = new Map();
  const pending = new Map();
  // Alarm yang masih terbuka saat aplikasi mati tidak diketahui kapan selesainya.
  db.run('UPDATE alarm_log SET end=start WHERE end IS NULL');

  function raise(key, level, info, now) {
    const old = active.get(key);
    if (old && old.level === level) {
      if (old.text !== info.text) old.text = info.text;
      return;
    }
    if (old) db.run('UPDATE alarm_log SET end=? WHERE id=?', now, old.id);
    const { lastInsertRowid } = db.run('INSERT INTO alarm_log (key, level, text, start) VALUES (?,?,?,?)', key, level, info.text, now);
    active.set(key, { ...info, id: Number(lastInsertRowid), key, level, start: now });
    onChange();
  }
  function clear(key, now) {
    pending.delete(key);
    const a = active.get(key);
    if (!a) return;
    active.delete(key);
    db.run('UPDATE alarm_log SET end=? WHERE id=?', now, a.id);
    onChange();
  }

  /** Naik setelah bertahan `hold` detik; turun setelah 3 poin di bawah batas. */
  function level(key, value, limit, info, now) {
    if (value == null) return clear(key, now);
    const cur = active.get(key)?.level;
    const over = (l) => value >= limit[l] - (cur && RANK[cur] >= RANK[l] ? 3 : 0);
    const want = over('crit') ? 'crit' : over('warn') ? 'warn' : null;
    if (!want) return clear(key, now);
    if (cur && RANK[want] <= RANK[cur]) {
      pending.delete(key);
      return raise(key, want, info, now);
    }
    const p = pending.get(key);
    if (!p || p.want !== want) pending.set(key, { want, since: now });
    if (now - pending.get(key).since >= thresholds().hold) {
      pending.delete(key);
      raise(key, want, info, now);
    }
  }

  const clearWhere = (test, now) => {
    for (const k of new Set([...active.keys(), ...pending.keys()])) if (test(k)) clear(k, now);
  };

  return {
    list: () => [...active.values()].sort((a, b) => RANK[b.level] - RANK[a.level] || b.start - a.start),
    deviceDown(d, now) {
      // Saat router mati, alarm lain dari router itu tidak lagi bermakna.
      clearWhere((k) => k.startsWith(`d${d.id}:`) && k !== `d${d.id}:down`, now);
      raise(`d${d.id}:down`, 'crit', { device: d.id, metric: 'down', text: `${d.name}: perangkat offline` }, now);
    },
    deviceUp: (d, now) => clear(`d${d.id}:down`, now),
    resources(d, now) {
      for (const m of Object.keys(NAMES)) {
        const v = d[m];
        level(`d${d.id}:${m}`, v, thresholds()[m],
          { device: d.id, metric: m, text: `${d.name}: ${NAMES[m]} ${v == null ? '' : Math.round(v)}${m === 'temp' ? '°C' : '%'}` }, now);
      }
    },
    iface(i, cfg, now) {
      const base = `d${i.dev}:i${i.id}`;
      if (!cfg.alarm) return clearWhere((k) => k.startsWith(`${base}:`), now);
      if (!i.link) {
        clear(`${base}:load`, now);
        return raise(`${base}:link`, 'crit', { iface: i.id, metric: 'link', text: `${i.label}: link down` }, now);
      }
      clear(`${base}:link`, now);
      if (i.dl == null) return;
      const pct = Math.max((i.dl / i.capDl) * 100, (i.ul / i.capUl) * 100);
      level(`${base}:load`, pct, thresholds().traffic,
        { iface: i.id, metric: 'load', text: `${i.label}: utilisasi bandwidth ${Math.round(pct)}%` }, now);
    },
    forgetDevice: (id, now) => clearWhere((k) => k.startsWith(`d${id}:`), now),
    forgetIface: (dev, id, now) => clearWhere((k) => k.startsWith(`d${dev}:i${id}:`), now),
  };
}
