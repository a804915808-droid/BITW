const fs = require('fs');
const asarPath = process.argv[2];
const outDir = process.argv[3];
const targets = process.argv.slice(4);
const buf = fs.readFileSync(asarPath);
const headerSize = buf.readUInt32LE(4);
const headerJsonSize = buf.readUInt32LE(12);
const json = JSON.parse(buf.slice(16, 16 + headerJsonSize).toString('utf8'));
const baseOffset = 8 + headerSize;
function find(node, parts) {
  let n = node;
  for (const p of parts) { if (!n.files || !n.files[p]) return null; n = n.files[p]; }
  return n;
}
fs.mkdirSync(outDir, { recursive: true });
for (const t of targets) {
  const node = find(json, t.split('/').filter(Boolean));
  if (!node) { console.log('MISSING', t); continue; }
  if (node.files) { console.log('DIR', t); continue; }
  const start = baseOffset + Number(node.offset);
  const data = buf.slice(start, start + node.size);
  const dest = outDir + '/' + t.replace(/[\/\\]/g, '_');
  fs.writeFileSync(dest, data);
  console.log('OK', t, node.size, '->', dest);
}
