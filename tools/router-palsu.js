// Router MikroTik tiruan: agen SNMP sungguhan dengan OID yang sama, untuk uji dan demo.
import snmp from 'net-snmp';

const T = snmp.ObjectType;
const buf64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };

export function fakeRouter({ port, community = 'public', name = 'Router', model = 'RB5009UG+S+', ifaces, cpu = [10, 20], mem = 40, disk = 30, temp = 45 }) {
  const agent = snmp.createAgent({ port, address: '127.0.0.1', disableAuthorization: false }, () => {});
  agent.getAuthorizer().addCommunity(community);
  const mib = agent.getMib();
  const scalar = (n, oid, type, v) => {
    agent.registerProvider({ name: n, type: snmp.MibProviderType.Scalar, oid, scalarType: type, maxAccess: snmp.MaxAccess['read-only'] });
    mib.setScalarValue(n, v);
  };
  const table = (n, oid, cols) => agent.registerProvider({
    name: n, type: snmp.MibProviderType.Table, oid, maxAccess: snmp.MaxAccess['not-accessible'],
    tableColumns: cols.map(([number, type]) => ({ number, name: `${n}${number}`, type, maxAccess: snmp.MaxAccess['read-only'] })),
    tableIndex: [{ columnName: `${n}Index`, type: T.Integer }].map((x) => ({ ...x, columnName: `${n}${cols[0][0]}` })),
  });

  let boot = Date.now();
  scalar('descr', '1.3.6.1.2.1.1.1', T.OctetString, `RouterOS ${model}`);
  scalar('uptime', '1.3.6.1.2.1.1.3', T.TimeTicks, 0);
  scalar('sysname', '1.3.6.1.2.1.1.5', T.OctetString, name);
  scalar('ros', '1.3.6.1.4.1.14988.1.1.4.4', T.OctetString, '7.20.6');
  table('ift', '1.3.6.1.2.1.2.2.1', [[1, T.Integer], [3, T.Integer], [8, T.Integer]]);
  table('ifx', '1.3.6.1.2.1.31.1.1.1', [[99, T.Integer], [1, T.OctetString], [6, T.Counter64], [10, T.Counter64], [15, T.Gauge], [18, T.OctetString]]);
  table('cpu', '1.3.6.1.2.1.25.3.3.1', [[99, T.Integer], [2, T.Integer]]);
  table('sto', '1.3.6.1.2.1.25.2.3.1', [[1, T.Integer], [2, T.OID], [3, T.OctetString], [4, T.Integer], [5, T.Integer], [6, T.Integer]]);
  table('hlt', '1.3.6.1.4.1.14988.1.1.3.100.1', [[1, T.Integer], [2, T.OctetString], [3, T.Integer], [4, T.Integer]]);

  const add = (i) => {
    mib.addTableRow('ift', [i.index, i.type ?? 135, i.up === false ? 2 : 1]);
    mib.addTableRow('ifx', [i.index, i.name, buf64(i.rx ?? 0), buf64(i.tx ?? 0), i.speed ?? 0, i.comment ?? '']);
  };
  ifaces.forEach(add);
  cpu.forEach((v, i) => mib.addTableRow('cpu', [i + 1, v]));
  mib.addTableRow('sto', [65536, '1.3.6.1.2.1.25.2.1.2', 'main memory', 1024, 1000000, mem * 10000]);
  mib.addTableRow('sto', [131072, '1.3.6.1.2.1.25.2.1.4', 'system disk', 1024, 100000, disk * 1000]);
  mib.addTableRow('hlt', [14, 'cpu-temperature', temp, 1]);

  const tick = setInterval(() => mib.setScalarValue('uptime', Math.floor((Date.now() - boot) / 10)), 200);
  return {
    counters: (index, rx, tx) => { mib.setTableSingleCell('ifx', 6, [index], buf64(rx)); mib.setTableSingleCell('ifx', 10, [index], buf64(tx)); },
    link: (index, up) => mib.setTableSingleCell('ift', 8, [index], up ? 1 : 2),
    cpu: (v) => cpu.forEach((_, i) => mib.setTableSingleCell('cpu', 2, [i + 1], Math.round(Array.isArray(v) ? v[i] : v))),
    mem: (v) => mib.setTableSingleCell('sto', 6, [65536], Math.round(v * 10000)),
    temp: (v) => mib.setTableSingleCell('hlt', 3, [14], Math.round(v)),
    reboot: () => { boot = Date.now(); mib.setScalarValue('uptime', 0); },
    renumber(from, to) {
      const i = ifaces.find((x) => x.index === from);
      mib.deleteTableRow('ift', [from]); mib.deleteTableRow('ifx', [from]);
      add({ ...i, ...to });
    },
    close: () => { clearInterval(tick); agent.close(); },
  };
}
