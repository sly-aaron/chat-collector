// 统一配置：路径与密钥都从环境变量 / archive 读取，源码里不出现本机绝对路径或密钥。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 向上找项目根：含 archive/ 或 .cache/ 的那一层（兼容仓库布局与 tools/ 布局） */
function findRoot(start) {
  let d = start
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(d, 'archive')) || existsSync(join(d, '.cache'))) return d
    d = dirname(d)
  }
  return resolve(start, '..')
}

export const REPO_ROOT = findRoot(dirname(fileURLToPath(import.meta.url)))
export const CACHE = join(REPO_ROOT, '.cache', 'qq')
export const V2 = join(CACHE, 'v2')
export const MSGDIR = join(V2, 'msgs')
export const INDEX = join(V2, 'index.json')
export const SCAN = join(V2, 'scan')
export const PLAIN = join(CACHE, 'nt_msg.plain.db')
export const ARCHIVE = join(REPO_ROOT, 'archive')

const readJson = (p, d = null) => {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return d }
}

/** QQ 主库路径：QQ_DB_PATH > archive/tokens.json:qqDb */
export function qqDbPath() {
  if (process.env.QQ_DB_PATH) return process.env.QQ_DB_PATH
  const t = readJson(join(ARCHIVE, 'tokens.json'), {})
  if (t.qqDb) return t.qqDb
  throw new Error('未配置 QQ 数据库路径：设置 QQ_DB_PATH，或在 archive/tokens.json 里写 "qqDb"')
}

export function qqDbSibling(name) {
  return join(dirname(qqDbPath()), name)
}

/** QQ DB key：QQ_DB_KEY > archive/qq-key.txt > archive/accounts.json */
export function qqKey() {
  if (process.env.QQ_DB_KEY) return process.env.QQ_DB_KEY.trim()
  const txt = join(ARCHIVE, 'qq-key.txt')
  if (existsSync(txt)) {
    const v = readFileSync(txt, 'utf8').trim()
    if (v) return v
  }
  const acc = readJson(join(ARCHIVE, 'accounts.json'), [])
  const hit = Array.isArray(acc) ? acc.find((a) => a.platform === 'qq' && a.key) : null
  if (hit) return hit.key
  throw new Error('未配置 QQ 密钥：设置 QQ_DB_KEY，或写入 archive/qq-key.txt')
}

/** 自己的 QQ 号：QQ_UIN > archive/tokens.json:qq */
export function qqUin() {
  if (process.env.QQ_UIN) return String(process.env.QQ_UIN)
  const t = readJson(join(ARCHIVE, 'tokens.json'), {})
  return t.qq ? String(t.qq) : ''
}
