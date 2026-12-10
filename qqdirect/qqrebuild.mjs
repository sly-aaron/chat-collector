// 全量重建 QQ 本地索引：直读解密库，输出 per-session jsonl + index.json（v2）
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, openSync, readSync, writeSync, closeSync, readFileSync, writeFileSync, statSync, readdirSync, createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { decryptTo } from './qqdec.mjs'
import { parseRow } from './qqparse.mjs'

const SRC = 'D:\\ProgramData\\QQ Files\\Tencent Files\\1816388260\\nt_qq\\nt_db\\nt_msg.db'
const KEY = "IvfvBb?'ccSXZ.jP"
const ROOT = 'C:\\Users\\Aaron\\Documents\\deepseek-harness\\default-workspace\\chat-memory\\.cache\\qq'
const PLAIN = join(ROOT, 'nt_msg.plain.db')
const V2 = join(ROOT, 'v2')
const MSGDIR = join(V2, 'msgs')
const INDEX = join(V2, 'index.json')
const log = (...a) => console.log('[rebuild]', ...a)

function ensurePlain(force = false) {
  mkdirSync(ROOT, { recursive: true })
  const need = force || !existsSync(PLAIN) || statSync(SRC).mtimeMs > statSync(PLAIN).mtimeMs + 500
  if (need) {
    const t0 = Date.now()
    const pages = decryptTo(SRC, PLAIN, KEY)
    log(`decrypt pages=${pages} in ${Date.now() - t0}ms`)
  }
}

function groupNames() {
  const map = new Map()
  try {
    const gsrc = 'D:\\ProgramData\\QQ Files\\Tencent Files\\1816388260\\nt_qq\\nt_db\\group_info.db'
    const gout = join(ROOT, 'group_info.plain.db')
    if (!existsSync(gout) || statSync(gsrc).mtimeMs > statSync(gout).mtimeMs + 500) {
      decryptTo(gsrc, gout, KEY)
    }
    const gdb = new DatabaseSync(gout, { readOnly: true })
    for (const r of gdb.prepare('SELECT CAST("60001" AS TEXT) code, "60007" name FROM group_list').all()) {
      if (r.code && r.name) map.set(r.code, r.name)
    }
    log(`group names=${map.size}`)
  } catch (e) {
    log('group names failed:', e.message)
  }
  return map
}

export function rebuild() {
  ensurePlain(true)
  mkdirSync(MSGDIR, { recursive: true })
  const names = groupNames()
  const db = new DatabaseSync(PLAIN, { readOnly: true })

  const streams = new Map()
  const stats = new Map()
  const getStream = (chat) => {
    if (!streams.has(chat)) {
      streams.set(chat, createWriteStream(join(MSGDIR, encodeURIComponent(chat) + '.jsonl'), { flags: 'w' }))
    }
    return streams.get(chat)
  }

  const t0 = Date.now()
  let scanned = 0
  let written = 0
  let nullChat = 0
  const maxRowStr = db.prepare('SELECT CAST(max(rowid) AS TEXT) m FROM group_msg_table').get().m
  let cursor = BigInt(maxRowStr)
  const PAGE = 5000
  const tables = [
    { t: 'group_msg_table', kind: 'group' },
    { t: 'c2c_msg_table', kind: 'private' },
  ]

  for (const { t, kind } of tables) {
    if (t === 'c2c_msg_table') cursor = BigInt(db.prepare('SELECT CAST(max(rowid) AS TEXT) m FROM c2c_msg_table').get().m || '0')
    while (cursor > 0n) {
      let rows
      try {
        rows = db.prepare(`SELECT CAST(rowid AS TEXT) r, CAST("40021" AS TEXT) a, CAST("40027" AS TEXT) b,
          CAST("40001" AS TEXT) id, "40050" ts, "40003" type, CAST("40093" AS TEXT) nm, "40800" body
          FROM ${t} WHERE rowid <= ? ORDER BY rowid DESC LIMIT ${PAGE}`).all(cursor.toString())
      } catch {
        cursor = cursor - 20000n
        continue
      }
      if (!rows.length) break
      for (const r of rows) {
        scanned++
        const chat = (r.a && r.a !== '0' ? r.a : r.b) || ''
        if (!chat || chat === '0') { nullChat++; continue }
        const info = parseRow(r.body ? Buffer.from(r.body) : null, r.nm, r.type)
        const rec = { id: r.id, ts: r.ts, type: r.type, s: info.uid || '', n: info.name || '', t: info.text || '' }
        getStream(chat).write(JSON.stringify(rec) + '\n')
        written++
        const s = stats.get(chat) || { chat, kind, count: 0, first: r.ts, last: r.ts }
        s.count++
        if (r.ts < s.first) s.first = r.ts
        if (r.ts > s.last) s.last = r.ts
        stats.set(chat, s)
      }
      cursor = BigInt(rows[rows.length - 1].r)
      if (scanned % 100000 < PAGE) log(`scanned=${scanned} written=${written} chats=${stats.size} in ${Math.round((Date.now() - t0) / 1000)}s`)
    }
  }

  for (const s of streams.values()) s.end()
  log(`scan done scanned=${scanned} written=${written} nullChat=${nullChat} chats=${stats.size}`)

  // 每个会话按时间排序
  const t1 = Date.now()
  const sessions = []
  for (const s of [...stats.values()]) {
    const file = join(MSGDIR, encodeURIComponent(s.chat) + '.jsonl')
    let lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    lines.sort((a, b) => (JSON.parse(a).ts || 0) - (JSON.parse(b).ts || 0))
    writeFileSync(file, lines.join('\n'))
    sessions.push({
      chat: s.chat,
      name: names.get(s.chat) || (s.kind === 'private' ? 'QQ ' + s.chat : 'QQ群 ' + s.chat),
      kind: s.kind,
      count: s.count,
      first: s.first,
      last: s.last,
    })
  }
  sessions.sort((a, b) => b.last - a.last)
  const total = sessions.reduce((a, s) => a + s.count, 0)
  writeFileSync(INDEX, JSON.stringify({ version: 2, builtAt: Date.now(), source: statSync(SRC).mtimeMs, total, sessions }))
  log(`index v2 written sessions=${sessions.length} total=${total} sort+write=${Math.round((Date.now() - t1) / 1000)}s`)
  return { sessions, total }
}

export function loadIndexV2() {
  try { return JSON.parse(readFileSync(INDEX, 'utf8')) } catch { return null }
}

/**
 * 按行流式读会话文件。**不能整文件读进来再 split**：最大的会话有 50 万行、
 * 80 MB，整读会把桥接常驻内存顶到 1 GB 以上。这里按 1 MiB 分块推进，
 * 攒够 limit 条就停，内存只跟分块大小和返回条数有关。
 */
const CHUNK = 1 << 20

export function messagesV2(chat, since = 0, limit = 500) {
  const f = join(MSGDIR, encodeURIComponent(chat) + '.jsonl')
  if (!existsSync(f)) return []
  let fd
  try {
    fd = openSync(f, 'r')
  } catch {
    return []
  }
  const out = []
  const buf = Buffer.allocUnsafe(CHUNK)
  let carry = ''
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, null)
      if (n <= 0) break
      const text = carry + buf.subarray(0, n).toString('utf8')
      const lines = text.split('\n')
      carry = lines.pop() || ''
      for (const line of lines) {
        if (!line) continue
        let o
        try { o = JSON.parse(line) } catch { continue }
        if (since > 0 && o.ts <= since) continue
        out.push(o)
        if (out.length >= limit) return out
      }
    }
    if (carry) {
      try {
        const o = JSON.parse(carry)
        if (!(since > 0 && o.ts <= since)) out.push(o)
      } catch { }
    }
  } finally {
    closeSync(fd)
  }
  return out.slice(0, limit)
}

if (process.argv[1] && process.argv[1].endsWith('qqrebuild.mjs')) {
  const r = rebuild()
  log(`done sessions=${r.sessions.length} total=${r.total}`)
}
