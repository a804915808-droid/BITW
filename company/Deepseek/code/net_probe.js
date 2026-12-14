const https = require('https');
const tls = require('tls');

function probe(label, host, path = '/', headers = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = https.get({ host, path, headers, timeout: 15000, rejectUnauthorized: false }, (res) => {
      let n = 0;
      res.on('data', (c) => (n += c.length));
      res.on('end', () => { console.log(label.padEnd(28), 'HTTP', res.statusCode, 'bytes', n, (Date.now() - t0) + 'ms'); resolve(); });
    });
    req.on('timeout', () => { console.log(label.padEnd(28), 'TIMEOUT'); req.destroy(); resolve(); });
    req.on('error', (e) => { console.log(label.padEnd(28), 'ERR', e.code || e.message, (Date.now() - t0) + 'ms'); resolve(); });
  });
}

function tlsProbe(label, host, servername) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = tls.connect({ host, port: 443, servername: servername || host, rejectUnauthorized: false, timeout: 12000 }, () => {
      console.log(label.padEnd(28), 'TLS OK', s.getProtocol(), 'cert CN=', (s.getPeerCertificate() || {}).subject && s.getPeerCertificate().subject.CN, (Date.now() - t0) + 'ms');
      s.end(); resolve();
    });
    s.on('timeout', () => { console.log(label.padEnd(28), 'TLS TIMEOUT'); s.destroy(); resolve(); });
    s.on('error', (e) => { console.log(label.padEnd(28), 'TLS ERR', e.code || e.message, (Date.now() - t0) + 'ms'); resolve(); });
  });
}

(async () => {
  await probe('baidu', 'www.baidu.com');
  await probe('google', 'www.google.com');
  await probe('dmitai.com', 'dmitai.com');
  await probe('sdk1.dmitai.com /', 'sdk1.dmitai.com');
  await tlsProbe('tls sdk1.dmitai.com', 'sdk1.dmitai.com');
  await tlsProbe('tls sdk1 w/ sni dmitai', 'sdk1.dmitai.com', 'dmitai.com');
})();
