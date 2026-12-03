// 抢救 c2c（私聊）消息：分块读取，坏块跳过，不因单块失败整表放弃
import { DatabaseSync } from 'node:sqlite'
import { openSync, writeSync, closeSync } from 'node:fs'
import { parseRow } from './qqparse.mjs'
import { PLAIN, SCAN } from './config.mjs'

const db = new DatabaseSync(PLAIN, { readOnly: true })

const one = (sql) => { try { return db.prepare(sql).get() } catch { return null } }
const a = one('SELECT CAST(rowid AS TEXT) r FROM c2c_msg_table ORDER BY rowid ASC LIMIT 1')
const b = one('SELECT CAST(rowid AS TEXT) r FROM c2c_msg_table ORDER BY rowid DESC LIMIT 1')
if (!a || !b) { console.log('[c2c] bounds unavailable'); process.exit(1) }
const lo = BigInt(a.r)
const hi = BigInt(b.r)
console.log('[c2c] range', lo.toString(), '..', hi.toString())

const STEP = 2000
const fd = openSync(OUT, 'w')
let n = 0
let bad = 0
let cursor = lo
const stmtSql = `SELECT CAST(rowid AS TEXT) r, CAST("40021" AS TEXT) x, CAST("40002" AS TEXT) y,
  CAST("40001" AS TEXT) id, "40050" ts, "40003" type, CAST("40093" AS TEXT) nm, "40800" body
  FROM c2c_msg_table WHERE rowid >= CAST(? AS INTEGER) ORDER BY rowid ASC LIMIT ${STEP}`

// keyset 分页：每次从上一个 rowid 之后继续；遇到坏块就往后跳一段
while (cursor <= hi) {
  let rows
  try {
    rows = db.prepare(stmtSql).all(cursor.toString())
  } catch {
    bad++
    cursor = cursor + 1000000n
    continue
  }
  if (!rows.length) break
  for (const r of rows) {
    const chat = (r.x && r.x !== '0' ? r.x : r.y) || ''
    if (!chat || chat === '0') continue
    const info = parseRow(r.body ? Buffer.from(r.body) : null, r.nm, r.type)
    writeSync(fd, JSON.stringify({ c: chat, i: r.id, t: r.ts, y: r.type, s: info.uid, n: info.name, x: info.text }) + '\n')
    n++
  }
  const last = BigInt(rows[rows.length - 1].r)
  cursor = last + 1n
}
closeSync(fd)
console.log(`[c2c] done n=${n} badChunks=${bad}`)
