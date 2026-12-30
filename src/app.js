import express from 'express';
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createAuth, hashPassword } from './auth.js';
import { createHistory } from './history.js';
import { createPoller } from './poller.js';
import { createApi } from './api.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function createApp({ dataDir, interval, timeout, adminPassword } = {}) {
  const db = openDb(dataDir ? join(dataDir, 'kokpit.db') : ':memory:');
  const noteFile = dataDir && join(dataDir, 'SANDI-AWAL.txt');
  if (!db.get('SELECT 1 FROM users')) {
    const password = adminPassword || randomBytes(9).toString('base64url');
    db.run("INSERT INTO users (username, password, role) VALUES ('admin', ?, 'admin')", hashPassword(password));
    if (noteFile && !adminPassword) {
      writeFileSync(noteFile, `Nama pengguna: admin\nKata sandi: ${password}\n\nBerkas ini terhapus sendiri setelah kata sandi diganti.\n`, { mode: 0o600 });
      console.log(`Akun admin dibuat. Kata sandi awal ada di ${noteFile}`);
    }
  }
  if (!db.get('SELECT 1 FROM dashboards')) db.run("INSERT INTO dashboards (name, panels) VALUES ('Utama', '[]')");

  const auth = createAuth(db);
  const history = createHistory(db);
  const poller = createPoller(db, history, { interval, timeout });
  const api = createApi({ db, auth, poller, history });
  api.onPasswordChange = () => { if (noteFile && existsSync(noteFile)) rmSync(noteFile); };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, api);
  const lib = (p) => express.static(join(ROOT, 'node_modules', p), { maxAge: '7d' });
  app.use('/vendor/uplot', lib('uplot/dist'));
  app.use('/vendor/gridstack', lib('gridstack/dist'));
  app.use('/vendor/hanken', lib('@fontsource-variable/hanken-grotesk'));
  app.use('/vendor/saira', lib('@fontsource-variable/saira'));
  app.use(express.static(join(ROOT, 'public'), { cacheControl: true, maxAge: 0 }));
  app.get('/layar/:token', (req, res) => res.sendFile(join(ROOT, 'public', 'index.html')));

  return { app, db, poller, history, close() { api.shutdown(); poller.stopAll(); db.close(); } };
}
