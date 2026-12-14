const https = require('https');
https.get('https://meta.sdkdns.com/', { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, timeout: 15000, rejectUnauthorized: false }, (res) => {
  let d = '';
  res.on('data', (c) => (d += c));
  res.on('end', () => {
    const urls = [...new Set((d.match(/https?:\/\/[a-zA-Z0-9._\-:]+[^\s"'<>)]*/g) || []))];
    console.log('URLS:', urls.length);
    urls.slice(0, 60).forEach((u) => console.log('  ', u));
    const lines = d.split('\n').filter((l) => /href|location|url|域名|官网|http/i.test(l)).slice(0, 40);
    console.log('--- relevant lines ---');
    lines.forEach((l) => console.log(l.trim().slice(0, 300)));
  });
}).on('error', (e) => console.log('ERR', e.code));
