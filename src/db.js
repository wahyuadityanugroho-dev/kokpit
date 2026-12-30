import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dashboards (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
  panels TEXT NOT NULL DEFAULT '[]', kiosk_token TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','noc','mitra')),
  dashboard_id INTEGER REFERENCES dashboards(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 161,
  version TEXT NOT NULL DEFAULT '2c', community TEXT NOT NULL DEFAULT '', v3 TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS interfaces (
  id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name TEXT NOT NULL, if_index INTEGER, type INTEGER, comment TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '', monitored INTEGER NOT NULL DEFAULT 0,
  side TEXT NOT NULL DEFAULT 'customer', cap_down REAL NOT NULL DEFAULT 100, cap_up REAL NOT NULL DEFAULT 100,
  alarm INTEGER NOT NULL DEFAULT 1, UNIQUE (device_id, name));
CREATE TABLE IF NOT EXISTS series (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS raw (series INTEGER, ts INTEGER, a REAL, b REAL, PRIMARY KEY (series, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS m5 (series INTEGER, ts INTEGER, a REAL, b REAL, amax REAL, bmax REAL, n INTEGER, PRIMARY KEY (series, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS h1 (series INTEGER, ts INTEGER, a REAL, b REAL, amax REAL, bmax REAL, n INTEGER, PRIMARY KEY (series, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS d1 (series INTEGER, ts INTEGER, a REAL, b REAL, amax REAL, bmax REAL, n INTEGER, PRIMARY KEY (series, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alarm_log (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER);
CREATE INDEX IF NOT EXISTS alarm_log_start ON alarm_log (start);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA);
  const cache = new Map();
  const st = (sql) => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };
  return {
    raw: db,
    all: (sql, ...p) => st(sql).all(...p),
    get: (sql, ...p) => st(sql).get(...p),
    run: (sql, ...p) => st(sql).run(...p),
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    close: () => db.close(),
  };
}

export const DEFAULTS = {
  cpu: { warn: 75, crit: 90 }, mem: { warn: 80, crit: 92 }, disk: { warn: 85, crit: 95 },
  temp: { warn: 65, crit: 75 }, traffic: { warn: 80, crit: 95 }, hold: 30,
};

export function getThresholds(db) {
  const row = db.get("SELECT value FROM settings WHERE key='thresholds'");
  return row ? { ...DEFAULTS, ...JSON.parse(row.value) } : DEFAULTS;
}

export function setThresholds(db, value) {
  db.run("INSERT INTO settings VALUES ('thresholds', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(value));
}
