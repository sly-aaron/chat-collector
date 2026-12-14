// 拆分过大的 ChatLab 段落，避免「批量总结话题」因单段消息过多而失败。
// 用法（ChatLab 必须完全退出）:
//   node chatlab-split.mjs --db <remote_xxx.db> [--max 800] [--chunk 400]
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync } from 'node:fs'

const args = process.argv.slice(2)
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const dbPath = argOf('--db', '')
const MAX = Number(argOf('--max', 800))
const CHUNK = Number(argOf('--chunk', 400))
if (!dbPath || !existsSync(dbPath)) { console.error('usage: node chatlab-split.mjs --db <remote_xxx.db>'); process.exit(2) }

const backup = dbPath + '.bak-split-' + Date.now()
copyFileSync(dbPath, backup)
console.log('[split] backup ->', backup)

const db = new DatabaseSync(dbPath)
const segs = db.prepare('SELECT id, message_count FROM segment WHERE message_count > ? ORDER BY id').all(MAX)
console.log(`[split] oversized segments: ${segs.length} (max=${MAX}, chunk=${CHUNK})`)

const updSeg = db.prepare('UPDATE segment SET start_ts=?, end_ts=?, message_count=?, summary=NULL, summary_message_count=NULL WHERE id=?')
const insSeg = db.prepare('INSERT INTO segment (start_ts, end_ts, message_count, is_manual, summary) VALUES (?,?,?,1,NULL)')
const updCtx = db.prepare('UPDATE message_context SET segment_id=? WHERE message_id=?')

let created = 0
db.exec('BEGIN')
try {
  for (const s of segs) {
    const rows = db.prepare(`SELECT m.id, m.ts FROM message_context c JOIN message m ON m.id = c.message_id
      WHERE c.segment_id = ? ORDER BY m.ts, m.id`).all(s.id)
    if (rows.length <= CHUNK) continue
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK)
      const start = part[0].ts
      const end = part[part.length - 1].ts
      let segId
      if (i === 0) { updSeg.run(start, end, part.length, s.id); segId = s.id }
      else { segId = Number(insSeg.run(start, end, part.length).lastInsertRowid); created++ }
      const stmt = db.prepare('UPDATE message_context SET segment_id=? WHERE message_id=?')
      for (const p of part) stmt.run(segId, p.id)
    }
  }
  db.exec('COMMIT')
  console.log(`[split] done, new segments: ${created}`)
} catch (e) {
  db.exec('ROLLBACK')
  console.error('[split] failed, rolled back:', e.message)
  process.exit(1)
}

const st = db.prepare('SELECT count(*) c, max(message_count) mx FROM segment').get()
console.log(`[split] segments=${st.c} max_message_count=${st.mx}`)
