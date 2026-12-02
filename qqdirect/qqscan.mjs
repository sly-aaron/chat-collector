// 扫描工人：从 checkpoint 的 rowid 开始，keyset 分页向前，边扫边写、边更新 checkpoint
import { DatabaseSync } from 'node:sqlite'
import { openSync, writeSync, closeSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { parseRow } from './qqparse.mjs'
import { PLAIN } from './config.mjs'

const [, , table, ckptPath, outPath, dir] = process.argv
const ASC = dir === 'asc'
const db = new DatabaseSync(PLAIN, { readOnly: true })

let cursor = existsSync(ckptPath) ? readFileSync(ckptPath, 'utf8').trim() : ''
if (!cursor) {
  const fn = ASC ? 'min' : 'max'
  const m = db.prepare(`SELECT CAST(${fn}(rowid) AS TEXT) m FROM ${table}`).get().m
  cursor = ASC ? (BigInt(m) - 1n).toString() : m
}
const fd = openSync(outPath, 'a')
let n = 0
let pages = 0
let skips = 0
const PAGE = 5000

while (cursor && cursor !== '0') {
  let rows
  try {
    const cmp = ASC ? '>' : '<'
    const order = ASC ? 'ASC' : 'DESC'
    rows = db.prepare(`SELECT CAST(rowid AS TEXT) r, CAST("40021" AS TEXT) a, CAST("40027" AS TEXT) b,
      CAST("40001" AS TEXT) id, "40050" ts, "40003" type, CAST("40093" AS TEXT) nm, "40800" body
      FROM ${table} WHERE rowid ${cmp} CAST(? AS INTEGER) ORDER BY rowid ${order} LIMIT ${PAGE}`).all(cursor)
  } catch (e) {
    // 坏页：跳过后继续
      const next = ASC ? BigInt(cursor) + 100000000000000000n : BigInt(cursor) - 100000000000000000n
    cursor = next > 0n ? next.toString() : '0'
    console.error('[qqscan] skip bad region at ' + cursor + ': ' + e.message)
    continue
  }
  if (!rows.length) { cursor = '0'; break }
  for (const r of rows) {
    const chat = (r.a && r.a !== '0' ? r.a : r.b) || ''
    if (!chat || chat === '0') continue
    const info = parseRow(r.body ? Buffer.from(r.body) : null, r.nm, r.type)
    writeSync(fd, JSON.stringify({ c: chat, i: r.id, t: r.ts, y: r.type, s: info.uid || '', n: info.name || '', x: info.text || '' }) + '\n')
    n++
  }
  cursor = rows[rows.length - 1].r
  if (rows.length < PAGE) { cursor = '0'; break }
  pages++
  if (pages % 20 === 0) writeFileSync(ckptPath, cursor)
  if (n % 50000 < PAGE) console.log(JSON.stringify({ n, cursor }))
}
writeFileSync(ckptPath, '0')
closeSync(fd)
console.log(JSON.stringify({ done: true, n, skips, cursor: '0' }))
