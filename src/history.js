// Penyimpanan riwayat bertingkat, seperti RRD pada MRTG.

const DAY = 86400;
export const KEEP = { raw: 2 * DAY, m5: 40 * DAY, h1: 400 * DAY, d1: 5 * 365 * DAY };
export const RANGES = {
  '15m': { span: 900, table: 'raw', step: 0 },
  '1h': { span: 3600, table: 'raw', step: 10 },
  '6h': { span: 6 * 3600, table: 'raw', step: 60 },
  day: { span: DAY, table: 'm5', step: 300 },
  week: { span: 7 * DAY, table: 'm5', step: 1800 },
  month: { span: 31 * DAY, table: 'h1', step: 7200 },
  year: { span: 366 * DAY, table: 'd1', step: DAY },
};
const GAP = 25; // detik tanpa data yang dianggap putus pada grafik live

export function createHistory(db, tz = -new Date().getTimezoneOffset() * 60) {
  const ids = new Map();
  const idOf = (key, create) => {
    if (ids.has(key)) return ids.get(key);
    if (create) db.run('INSERT OR IGNORE INTO series (key) VALUES (?)', key);
    const id = db.get('SELECT id FROM series WHERE key=?', key)?.id;
    if (id) ids.set(key, id);
    return id;
  };

  function roll(src, dst, step, from) {
    const isRaw = src === 'raw';
    const bucket = `((ts + ${tz}) / ${step}) * ${step} - ${tz}`;
    const w = isRaw ? '1' : 'n';
    db.run(`INSERT OR REPLACE INTO ${dst} (series, ts, a, b, amax, bmax, n)
      SELECT series, ${bucket} AS t, SUM(a*${w})/SUM(CASE WHEN a IS NOT NULL THEN ${w} END),
        SUM(b*${w})/SUM(CASE WHEN b IS NOT NULL THEN ${w} END),
        MAX(${isRaw ? 'a' : 'amax'}), MAX(${isRaw ? 'b' : 'bmax'}), SUM(${w})
      FROM ${src} WHERE ts >= ? GROUP BY series, t`, from);
  }
  const floor = (t, step) => Math.floor((t + tz) / step) * step - tz;

  return {
    write(key, ts, a, b) {
      db.run('INSERT OR REPLACE INTO raw VALUES (?,?,?,?)', idOf(key, true), ts, a, b);
    },
    /** Meringkas mulai dari bucket terakhir yang tersimpan, jadi aman setelah aplikasi mati. */
    rollup(now) {
      db.tx(() => {
        for (const [src, dst, step] of [['raw', 'm5', 300], ['m5', 'h1', 3600], ['h1', 'd1', DAY]]) {
          const last = db.get(`SELECT MAX(ts) AS t FROM ${dst}`).t;
          roll(src, dst, step, last == null ? 0 : Math.min(last, floor(now, step) - step));
        }
      });
    },
    prune(now) {
      for (const [t, keep] of Object.entries(KEEP)) {
        // Bucket yang terpotong tidak pernah diringkas ulang karena rollup hanya menyentuh bucket terbaru.
        db.run(`DELETE FROM ${t} WHERE ts < ?`, now - keep);
      }
      db.run('DELETE FROM alarm_log WHERE start < ? AND end IS NOT NULL', now - KEEP.h1);
    },
    forget(key) {
      const id = idOf(key);
      if (!id) return;
      for (const t of Object.keys(KEEP)) db.run(`DELETE FROM ${t} WHERE series=?`, id);
      db.run('DELETE FROM series WHERE id=?', id);
      ids.delete(key);
    },
    /** { t, a, b, stats } dengan null pada jeda tanpa data. */
    query(key, range, now) {
      const { span, table, step } = RANGES[range];
      const id = idOf(key) ?? -1;
      const max = table === 'raw' ? ['MAX(a)', 'MAX(b)'] : ['MAX(amax)', 'MAX(bmax)'];
      const t = [], a = [], b = [], amax = [], bmax = [];
      const push = (ts, r) => { t.push(ts); a.push(r?.a ?? null); b.push(r?.b ?? null); amax.push(r?.am ?? null); bmax.push(r?.bm ?? null); };
      if (!step) {
        let prev = null;
        for (const r of db.all('SELECT ts, a, b, a AS am, b AS bm FROM raw WHERE series=? AND ts>=? ORDER BY ts', id, now - span)) {
          if (prev && r.ts - prev > GAP) push(prev + 1);
          push(r.ts, r);
          prev = r.ts;
        }
      } else {
        const from = floor(now - span, step) + step;
        const rows = new Map(db.all(`SELECT ((ts + ${tz}) / ${step}) * ${step} - ${tz} AS t, AVG(a) AS a, AVG(b) AS b,
          ${max[0]} AS am, ${max[1]} AS bm FROM ${table} WHERE series=? AND ts>=? GROUP BY t`, id, from).map((r) => [r.t, r]));
        for (let ts = from; ts <= now; ts += step) push(ts, rows.get(ts));
      }
      return { range, span, from: now - span, to: now, t, a, b, stats: { a: stats(a, amax), b: stats(b, bmax) } };
    },
  };
}

function stats(avg, max) {
  const v = avg.filter((x) => x != null);
  if (!v.length) return { avg: null, max: null, p95: null };
  const s = [...v].sort((x, y) => x - y);
  return {
    avg: v.reduce((x, y) => x + y, 0) / v.length,
    max: max.reduce((m, x) => (x != null && x > m ? x : m), 0),
    p95: s[Math.max(0, Math.ceil(s.length * 0.95) - 1)],
  };
}
