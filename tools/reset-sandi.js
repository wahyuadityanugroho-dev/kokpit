// Pakai: npm run reset-sandi -- <nama-pengguna>
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { hashPassword } from '../src/auth.js';

const name = process.argv[2] || 'admin';
const db = openDb(join(process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'kokpit.db'));
const user = db.get('SELECT id FROM users WHERE username=?', name);
if (!user) { console.error(`Pengguna "${name}" tidak ada.`); process.exit(1); }
const password = randomBytes(9).toString('base64url');
db.run('UPDATE users SET password=? WHERE id=?', hashPassword(password), user.id);
db.run('DELETE FROM sessions WHERE user_id=?', user.id);
console.log(`Kata sandi baru untuk ${name}: ${password}`);
