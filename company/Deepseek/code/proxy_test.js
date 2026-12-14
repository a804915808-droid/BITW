const net = require('net');
const tls = require('tls');
const port = parseInt(process.argv[2] || '7899', 10);
const host = process.argv[3] || 'www.gstatic.com';
const path = process.argv[4] || '/generate_204';

const s = net.connect(port, '127.0.0.1', () => {
  s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
});
let buf = '';
s.setTimeout(25000, () => { console.log('TIMEOUT'); s.destroy(); process.exit(2); });
s.on('data', (d) => {
  buf += d.toString('latin1');
  if (!buf.includes('\r\n\r\n')) return;
  s.removeAllListeners('data');
  console.log('CONNECT:', buf.split('\r\n')[0]);
  if (!/ 200 /.test(buf.split('\r\n')[0])) { s.destroy(); process.exit(3); }
  const t = tls.connect({ socket: s, servername: host, rejectUnauthorized: false }, () => {
    t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\nUser-Agent: test\r\n\r\n`);
  });
  let r = '';
  t.on('data', (x) => (r += x.toString('latin1')));
  t.on('end', () => { console.log('HTTP:', r.split('\r\n')[0]); process.exit(0); });
  t.on('error', (e) => { console.log('TLS ERR', e.code); process.exit(4); });
});
s.on('error', (e) => { console.log('SOCK ERR', e.code); process.exit(5); });
