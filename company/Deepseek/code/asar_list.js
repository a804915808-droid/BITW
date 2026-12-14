const fs = require('fs');
const path = process.argv[2];
const buf = fs.readFileSync(path);
const headerSize = buf.readUInt32LE(4);
const headerJsonSize = buf.readUInt32LE(12);
const json = JSON.parse(buf.slice(16, 16 + headerJsonSize).toString('utf8'));
const baseOffset = 8 + headerSize;

const out = [];
function walk(node, prefix) {
  for (const [name, v] of Object.entries(node.files || {})) {
    const p = prefix + '/' + name;
    if (v.files) walk(v, p);
    else out.push({ path: p, size: v.size, offset: v.offset, unpacked: !!v.unpacked });
  }
}
walk(json, '');
out.sort((a, b) => b.size - a.size);
console.log('TOTAL FILES', out.length);
for (const f of out.slice(0, 80)) console.log(f.size, f.path, f.unpacked ? '[unpacked]' : '');
fs.writeFileSync('asar_files.json', JSON.stringify({ baseOffset, files: out }, null, 1));
