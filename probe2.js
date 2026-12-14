const https = require('https');
const dns = require('dns');
const hosts = ['meta.sdkdns.com', 'sdkdns.vip', 'www.sdkdns.vip', 'sdkdns.com', 'www.sdkdns.com', 'dmitai.com'];

function probe(host) {
  return new Promise((resolve) => {
    dns.lookup(host, (e, addr) => {
      if (e) { console.log(host.padEnd(20), 'DNS FAIL', e.code); return resolve(); }
      const t0 = Date.now();
      const req = https.get({ host, path: '/', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, timeout: 12000, rejectUnauthorized: false }, (res) => {
        let n = 0; res.on('data', (c) => (n += c.length));
        res.on('end', () => { console.log(host.padEnd(20), addr.padEnd(16), 'HTTP', res.statusCode, 'bytes', n, (Date.now() - t0) + 'ms'); resolve(); });
      });
      req.on('timeout', () => { console.log(host.padEnd(20), addr.padEnd(16), 'TIMEOUT'); req.destroy(); resolve(); });
      req.on('error', (err) => { console.log(host.padEnd(20), addr.padEnd(16), 'ERR', err.code || err.message, (Date.now() - t0) + 'ms'); resolve(); });
    });
  });
}
(async () => { for (const h of hosts) await probe(h); })();
