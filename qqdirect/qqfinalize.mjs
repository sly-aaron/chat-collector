// 汇总扫描结果 -> v2 索引（per-session jsonl + index.json）
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { decryptTo } from './qqdec.mjs'
import { qqDbPath, qqKey, CACHE, V2, SCAN, MSGDIR, INDEX } from './config.mjs'

const log = (...a) => console.log('[finalize]', ...a)

function groupNames() {
  const map = new Map()
  try {
    const gsrc = qqDbPath().replace(/nt_msg\.db$/, 'group_info.db')
    const gout = join(CACHE, 'group_info.plain.db')
    if (!existsSync(gout) || statSync(gsrc).mtimeMs > statSync(gout).mtimeMs + 500) decryptTo(gsrc, gout, qqKey())
    const gdb = new DatabaseSync(gout, { readOnly: true })
    for (const r of gdb.prepare('SELECT CAST("60001" AS TEXT) code, "60007" name FROM group_list').all()) {
      if (r.code && r.name) map.set(r.code, r.name)
    }
  } catch (e) { log('names failed', e.message) }
  return map
}

const t0 = Date.now()
mkdirSync(MSGDIR, { recursive: true })
const names = groupNames()
const byChat = new Map()
let total = 0
for (const f of readdirSync(SCAN)) {
  if (!f.endsWith('.jsonl')) continue
  const text = readFileSync(join(SCAN, f), 'utf8')
  let i = 0
  for (const line of text.split('\n')) {
    if (!line) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (!o.t || o.t <= 0) continue
    const arr = byChat.get(o.c) || []
    arr.push(o)
    byChat.set(o.c, arr)

    total++
    if (++i % 200000 === 0) log(`${f} parsed=${i}`)
  }
  log(`${f} done lines=${i}`)
}
log(`parsed total=${total} chats=${byChat.size}`)

const sessions = []
for (const [chat, arr0] of byChat) {
  const uniq = new Map()
  for (const o of arr0) uniq.set(o.i, o)
  const arr = [...uniq.values()].sort((a, b) => (a.t || 0) - (b.t || 0))
  const kind = chat.startsWith('u_') ? 'private' : 'group'
  writeFileSync(join(MSGDIR, encodeURIComponent(chat) + '.jsonl'), arr.map((o) => JSON.stringify({ id: o.i, ts: o.t, type: o.y, s: o.s, n: o.n, t: o.x })).join('\n'))
  sessions.push({
    chat,
    name: names.get(chat) || (kind === 'private' ? 'QQ ' + chat : 'QQ群 ' + chat),
    kind,
    count: arr.length,
    first: arr[0]?.t || 0,
    last: arr[arr.length - 1]?.t || 0,
  })
}
sessions.sort((a, b) => b.last - a.last)
const totalMsgs = sessions.reduce((a, s) => a + s.count, 0)
writeFileSync(INDEX, JSON.stringify({ version: 2, builtAt: Date.now(), source: statSync(qqDbPath()).mtimeMs, total: totalMsgs, sessions }))
log(`index v2 sessions=${sessions.length} total=${totalMsgs} in ${Math.round((Date.now() - t0) / 1000)}s`)
