#!/usr/bin/env node
/**
 * backfill-media — 给归档里已有的图片消息补上 mid/tb（解图片需要的 dat 名与表名）。
 *
 * 之前同步时没存这两个字段，这里从 WePort API 重新拉一遍，
 * 按 (时间|发送者|正文) 匹配，把 mid/tb 补回 JSONL。只改本地归档。
 *
 *   node tools/backfill-media.mjs <sessionId> [--base http://127.0.0.1:5031/api]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ARCHIVE = join(HERE, '..', 'archive')
const manifest = JSON.parse(readFileSync(join(ARCHIVE, 'manifest.json'), 'utf8'))

const args = process.argv.slice(2)
const sessionId = args[0]
const base = (args.indexOf('--base') >= 0 ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:5031/api').replace(/\/+$/, '')
if (!sessionId) {
  console.error('usage: node backfill-media.mjs <sessionId>')
  process.exit(2)
}

const entry = manifest.sessions.find((s) => s.sessionId === sessionId)
if (!entry) {
  console.error('session not in archive:', sessionId)
  process.exit(2)
}
const file = join(ARCHIVE, entry.file)

const api = async (path) => {
  const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(60000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`)
  return res.json()
}

const typeName = (t) => (t === 3 ? 'image' : t === 5 ? 'emoji' : t === 2 ? 'voice' : 'text')
const when = (ts) => {
  const d = new Date((ts + 8 * 3600) * 1000)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

// pull everything from WePort (new -> old pages)
const map = new Map()
let offset = 0
for (;;) {
  const data = await api(`/messages?session=${encodeURIComponent(sessionId)}&limit=2000&offset=${offset}`)
  const batch = data.messages || []
  if (!batch.length) break
  for (const m of batch) {
    if (!m.imageDatName) continue
    const ts = Number(m.createTime) || 0
    const t = typeName((m.localType >>> 0) & 0xffff)
    const key = `${when(ts)}|${m.senderDisplayName || m.senderUsername}|${t}`
    map.set(key, { mid: String(m.imageDatName), tb: String(m._table_name || '') })
  }
  offset = Number.isFinite(Number(data.nextOffset)) ? Number(data.nextOffset) : offset + batch.length
  if (data.hasMore !== true) break
}

const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
let patched = 0
for (const r of rows) {
  if (r.mid) continue
  if (r.ty !== 3 && r.ty !== 5) continue
  const t = r.ty === 3 ? 'image' : 'emoji'
  const hit = map.get(`${when(r.t)}|${r.s}|${t}`)
  if (hit) {
    r.mid = hit.mid
    r.tb = hit.tb
    patched += 1
  }
}
writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
console.log(`patched ${patched} / ${rows.length} rows in ${entry.title}`)
