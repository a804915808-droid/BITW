const net = require('net');
const tls = require('tls');

function call(host, method, path, body = '') {
  return new Promise((resolve) => {
    const s = net.connect(7897, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    s.setTimeout(18000, () => { console.log(host + path, 'timeout'); s.destroy(); resolve(); });
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      s.removeListener('data', onData);
      const t = tls.connect({ socket: s, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false }, () => {
        t.write(
          `${method} ${path} HTTP/1.1\r\nHost: ${host}\r\n` +
          `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36\r\n` +
          `Content-Type: application/json\r\nAccept: */*\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
        );
      });
      let r = '';
      t.on('data', (x) => (r += x.toString()));
      t.on('end', () => {
        const i = r.indexOf('\r\n\r\n');
        const head = r.slice(0, i).split('\r\n')[0];
        const payload = r.slice(i + 4, i + 200).replace(/\s+/g, ' ');
        console.log(host + path, '->', head, '|', payload);
        resolve();
      });
      t.on('error', (e) => { console.log(host + path, 'TLS', e.code); resolve(); });
    });
    s.on('error', (e) => { console.log(host + path, 'SOCK', e.code); resolve(); });
  });
}

(async () => {
  await call('chatgpt.com', 'POST', '/backend-api/conversation', '{"action":"next","messages":[]}');
  await call('chatgpt.com', 'GET', '/backend-api/models');
  await call('chatgpt.com', 'GET', '/backend-api/me');
  await call('ab.chatgpt.com', 'GET', '/');
})();
