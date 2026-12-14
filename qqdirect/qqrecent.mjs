// QQ 直读补丁层：只抓 qqflow 索引停点（cap）之后的新消息。
// 用 rowid 从尾部向前 keyset 扫描，避开损坏的 btree 聚合。
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { decryptTo } from './qqdec.mjs'
import { qqDbPath, qqKey, CACHE, PLAIN } from './config.mjs'
import { extractText } from './qqparse.mjs'

const CACHE_FILE = join(CACHE, 'recent.json')
const log = (...a) => console.log('[qqrecent]', ...a)

function ensurePlain() {
  mkdirSync(CACHE, { recursive: true })
  const need = !existsSync(PLAIN) || statSync(qqDbPath()).mtimeMs > statSync(PLAIN).mtimeMs + 500
  if (need) {
    const t0 = Date.now()
    const pages = decryptTo(qqDbPath(), PLAIN, qqKey())
    log(`decrypt pages=${pages} in ${Date.now() - t0}ms`)
  }
}

function scanNew(db, cap) {
  const out = []
  let cursor = null
  let scanned = 0
  let consecutiveOld = 0
  for (let i = 0; i < 4000; i++) {
    let rows
    try {
      const base = `SELECT CAST(rowid AS TEXT) r, CAST("40021" AS TEXT) chat, CAST("40027" AS TEXT) chat2,
        "40050" ts, "40003" type, CAST("40001" AS TEXT) id, CAST("40012" AS TEXT) uid,
        CAST("40093" AS TEXT) name, "40800" body FROM group_msg_table`
      rows = cursor
        ? db.prepare(base + ' WHERE rowid < ? ORDER BY rowid DESC LIMIT 500').all(cursor)
        : db.prepare(base + ' ORDER BY rowid DESC LIMIT 500').all()
    } catch (e) {
      if (!cursor) break
      cursor = (BigInt(cursor) - 20000n).toString()
      continue
    }
    if (!rows.length) break
    for (const r of rows) {
      scanned++
      const chat = r.chat || r.chat2
      if (r.ts > cap) {
        consecutiveOld = 0
        if (!chat) continue
        const bodyBuf = r.body ? Buffer.from(r.body) : null
        const parts = bodyBuf ? extractText(bodyBuf) : []
        const rawText = bodyBuf ? bodyBuf.toString('utf8') : ''
        const uidM = rawText.match(/u_[A-Za-z0-9_-]{8,}/)
        let name = String(r.name || '').trim()
        if (!name || /^\d+$/.test(name)) {
          const cand = String(parts[0] || '').trim()
          if (cand && cand.length <= 24 && !/^u_/.test(cand) && !/^\d+$/.test(cand)) name = cand
        }
        let content = parts.join(' ')
        content = content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
        if (name && content.startsWith(name)) content = content.slice(name.length).trim()
        for (const u of (content.match(/u_[A-Za-z0-9_-]{6,}/g) || [])) content = content.split(u).join(' ')
        content = content.replace(/\b[a-z]+_(str|img_url|url|type)\d*\b/gi, ' ').replace(/\b(nick_str|uin_str|gtip|align|center)\b/gi, ' ')
        content = content.replace(/https?:\/\/\S+/g, (m) => m)
        content = content.replace(/\b\d{6,}\b/g, ' ')
        content = content.replace(/\s+/g, ' ').trim()
        out.push({ chat, id: r.id, ts: r.ts, type: r.type, uid: uidM ? uidM[0] : '', name, t: content })
      } else {
        consecutiveOld++
      }
    }
    if (consecutiveOld > 5000) break
    cursor = rows[rows.length - 1].r
  }
  return { msgs: out, scanned }
}


function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

function cleanContent(parts, fallbackName) {
  let text = parts.join(' ')
  text = text.replace(/<[^>]*>/g, ' ')
  text = decodeEntities(text)
  text = text.replace(/\s+/g, ' ').trim()
  // 去掉开头重复的昵称
  if (fallbackName && text.startsWith(fallbackName)) text = text.slice(fallbackName.length).trim()
  const uidMatch = text.match(/u_[A-Za-z0-9_-]{6,}/g)
  if (uidMatch) {
    for (const u of uidMatch) text = text.split(u).join(' ')
    text = text.replace(/\s+/g, ' ').trim()
  }
  return text
}

export function recentOverlay(cap, { maxAgeMs = 5 * 60 * 1000 } = {}) {
  try {
    if (existsSync(CACHE_FILE)) {
      const c = JSON.parse(readFileSync(CACHE_FILE, 'utf8'))
      if (cap <= 0) return c
      if (c.cap === cap && Date.now() - c.builtAt < maxAgeMs) return c
    }
  } catch { }
  if (cap <= 0) return { cap: 0, builtAt: 0, scanned: 0, sessions: [], msgs: [] }
  ensurePlain()
  const db = new DatabaseSync(PLAIN, { readOnly: true })
  const t0 = Date.now()
  const { msgs, scanned } = scanNew(db, cap)
  const sessions = new Map()
  for (const m of msgs) {
    const s = sessions.get(m.chat) || { chat: m.chat, count: 0, last: 0 }
    s.count++
    if (m.ts > s.last) s.last = m.ts
    sessions.set(m.chat, s)
  }
  const data = { cap, builtAt: Date.now(), scanned, sessions: [...sessions.values()], msgs }
  try { writeFileSync(CACHE_FILE, JSON.stringify(data)) } catch { }
  log(`scanned=${scanned} new=${msgs.length} chats=${sessions.size} in ${Date.now() - t0}ms`)
  return data
}

if (process.argv[1] && process.argv[1].endsWith('qqrecent.mjs')) {
  const cap = Number(process.argv[2] || 1795445568)
  const d = recentOverlay(cap, { maxAgeMs: 0 })
  log(`chats=${d.sessions.length} msgs=${d.msgs.length}`)
  for (const s of d.sessions.sort((a, b) => b.count - a.count).slice(0, 8)) log(`  ${s.chat} ${s.count} ${new Date(s.last * 1000).toLocaleString('zh-CN')}`)
  for (const m of d.msgs.slice(-3)) log(`  sample ${m.chat} ${new Date(m.ts * 1000).toLocaleTimeString('zh-CN')} ${m.t.slice(0, 50)}`)
}
