// 自动增量：主库变新时，把 index 之后的新消息补进 v2 索引
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { decryptTo } from './qqdec.mjs'
import { qqDbPath, qqKey, CACHE, V2, MSGDIR, INDEX, PLAIN } from './config.mjs'
import { parseRow } from './qqparse.mjs'

const log = (...a) => console.log('[auto]', ...a)

if (!existsSync(INDEX)) { log('no v2 index, skip (run qqfinalize)'); process.exit(0) }
const idx = JSON.parse(readFileSync(INDEX, 'utf8'))
const srcMtime = statSync(qqDbPath()).mtimeMs
if (!(srcMtime > (idx.source || 0) + 60000)) { log('index up to date'); process.exit(0) }

// 用「每会话已覆盖到哪」判断新消息，避免用全局 max 造成会话级空洞
const WIN_DAYS = 10
const since = Math.floor(Date.now() / 1000) - WIN_DAYS * 86400
log(`db newer than index, refreshing plain db (window ${WIN_DAYS}d)`)
const pages = decryptTo(qqDbPath(), PLAIN, qqKey())
log(`decrypted pages=${pages}`)

const db = new DatabaseSync(PLAIN, { readOnly: true })
const fresh = []
let cursor = null
let scanned = 0
for (let i = 0; i < 400; i++) {
  let rows
  try {
    const base = `SELECT CAST(rowid AS TEXT) r, CAST("40021" AS TEXT) a, CAST("40027" AS TEXT) b,
      CAST("40001" AS TEXT) id, "40050" ts, "40003" type, CAST("40093" AS TEXT) nm, "40800" body FROM group_msg_table`
    rows = cursor
      ? db.prepare(base + ' WHERE rowid < CAST(? AS INTEGER) ORDER BY rowid DESC LIMIT 2000').all(cursor)
      : db.prepare(base + ' ORDER BY rowid DESC LIMIT 2000').all()
  } catch (e) { log('query err ' + e.message); break }
  if (!rows.length) break
  let stop = false
  for (const r of rows) {
    scanned++
    if (r.ts < since) { stop = true; continue }
    const chat = (r.a && r.a !== '0' ? r.a : r.b) || ''
    if (!chat || chat === '0') continue
    const info = parseRow(r.body ? Buffer.from(r.body) : null, r.nm, r.type)
    fresh.push({ c: chat, id: r.id, ts: r.ts, type: r.type, s: info.uid, n: info.name, t: info.text })
  }
  if (stop) break
  cursor = rows[rows.length - 1].r
}
log(`scanned=${scanned} fresh=${fresh.length}`)
if (!fresh.length) {
  writeFileSync(INDEX, JSON.stringify({ ...idx, source: srcMtime }))
  log('no new messages; source stamp updated')
  process.exit(0)
}

const byChat = new Map()
for (const m of fresh) {
  const arr = byChat.get(m.c) || []
  arr.push(m)
  byChat.set(m.c, arr)
}
const byId = new Map(idx.sessions.map((s) => [String(s.chat), s]))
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
}
const sessions = [...byId.values()].sort((a, b) => b.last - a.last)
writeFileSync(INDEX, JSON.stringify({ ...idx, builtAt: Date.now(), source: srcMtime, total: sessions.reduce((a, s) => a + s.count, 0), sessions }))
log(`updated chats=${byChat.size} total=${sessions.reduce((a, s) => a + s.count, 0)}`)
