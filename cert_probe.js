// Inspect the TLS certificate chain presented for chatgpt.com through the proxy tunnel.
const net = require('net');
const tls = require('tls');
const PORT = parseInt(process.argv[2] || '7890', 10);
const HOST = process.argv[3] || 'chatgpt.com';

const s = net.connect(PORT, '127.0.0.1', () => s.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`));
let buf = '';
s.setTimeout(20000, () => { console.log('proxy timeout'); s.destroy(); });
s.on('error', (e) => console.log('proxy err', e.code));
s.on('data', function onData(d) {
  buf += d.toString('latin1');
  if (!buf.includes('\r\n\r\n')) return;
  s.removeListener('data', onData);
  console.log('CONNECT:', buf.split('\r\n')[0]);
  const t = tls.connect({ socket: s, servername: HOST, ALPNProtocols: ['http/1.1'] }, () => {
    const c = t.getPeerCertificate(true);
    console.log('authorized:', t.authorized, t.authorizationError || '');
    console.log('subject CN:', c.subject && c.subject.CN);
    console.log('issuer:', c.issuer && `${c.issuer.CN} / ${c.issuer.O}`);
    let chain = c, i = 0;
    while (chain && chain.issuerCertificate && chain.issuerCertificate !== chain && i < 5) {
      console.log(`  chain[${i}] issuer:`, chain.issuerCertificate.subject && chain.issuerCertificate.subject.CN);
      chain = chain.issuerCertificate; i++;
    }
    t.end();
  });
  t.on('error', (e) => console.log('TLS err', e.code || e.message));
});
