const net = require('net');
const tls = require('tls');

function viaProxy(proxyHost, proxyPort, targetHost, path, ua) {
  return new Promise((resolve) => {
    const sock = net.connect(proxyPort, proxyHost, () => {
      sock.write(`CONNECT ${targetHost}:443 HTTP/1.1\r\nHost: ${targetHost}:443\r\n\r\n`);
    });
    let buf = '';
    const onData = (d) => {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      sock.removeListener('data', onData);
      const status = buf.split('\r\n')[0];
      if (!/ 200 /.test(status)) { console.log('CONNECT failed:', status); sock.destroy(); resolve(); return; }
      const tsock = tls.connect({ socket: sock, servername: targetHost, rejectUnauthorized: false }, () => {
        const req = `GET ${path} HTTP/1.1\r\nHost: ${targetHost}\r\nUser-Agent: ${ua}\r\nAccept: */*\r\nConnection: close\r\n\r\n`;
        tsock.write(req);
      });
      let resp = '';
      tsock.on('data', (d) => (resp += d.toString('utf8')));
      tsock.on('end', () => {
        const head = resp.split('\r\n\r\n')[0];
        console.log('---', targetHost + path, '---');
        console.log(head.split('\r\n').slice(0, 12).join('\n'));
        console.log('BODY_BYTES', resp.length - head.length - 4);
        console.log('BODY_HEAD', JSON.stringify(resp.slice(head.length + 4, head.length + 400)));
        resolve();
      });
      tsock.on('error', (e) => { console.log('TLS err', e.code || e.message); resolve(); });
    };
    sock.on('data', onData);
    sock.on('error', (e) => { console.log('proxy sock err', e.code || e.message); resolve(); });
    sock.setTimeout(25000, () => { console.log('timeout'); sock.destroy(); resolve(); });
  });
}

(async () => {
  await viaProxy('127.0.0.1', 7897, 'sdk1.dmitai.com', '/newlook/d2e5eabcc7ec722c74f502bcf2e6b091', 'Clash/v1.18.0');
  await viaProxy('127.0.0.1', 7897, 'sdk.dmitai.com', '/newlook/89909c76a82be51eab4a8442ea682f8a', 'Clash/v1.18.0');
  await viaProxy('127.0.0.1', 7897, 'sdk1.dmitai.com', '/', 'Mozilla/5.0');
})();
