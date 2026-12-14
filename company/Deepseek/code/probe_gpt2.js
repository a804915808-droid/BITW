// Second-stage probe: exit geo + Cloudflare view + unsupported-country signal.
const net = require('net');
const tls = require('tls');
const PORT = parseInt(process.argv[2] || '7890', 10);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const targets = [
  ['chatgpt.com', '/cdn-cgi/trace', 4000],
  ['api.openai.com', '/v1/models', 2000],
  ['ipapi.co', '/json/', 4000],
  ['api.ip.sb', '/geoip', 4000],
  ['www.cloudflare.com', '/cdn-cgi/trace', 4000],
];

function probe(host, path, cap) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = net.connect(PORT, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    const done = (m) => { try { s.destroy(); } catch {} console.log(m); resolve(); };
    s.setTimeout(25000, () => done(`${host.padEnd(20)} PROXY TIMEOUT`));
    s.on('error', (e) => done(`${host.padEnd(20)} PROXY ERR ${e.code}`));
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      if (!/ 200 /.test(buf.split('\r\n')[0])) return done(`${host.padEnd(20)} CONNECT ${buf.split('\r\n')[0]}`);
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: ${UA}\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(25000, () => done(`${host.padEnd(20)} READ TIMEOUT`));
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('error', (e) => done(`${host.padEnd(20)} TLS ERR ${e.code || e.message}`));
      t.on('end', () => {
        const idx = r.indexOf('\r\n\r\n');
        const head = r.slice(0, idx);
        let body = r.slice(idx + 4);
        if (/transfer-encoding: chunked/i.test(head)) body = body.replace(/^[0-9a-f]+\r\n/gim, '');
        const status = head.split('\r\n')[0];
        console.log(`${host.padEnd(20)} ${status} | ${Date.now() - t0}ms`);
        console.log(body.slice(0, cap).replace(/\r/g, '').trim());
        console.log('');
        resolve();
      });
    });
  });
}

(async () => { for (const [h, p, c] of targets) await probe(h, p, c); })();
