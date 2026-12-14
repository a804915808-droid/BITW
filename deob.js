const fs = require('fs');
const vm = require('vm');

const src = fs.readFileSync(process.argv[2], 'utf8');

function findFnEnd(s, start) {
  // start at index of 'function'
  let i = s.indexOf('{', start);
  let depth = 0;
  let inStr = null, esc = false, inTpl = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

// decoder function
const decStart = src.indexOf('function a0_0x1aeb');
const decEnd = findFnEnd(src, decStart);
// array function
const arrStart = src.indexOf('function a0_0x46a0', decEnd);
const arrEnd = findFnEnd(src, arrStart);
console.log('decoder', decStart, decEnd, 'arr', arrStart, arrEnd);
console.log('after arr:', JSON.stringify(src.slice(arrEnd, arrEnd + 120)));

let pre = src.slice(decStart, arrEnd);
const rest = src.slice(arrEnd);
const rotMatch = rest.match(/^;?\(function\(/);
let rot = '';
if (rotMatch) {
  const rotStart = arrEnd + rotMatch[0].length - '(function('.length;
  // find matching paren for the IIFE starting at rotStart
  let depth = 0, i = rotStart, inStr = null, esc = false;
  for (; i < src.length; i++) {
    const c = src[i];
    if (inStr) { if (esc) { esc = false; continue; } if (c === '\\') { esc = true; continue; } if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) { i++; break; } }
  }
  rot = src.slice(rotStart, i);
  console.log('rotation IIFE length', rot.length, JSON.stringify(rot.slice(0, 80)), '...', JSON.stringify(rot.slice(-60)));
}

const ctx = { console, decodeURIComponent, String, Math, RegExp, Boolean };
vm.createContext(ctx);
try {
  vm.runInContext(pre + '\n' + rot, ctx, { timeout: 10000 });
  console.log('eval ok');
} catch (e) {
  console.log('eval err', e.message);
}
const dec = ctx.a0_0x1aeb;
if (typeof dec === 'function') {
  const out = new Set();
  for (let i = 0; i < 4000; i++) {
    try {
      const v = dec(i);
      if (typeof v === 'string' && v.length > 2) out.add(v);
    } catch (e) {}
  }
  const arr = Array.from(out);
  console.log('decoded', arr.length);
  fs.writeFileSync('decoded_strings.txt', arr.join('\n'), 'utf8');
  const urls = arr.filter((s) => /https?:\/\//.test(s));
  console.log('URLS:');
  urls.slice(0, 80).forEach((u) => console.log('  ', u));
}
