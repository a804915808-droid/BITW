#!/usr/bin/env node
/**
 * Export one DSH conversation to Markdown (and optionally its raw log).
 *
 * It reads the persisted session log under $DSH_HOME/sessions, decodes the
 * concatenated Zstandard frames, and renders the transcript with DSH's own
 * formatter — the same text the Web UI's "复制会话为 Markdown" produces.
 *
 * Nothing is written outside --out, and nothing is uploaded: pushing is the
 * caller's decision.
 *
 *   node dsh-export-chat.mjs --list
 *   node dsh-export-chat.mjs --list --cwd "C:\work\project"
 *   node dsh-export-chat.mjs --session latest  --out conversations
 *   node dsh-export-chat.mjs --session session-7c511f80 --with-log
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { pathToFileURL } from 'node:url'

const DSH_EXPORT_PKG = process.env.DSH_EXPORT_PKG
  ?? 'E:/deepseek harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-session-log-export/lib/index.js'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const LOG_NAME = /^session(?:\.v(\d+))?\.jsonl\.zstd$/

function parseArgs(argv) {
  const out = { list: false, withLog: false, session: undefined, cwd: undefined, out: undefined, sessions: undefined }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const take = () => argv[++i]
    if (a === '--list') out.list = true
    else if (a === '--with-log') out.withLog = true
    else if (a === '--session') out.session = take()
    else if (a === '--cwd') out.cwd = take()
    else if (a === '--out') out.out = take()
    else if (a === '--sessions') out.sessions = take()
    else if (a === '--help' || a === '-h') out.help = true
    else throw new Error(`unknown argument: ${a}`)
  }
  return out
}

function sessionsRoot(arg) {
  if (arg) return path.resolve(arg)
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  return path.join(home, 'sessions')
}

/** Decode concatenated Zstandard frames: the log writes one frame per batch. */
function decodeLog(file) {
  const buf = fs.readFileSync(file)
  const cuts = []
  for (let i = buf.indexOf(ZSTD_MAGIC); i !== -1; i = buf.indexOf(ZSTD_MAGIC, i + 4)) cuts.push(i)
  if (cuts.length === 0) throw new Error('not a Zstandard log: no frame magic found')
  const parts = []
  let start = 0
  for (let k = 0; k < cuts.length; k++) {
    const end = k + 1 < cuts.length ? cuts[k + 1] : buf.length
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(start, end)))
      start = end
    } catch {
      // A stray magic inside compressed bytes: swallow the split and keep going.
    }
  }
  const text = Buffer.concat(parts).toString('utf8')
  const lines = text.split('\n').filter(line => line.trim() !== '')
  const records = lines.map(line => JSON.parse(line))
  const header = records.find(r => r.type === 'session')
  const events = records.filter(r => r.type !== 'session')
  return { header, events, lineCount: records.length }
}

/** Every session log under the root, newest first. */
function listSessions(root, cwdFilter) {
  const rows = []
  if (!fs.existsSync(root)) return rows
  for (const project of fs.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    const projectDir = path.join(root, project.name)
    for (const entry of fs.readdirSync(projectDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = path.join(projectDir, entry.name)
      const candidates = fs.readdirSync(dir).filter(f => LOG_NAME.test(f))
      if (candidates.length === 0) continue
      // Highest generation wins, matching the persistence backend.
      candidates.sort((a, b) => {
        const va = Number(LOG_NAME.exec(a)[1] ?? -1)
        const vb = Number(LOG_NAME.exec(b)[1] ?? -1)
        return vb - va
      })
      const file = path.join(dir, candidates[0])
      const stat = fs.statSync(file)
      let header
      try { header = decodeLog(file).header } catch { header = undefined }
      const row = {
        id: entry.name,
        file,
        bytes: stat.size,
        modified: stat.mtime,
        cwd: header?.cwd ?? '(unknown)',
        preset: header?.agentPreset ?? '',
      }
      if (cwdFilter && row.cwd.toLowerCase() !== path.resolve(cwdFilter).toLowerCase()) continue
      rows.push(row)
    }
  }
  rows.sort((a, b) => b.modified - a.modified)
  return rows
}

function pickSession(rows, selector) {
  if (!selector || selector === 'latest') {
    if (rows.length === 0) throw new Error('no session log found')
    return rows[0]
  }
  const exact = rows.find(r => r.id === selector)
  if (exact) return exact
  const partial = rows.filter(r => r.id.includes(selector))
  if (partial.length === 1) return partial[0]
  if (partial.length > 1) {
    throw new Error(`"${selector}" matches ${partial.length} sessions; be more specific:\n` + partial.map(r => '  ' + r.id).join('\n'))
  }
  throw new Error(`no session matches "${selector}"`)
}

function safeTitle(markdown) {
  const m = /^#\s+(.+)$/m.exec(markdown)
  return m ? m[1].trim() : ''
}

function stamp(date) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('node dsh-export-chat.mjs --list [--cwd DIR] [--sessions ROOT]')
    console.log('node dsh-export-chat.mjs --session <id|latest> [--out DIR|FILE] [--with-log]')
    return
  }

  const root = sessionsRoot(args.sessions)
  const rows = listSessions(root, args.cwd)

  if (args.list) {
    if (rows.length === 0) { console.log(`no sessions under ${root}`); return }
    console.log(`${rows.length} session(s) under ${root}\n`)
    for (const r of rows) {
      console.log(`${r.id}`)
      console.log(`   ${r.modified.toISOString().slice(0, 19).replace('T', ' ')}   ${(r.bytes / 1024).toFixed(0).padStart(6)} KB   ${r.preset}`)
      console.log(`   cwd: ${r.cwd}`)
    }
    return
  }

  const row = pickSession(rows, args.session)
  const { events } = decodeLog(row.file)
  const { formatSessionMarkdown } = await import(pathToFileURL(DSH_EXPORT_PKG).href)
  const markdown = formatSessionMarkdown(events)

  const title = safeTitle(markdown)
  const shortId = row.id.replace(/^session-/, '').slice(0, 8)
  const base = `${stamp(row.modified)}-${shortId}`

  let target = args.out ?? 'conversations'
  const stat = fs.existsSync(target) ? fs.statSync(target) : undefined
  if (stat?.isDirectory() || (!stat && !target.toLowerCase().endsWith('.md'))) {
    fs.mkdirSync(target, { recursive: true })
    target = path.join(target, `${base}.md`)
  } else {
    fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true })
  }

  fs.writeFileSync(target, markdown, 'utf8')
  const result = { id: row.id, title, out: path.resolve(target), chars: markdown.length, events: events.length }

  if (args.withLog) {
    const logOut = path.join(path.dirname(path.resolve(target)), `${base}.session.v4.jsonl.zstd`)
    fs.copyFileSync(row.file, logOut)
    result.log = logOut
  }

  console.log(JSON.stringify(result, null, 2))
}

main().catch((error) => {
  console.error('dsh-export-chat:', error.message)
  process.exit(1)
})
