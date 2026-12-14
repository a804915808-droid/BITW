const net = require('net');
const tls = require('tls');
const port = 7897;
const targets = [
  ['chatgpt.com', '/'],
  ['ab.chatgpt.com', '/'],
  ['auth.openai.com', '/'],
  ['api.openai.com', '/v1/models'],
  ['cdn.oaistatic.com', '/'],
  ['api.ipify.org', '/?format=json'],
  ['api.ip.sb', '/ip'],
];

function probe(host, path) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    s.setTimeout(20000, () => { console.log(host.padEnd(22), 'TIMEOUT'); s.destroy(); resolve(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      const status = buf.split('\r\n')[0];
      if (!/ 200 /.test(status)) { console.log(host.padEnd(22), 'CONNECT->', status); s.destroy(); resolve(); return; }
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
      });
      let r = '';
      t.setTimeout(20000, () => { console.log(host.padEnd(22), 'TLS READ TIMEOUT', 'len', r.length); t.destroy(); resolve(); });
      t.on('data', (x) => (r += x.toString('latin1')));
      t.on('end', () => {
        const lines = r.split('\r\n');
        console.log(host.padEnd(22), 'TLS', t.getProtocol(), '|', lines[0] || '(empty response)', '| len', r.length);
        const loc = lines.find((l) => /^location:/i.test(l));
        if (loc) console.log('   ', loc.trim());
        resolve();
      });
      t.on('error', (e) => { console.log(host.padEnd(22), 'TLS ERR', e.code || e.message); resolve(); });
    });
    s.on('error', (e) => { console.log(host.padEnd(22), 'SOCK ERR', e.code); resolve(); });
  });
}

(async () => { for (const [h, p] of targets) await probe(h, p); })();
