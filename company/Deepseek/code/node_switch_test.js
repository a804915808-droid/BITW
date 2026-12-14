const http = require('http');
const net = require('net');
const tls = require('tls');

const API = 'http://127.0.0.1:9097';
const GROUP = 'SDK DNS';

function api(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(API + path, { method, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function tlsTest(host, path = '/') {
  return new Promise((resolve) => {
    const s = net.connect(7897, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    let done = false;
    const finish = (label) => { if (!done) { done = true; resolve(label); } };
    s.setTimeout(15000, () => { finish('timeout'); s.destroy(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      if (!/ 200 /.test(buf.split('\r\n')[0])) { finish('connect-fail'); s.destroy(); return; }
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(15000, () => { finish('read-timeout'); t.destroy(); });
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('end', () => { finish((r.split('\r\n')[0] || 'empty')); });
      t.on('error', (e) => { finish('tls-' + (e.code || e.message)); });
    });
    s.on('error', (e) => finish('sock-' + e.code));
  });
}

(async () => {
  const proxies = JSON.parse((await api('GET', '/proxies')).body).proxies;
  const group = proxies[GROUP];
  console.log('current:', group.now);
  const candidates = group.all.filter((n) => /香港|台湾/.test(n));
  console.log('candidates:', candidates.join(' | '));
  const results = [];
  for (const name of candidates) {
    await api('PUT', '/proxies/' + encodeURIComponent(GROUP), { name });
    await new Promise((r) => setTimeout(r, 1200));
    const c = await tlsTest('chatgpt.com');
    const a = await tlsTest('ab.chatgpt.com');
    results.push({ name, chatgpt: c, ab: a });
    console.log(name.padEnd(28), 'chatgpt:', c, '| ab:', a);
  }
  const best = results.find((r) => /200/.test(r.chatgpt) && /200/.test(r.ab));
  if (best) {
    await api('PUT', '/proxies/' + encodeURIComponent(GROUP), { name: best.name });
    console.log('SWITCHED TO:', best.name);
  } else {
    await api('PUT', '/proxies/' + encodeURIComponent(GROUP), { name: group.now });
    console.log('no working node, restored:', group.now);
  }
  const after = JSON.parse((await api('GET', '/proxies')).body).proxies[GROUP];
  console.log('now:', after.now);
})();
