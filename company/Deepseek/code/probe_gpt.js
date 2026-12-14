// Diagnose ChatGPT reachability through local HTTP proxy (CONNECT tunnel).
const net = require('net');
const tls = require('tls');

const PROXY_PORT = parseInt(process.argv[2] || '7890', 10);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const targets = [
  ['ipinfo.io', '/json'],
  ['chatgpt.com', '/'],
  ['auth.openai.com', '/'],
  ['api.openai.com', '/v1/models'],
  ['ab.chatgpt.com', '/health'],
];

function probe(host, path) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect(PROXY_PORT, '127.0.0.1', () => {
      s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
    });
    let buf = '';
    const done = (msg) => { try { s.destroy(); } catch {} console.log(msg); resolve(); };
    s.setTimeout(25000, () => done(`${host.padEnd(20)} PROXY TIMEOUT`));
    s.on('error', (e) => done(`${host.padEnd(20)} PROXY ERR ${e.code}`));
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      const status = buf.split('\r\n')[0].trim();
      if (!/ 200 /.test(status)) return done(`${host.padEnd(20)} CONNECT ${status}`);
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: ${UA}\r\nAccept: */*\r\nAccept-Language: en-US,en;q=0.9\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(25000, () => done(`${host.padEnd(20)} TLS READ TIMEOUT len=${r.length} (${Date.now() - t0}ms)`));
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('error', (e) => done(`${host.padEnd(20)} TLS ERR ${e.code || e.message}`));
      t.on('end', () => {
        const head = r.split('\r\n\r\n')[0];
        const lines = head.split('\r\n');
        const pick = (k) => { const l = lines.find((x) => new RegExp('^' + k + ':', 'i').test(x)); return l ? l.trim() : ''; };
        let extra = '';
        if (host === 'ipinfo.io') extra = ' ' + (r.split('\r\n\r\n')[1] || '').slice(0, 200).replace(/\s+/g, ' ');
        console.log(`${host.padEnd(20)} ${lines[0]} | ${Date.now() - t0}ms | len=${r.length}${extra}`);
        for (const k of ['cf-ray', 'cf-mitigated', 'location', 'x-openai-']) {
          const v = pick(k);
          if (v) console.log('    ' + v);
        }
        resolve();
      });
    });
  });
}

(async () => {
  console.log(`proxy 127.0.0.1:${PROXY_PORT}`);
  for (const [h, p] of targets) await probe(h, p);
})();
