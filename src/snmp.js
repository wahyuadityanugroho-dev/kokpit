import snmp from 'net-snmp';

const O = {
  descr: '1.3.6.1.2.1.1.1.0', uptime: '1.3.6.1.2.1.1.3.0', name: '1.3.6.1.2.1.1.5.0',
  rosVersion: '1.3.6.1.4.1.14988.1.1.4.4.0',
  oldTemp: '1.3.6.1.4.1.14988.1.1.3.10.0', oldCpuTemp: '1.3.6.1.4.1.14988.1.1.3.11.0',
  cpu: '1.3.6.1.2.1.25.3.3.1.2', storage: '1.3.6.1.2.1.25.2.3.1', gauge: '1.3.6.1.4.1.14988.1.1.3.100.1',
  ifType: '1.3.6.1.2.1.2.2.1.3', ifOper: '1.3.6.1.2.1.2.2.1.8',
  ifName: '1.3.6.1.2.1.31.1.1.1.1', ifIn: '1.3.6.1.2.1.31.1.1.1.6', ifOut: '1.3.6.1.2.1.31.1.1.1.10',
  ifSpeed: '1.3.6.1.2.1.31.1.1.1.15', ifAlias: '1.3.6.1.2.1.31.1.1.1.18',
};
const RAM = '1.3.6.1.2.1.25.2.1.2';
const DISK = '1.3.6.1.2.1.25.2.1.4';

const text = (v) => (v == null ? '' : v.toString()).replace(/\0/g, '').trim();
const num = (v) => (v == null ? null : Number(v));
const big = (v) => {
  if (v == null) return null;
  if (Buffer.isBuffer(v)) return v.length ? BigInt('0x' + v.toString('hex')) : 0n;
  return BigInt(v);
};
// Ukuran storage bertipe Integer32, jadi nilai besar bisa terbaca negatif.
const unsigned = (n) => (n < 0 ? n + 2 ** 32 : n);

export function openSession(dev, timeout = 2000) {
  const opt = { port: dev.port, timeout, retries: 1, transport: dev.host.includes(':') ? 'udp6' : 'udp4', version: snmp.Version2c };
  let s;
  if (dev.version === '3') {
    const v = typeof dev.v3 === 'string' ? JSON.parse(dev.v3) : dev.v3;
    const user = { name: v.user || '', level: snmp.SecurityLevel.noAuthNoPriv };
    if (v.authKey) {
      Object.assign(user, { level: snmp.SecurityLevel.authNoPriv, authProtocol: snmp.AuthProtocols[v.auth || 'sha'], authKey: v.authKey });
      if (v.privKey) Object.assign(user, { level: snmp.SecurityLevel.authPriv, privProtocol: snmp.PrivProtocols[v.priv || 'aes'], privKey: v.privKey });
    }
    s = snmp.createV3Session(dev.host, user, { ...opt, version: snmp.Version3 });
  } else s = snmp.createSession(dev.host, dev.community, opt);
  s.on('error', () => {}); // galat soket muncul juga di callback permintaan
  return s;
}

/** Map oid -> nilai. OID yang tidak dikenal router tidak ikut. */
async function get(session, oids) {
  const out = new Map();
  for (let i = 0; i < oids.length; i += 24) {
    const part = oids.slice(i, i + 24);
    const vbs = await new Promise((ok, no) => session.get(part, (e, v) => (e ? no(e) : ok(v))));
    for (const vb of vbs) if (!snmp.isVarbindError(vb)) out.set(vb.oid, vb.value);
  }
  return out;
}

/** Map sisa indeks -> nilai untuk seluruh cabang. */
function walk(session, base) {
  return new Promise((ok, no) => {
    const out = new Map();
    session.subtree(base, 20, (vbs) => {
      for (const vb of vbs) if (!snmp.isVarbindError(vb)) out.set(vb.oid.slice(base.length + 1), vb.value);
    }, (e) => (e ? no(e) : ok(out)));
  });
}

const optional = async (p) => { try { return await p; } catch { return new Map(); } };

export async function readInfo(session) {
  const r = await get(session, [O.descr, O.name]);
  const v = await optional(get(session, [O.rosVersion]));
  return {
    model: text(r.get(O.descr)).replace(/^RouterOS\s*/i, ''),
    name: text(r.get(O.name)),
    version: text(v.get(O.rosVersion)),
  };
}

export async function listInterfaces(session) {
  const names = await walk(session, O.ifName);
  const types = await walk(session, O.ifType);
  const alias = await optional(walk(session, O.ifAlias));
  const speed = await optional(walk(session, O.ifSpeed));
  return [...names]
    .map(([i, n]) => ({ index: +i, name: text(n), type: num(types.get(i)), comment: text(alias.get(i)), speed: num(speed.get(i)) || 0 }))
    .filter((i) => i.name && !i.name.startsWith('<')); // sesi PPP dinamis tidak ikut
}

export async function readTraffic(session, indexes) {
  const oids = [O.uptime];
  for (const i of indexes) oids.push(`${O.ifOper}.${i}`, `${O.ifIn}.${i}`, `${O.ifOut}.${i}`);
  const r = await get(session, oids);
  const ifaces = new Map();
  for (const i of indexes) {
    const rx = big(r.get(`${O.ifIn}.${i}`));
    if (rx == null) continue;
    ifaces.set(i, { rx, tx: big(r.get(`${O.ifOut}.${i}`)) ?? 0n, link: num(r.get(`${O.ifOper}.${i}`)) === 1 });
  }
  return { uptime: Math.floor(num(r.get(O.uptime)) / 100), ifaces };
}

export async function readResources(session) {
  const cores = [...(await walk(session, O.cpu)).values()].map(Number);
  const st = await optional(walk(session, O.storage));
  const usage = (type, name) => {
    let best = null;
    for (const [k, v] of st) {
      if (!k.startsWith('2.')) continue;
      const i = k.slice(2);
      if (text(v) !== type && text(st.get(`3.${i}`)).toLowerCase() !== name) continue;
      const size = unsigned(num(st.get(`5.${i}`)) || 0);
      const used = unsigned(num(st.get(`6.${i}`)) || 0);
      if (size && (!best || size > best.size)) best = { size, used };
    }
    return best ? (best.used / best.size) * 100 : null;
  };
  return {
    cpu: cores.length ? cores.reduce((a, b) => a + b, 0) / cores.length : null,
    mem: usage(RAM, 'main memory'),
    disk: usage(DISK, 'system disk'),
    temp: await readTemp(session),
  };
}

async function readTemp(session) {
  const g = await optional(walk(session, O.gauge));
  const temps = [];
  for (const [k, v] of g) {
    if (!k.startsWith('4.') || num(v) !== 1) continue;
    const i = k.slice(2);
    temps.push({ name: text(g.get(`2.${i}`)).toLowerCase(), value: num(g.get(`3.${i}`)) });
  }
  if (temps.length) return (temps.find((t) => t.name.includes('cpu')) || temps[0]).value;
  const old = await optional(get(session, [O.oldCpuTemp, O.oldTemp]));
  const t = num(old.get(O.oldCpuTemp)) || num(old.get(O.oldTemp));
  return t ? t / 10 : null;
}
