const fs = require('fs');
for (const f of ['ss.log', 'ls.log']) {
  if (!fs.existsSync(f)) continue;
  const b = fs.readFileSync(f);
  const utf8 = b.toString('utf8');
  const u16 = b.toString('utf16le');
  const count = (s, sub) => s.split(sub).length - 1;
  console.log(f, 'utf8 订阅 count', count(utf8, '订阅'), '| utf16 订阅 count', count(u16, '订阅'), '| bytes', b.length);
  const src = count(utf8, '订阅') > 0 ? utf8 : u16;
  const ms = [...src.matchAll(/[\u4e00-\u9fa5A-Za-z0-9 ，。：:！？/'"-]{0,18}订阅[\u4e00-\u9fa5A-Za-z0-9 ，。：:！？/'"-]{0,22}/g)].map((m) => m[0]);
  console.log([...new Set(ms)].slice(0, 40).join('\n'));
}
