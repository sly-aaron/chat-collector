// 生成 uid -> {n: 昵称, uin: QQ号} 映射
import { DatabaseSync } from 'node:sqlite'
import { existsSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { decryptTo } from './qqdec.mjs'
import { qqDbPath, qqKey, CACHE, V2 } from './config.mjs'


if (!existsSync(join(CACHE, 'group_info.plain.db')) || statSync(qqDbPath().replace(/nt_msg\.db$/, 'group_info.db')).mtimeMs > statSync(join(CACHE, 'group_info.plain.db')).mtimeMs + 500) decryptTo(qqDbPath().replace(/nt_msg\.db$/, 'group_info.db'), join(CACHE, 'group_info.plain.db'), qqKey())
const db = new DatabaseSync(join(CACHE, 'group_info.plain.db'), { readOnly: true })
const map = {}
let n = 0
for (const r of db.prepare(`SELECT "1000" uid, "1002" uin, "20002" nick, "64003" card FROM group_member3`).all()) {
  if (!r.uid) continue
  const name = String(r.card || r.nick || '').trim()
  const uin = r.uin ? String(r.uin) : ''
  if (!name && !uin) continue
  map[r.uid] = { n: name, uin }
  n++
}
writeFileSync(OUT, JSON.stringify(map))
console.log('[members] uid entries:', n)
