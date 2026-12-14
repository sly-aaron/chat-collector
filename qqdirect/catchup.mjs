// 按会话补齐：从库尾部向前扫，凡是比「该会话已有最新时间」新的都补进去。
// 解决 auto.mjs 用全局 maxKnown 导致的会话级漏补。
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { decryptTo } from './qqdec.mjs'
import { qqDbPath, qqKey, CACHE, V2, MSGDIR, INDEX, PLAIN } from './config.mjs'
import { parseRow } from './qqparse.mjs'

const log = (...a) => console.log('[catchup]', ...a)

const args = process.argv.slice(2)
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const SINCE_DAYS = Number(argOf('--days', 45))
const MAX_PAGES = Number(argOf('--pages', 400))

if (!existsSync(INDEX)) { log('no v2 index'); process.exit(1) }
const idx = JSON.parse(readFileSync(INDEX, 'utf8'))
const lastByChat = new Map(idx.sessions.map((s) => [String(s.chat), s.last || 0]))

const pages = decryptTo(qqDbPath(), PLAIN, qqKey())
log(`decrypted pages=${pages}`)
const db = new DatabaseSync(PLAIN, { readOnly: true })

const cutoff = Math.floor(Date.now() / 1000) - SINCE_DAYS * 86400
const fresh = []
let cursor = null
let scanned = 0
let stop = false
for (let i = 0; i < MAX_PAGES && !stop; i++) {
  let rows
  try {
    const base = `SELECT CAST(rowid AS TEXT) r, CAST("40021" AS TEXT) a, CAST("40027" AS TEXT) b,
      CAST("40001" AS TEXT) id, "40050" ts, "40003" type, CAST("40093" AS TEXT) nm, "40800" body FROM group_msg_table`
    rows = cursor
      ? db.prepare(base + ' WHERE rowid < CAST(? AS INTEGER) ORDER BY rowid DESC LIMIT 2000').all(cursor)
      : db.prepare(base + ' ORDER BY rowid DESC LIMIT 2000').all()
  } catch (e) {
    log('query err: ' + e.message)
    break
  }
  if (!rows.length) break
  for (const r of rows) {
    scanned++
    if (r.ts < cutoff) { stop = true; continue }
    const chat = (r.a && r.a !== '0' ? r.a : r.b) || ''
    if (!chat || chat === '0') continue
    // 不去比 last（历史空洞会漏），改为按 id 去重后补进来
    const info = parseRow(r.body ? Buffer.from(r.body) : null, r.nm, r.type)
    fresh.push({ c: chat, id: r.id, ts: r.ts, type: r.type, s: info.uid, n: info.name, t: info.text })
  }
  cursor = rows[rows.length - 1].r
  if (i % 20 === 0) log(`scanned=${scanned} fresh=${fresh.length}`)
}
log(`scan done scanned=${scanned} fresh=${fresh.length} cutoff=${new Date(cutoff * 1000).toLocaleDateString('zh-CN')}`)
if (!fresh.length) process.exit(0)

const byChat = new Map()
for (const m of fresh) {
  const arr = byChat.get(m.c) || []
  arr.push(m)
  byChat.set(m.c, arr)
}
const byId = new Map(idx.sessions.map((s) => [String(s.chat), s]))
let added = 0
for (const [chat, arr] of byChat) {
  const f = join(MSGDIR, encodeURIComponent(chat) + '.jsonl')
  const oldLines = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : []
  const seen = new Set(oldLines.map((l) => JSON.parse(l).id))
  const add = arr.filter((m) => !seen.has(m.id)).sort((a, b) => a.ts - b.ts)
  if (!add.length) continue
  const all = [...oldLines.map((l) => JSON.parse(l)), ...add].sort((a, b) => a.ts - b.ts)
  writeFileSync(f, all.map((o) => JSON.stringify(o)).join('\n'))
  const s = byId.get(chat) || { chat, name: 'QQ群 ' + chat, kind: chat.startsWith('u_') ? 'private' : 'group', count: 0, first: add[0].ts, last: add[add.length - 1].ts }
  s.count = all.length
  s.first = all[0].ts
  s.last = all[all.length - 1].ts
  byId.set(chat, s)
  added += add.length
}
const sessions = [...byId.values()].sort((a, b) => b.last - a.last)
writeFileSync(INDEX, JSON.stringify({ ...idx, builtAt: Date.now(), source: statSync(qqDbPath()).mtimeMs, total: sessions.reduce((a, s) => a + s.count, 0), sessions }))
log(`merged chats=${byChat.size} added=${added} total=${sessions.reduce((a, s) => a + s.count, 0)}`)
