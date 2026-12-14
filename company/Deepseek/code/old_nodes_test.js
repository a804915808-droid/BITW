const http = require('http');
const net = require('net');
const tls = require('tls');

const API = 'http://127.0.0.1:9100';
const PROXY_PORT = 7900;

function api(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(API + path, { method, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(d));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function tlsReq(host, path = '/', port = PROXY_PORT) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    s.setTimeout(15000, () => { finish('timeout'); s.destroy(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      if (!/ 200 /.test(buf.split('\r\n')[0])) { finish('connect-fail'); s.destroy(); return; }
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(15000, () => { finish('read-timeout'); t.destroy(); });
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('end', () => finish(r.split('\r\n')[0] || 'empty'));
      t.on('error', (e) => finish('tls-' + (e.code || e.message)));
    });
    s.on('error', (e) => finish('sock-' + e.code));
  });
}

(async () => {
  const proxies = JSON.parse(await api('GET', '/proxies')).proxies;
  const selectors = Object.values(proxies).filter((p) => p.type === 'Selector' || p.type === 'URLTest' || p.type === 'Fallback');
  console.log('groups:', selectors.map((s) => s.name).join(' | '));
  const main = selectors.find((s) => s.name === 'SDK DNS') || selectors[0];
  console.log('main group:', main.name, '| options:', main.all.length);
  const jp = main.all.filter((n) => /日本|Japan|JP/i.test(n));
  const us = main.all.filter((n) => /美国|U\.S|United|US-|US\d/i.test(n));
  console.log('JP nodes:', jp.slice(0, 5).join(' | '));
  console.log('US nodes:', us.slice(0, 5).join(' | '));
  const candidates = [...jp.slice(0, 2), ...us.slice(0, 2)];
  for (const name of candidates) {
    try { await api('PUT', '/proxies/' + encodeURIComponent(main.name), { name }); } catch (e) { console.log('select fail', e.message); continue; }
    await new Promise((r) => setTimeout(r, 1500));
    const res = await tlsReq('chatgpt.com', '/');
    console.log(name.padEnd(30), '->', res);
  }
  const exit = await tlsReq('api.ip.sb', '/ip');
  console.log('ip check:', exit);
})();
