import { randomBytes, scryptSync, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60_000;
const sha = (t) => createHash('sha256').update(t).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const got = await scryptAsync(password, Buffer.from(salt, 'hex'), 32);
  return timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

const DUMMY = hashPassword('tidak-dipakai');

export function createAuth(db) {
  const fails = new Map();

  function cookie(req) {
    const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '');
    return m && m[1];
  }

  return {
    /** Mengembalikan token sesi, atau melempar galat dengan .status. */
    async login(username, password, ip) {
      const key = `${ip}|${String(username).toLowerCase()}`;
      const f = fails.get(key);
      if (f && f.n >= MAX_FAILS && Date.now() - f.t < LOCK_MS) {
        throw Object.assign(new Error('Terlalu banyak percobaan masuk. Coba lagi dalam 10 menit.'), { status: 429 });
      }
      const user = db.get('SELECT * FROM users WHERE username=?', String(username));
      const ok = await verifyPassword(String(password), user ? user.password : DUMMY);
      if (!user || !ok) {
        const n = f && Date.now() - f.t < LOCK_MS ? f.n + 1 : 1;
        if (fails.size > 5000) fails.clear();
        fails.set(key, { n, t: Date.now() });
        throw Object.assign(new Error('Username atau password salah.'), { status: 401 });
      }
      fails.delete(key);
      const token = randomBytes(32).toString('hex');
      db.run('DELETE FROM sessions WHERE expires < ?', now());
      db.run('INSERT INTO sessions VALUES (?,?,?)', sha(token), user.id, now() + SESSION_DAYS * 86400);
      return token;
    },
    logout(req) {
      const t = cookie(req);
      if (t) db.run('DELETE FROM sessions WHERE token_hash=?', sha(t));
    },
    /** Siapa yang meminta: { role, dashboardId, ... } atau null. Link layar memakai ?k=token. */
    identify(req) {
      const k = req.query?.k;
      if (typeof k === 'string' && k) {
        const d = db.get('SELECT id FROM dashboards WHERE kiosk_token=?', k);
        return d ? { role: 'layar', name: 'Layar', dashboardId: d.id } : null;
      }
      const t = cookie(req);
      if (!t) return null;
      const u = db.get(`SELECT u.id, u.username, u.role, u.dashboard_id, s.expires FROM sessions s
        JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>?`, sha(t), now());
      if (!u) return null;
      if (u.expires - now() < (SESSION_DAYS - 1) * 86400) {
        db.run('UPDATE sessions SET expires=? WHERE token_hash=?', now() + SESSION_DAYS * 86400, sha(t));
      }
      return { id: u.id, role: u.role, name: u.username, dashboardId: u.role === 'mitra' ? u.dashboard_id : null };
    },
    cookieHeader(token, secure) {
      return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_DAYS * 86400 : 0}${secure ? '; Secure' : ''}`;
    },
  };
}
