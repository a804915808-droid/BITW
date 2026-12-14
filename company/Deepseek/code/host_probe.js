const https = require('https');
const tls = require('tls');
const dns = require('dns');

const hosts = ['dmitai.com', 'www.dmitai.com', 'api.dmitai.com', 'sdk.dmitai.com', 'sdk1.dmitai.com', 'panel.dmitai.com'];

function probe(host) {
  return new Promise((resolve) => {
    dns.lookup(host, (e, addr) => {
      if (e) { console.log(host.padEnd(22), 'DNS FAIL', e.code); return resolve(); }
      const t0 = Date.now();
      const req = https.get({ host, path: '/', headers: { 'user-agent': 'Mozilla/5.0' }, timeout: 12000, rejectUnauthorized: false }, (res) => {
        let n = 0; res.on('data', (c) => (n += c.length));
        res.on('end', () => { console.log(host.padEnd(22), addr.padEnd(16), 'HTTP', res.statusCode, 'bytes', n, (Date.now() - t0) + 'ms'); resolve(); });
      });
      req.on('timeout', () => { console.log(host.padEnd(22), addr.padEnd(16), 'TIMEOUT'); req.destroy(); resolve(); });
      req.on('error', (err) => { console.log(host.padEnd(22), addr.padEnd(16), 'ERR', err.code || err.message, (Date.now() - t0) + 'ms'); resolve(); });
    });
  });
}

function tlsOnly(host) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 10000 }, () => {
      const c = s.getPeerCertificate() || {};
      console.log('  TLS OK', host, 'proto', s.getProtocol(), 'cn', c.subject && c.subject.CN, 'issuer', c.issuer && c.issuer.O, (Date.now() - t0) + 'ms');
      s.end(); resolve();
    });
    s.on('timeout', () => { console.log('  TLS TIMEOUT', host); s.destroy(); resolve(); });
    s.on('error', (e) => { console.log('  TLS ERR', host, e.code || e.message, (Date.now() - t0) + 'ms'); resolve(); });
  });
}

(async () => {
  for (const h of hosts) { await probe(h); await tlsOnly(h); }
})();
