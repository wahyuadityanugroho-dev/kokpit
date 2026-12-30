import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 3090;
const host = process.env.HOST || '127.0.0.1';
const kokpit = createApp({ dataDir: process.env.DATA_DIR || join(here, 'data') });

const server = kokpit.app.listen(port, host, (err) => {
  if (err) { console.error(`Tidak bisa membuka port ${port}: ${err.message}`); process.exit(1); }
  console.log(`Kokpit berjalan di http://${host}:${port}`);
  kokpit.poller.startAll();
});

function stop() {
  kokpit.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
