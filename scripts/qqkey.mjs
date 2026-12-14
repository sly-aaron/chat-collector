#!/usr/bin/env node
/**
 * qqkey — 找 QQ NT 的 DB key 并自校验。
 *
 * 本地库布局：
 *   文件 = [1024B 自定义头][16B salt][page2][page3]…
 *   页   = [page1 前 16B 是 salt][密文][16B IV][32B tag]
 *   key  = PBKDF2-HMAC-SHA512(passphrase, salt, 4000, 32)，AES-256-CBC
 *
 * 用法：
 *   node qqkey.mjs --key "16字符" --db "<nt_msg.db>"
 *   node qqkey.mjs --scan --db "<nt_msg.db>"        # 扫 QQ 进程内存里的候选
 */
import { openSync, readSync, closeSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const flag = (n, d) => {
  const i = args.indexOf(n)
  return i >= 0 && args[i + 1] ? args[i + 1] : d
}
const has = (f) => args.includes(f)

const HEADER = 1024
const PAGE = 4096
const TAIL = 48

function readPage1(dbPath) {
  const fd = openSync(dbPath, 'r')
  const buf = Buffer.alloc(HEADER + PAGE)
  try {
    readSync(fd, buf, 0, buf.length, 0)
  } finally {
    closeSync(fd)
  }
  return buf.subarray(HEADER, HEADER + PAGE)
}

/** 解密 page1 并检查 SQLite 头字段。 */
function validate(page1, keyStr) {
  const salt = page1.subarray(0, 16)
  const ctStart = 16
  const ctEnd = PAGE - TAIL
  try {
    const encKey = pbkdf2Sync(Buffer.from(keyStr, 'utf8'), salt, 4000, 32, 'sha512')
    const iv = page1.subarray(ctEnd, ctEnd + 16)
    const d = createDecipheriv('aes-256-cbc', encKey, iv)
    d.setAutoPadding(false)
    const plain = Buffer.concat([d.update(page1.subarray(ctStart, ctEnd)), d.final()])
    if (plain.readUInt16BE(0) !== PAGE) return null
    const pageType = plain[84]
    if (![2, 5, 10, 13].includes(pageType)) return null
    return 'qq-aes-cbc-4000'
  } catch {
    return null
  }
}

function scanAscii(procName, minLen, maxLen, max = 1200) {
  const script = join(HERE, 'memoryscan.ps1')
  const out = execFileSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-ProcessName', procName, '-MinRun', String(minLen), '-MaxRun', String(maxLen), '-AllProcesses'],
    { encoding: 'utf8', windowsHide: true, timeout: 900000 },
  )
  const re = new RegExp(`^[\\x20-\\x7e]{${minLen},${maxLen}}$`)
  const cands = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => re.test(l))
  return [...new Set(cands)].slice(0, max)
}

function main() {
  const db = flag('--db', process.env.QQ_DB_PATH || '')
  if (!existsSync(db)) {
    console.error('nt_msg.db not found:', db)
    process.exit(2)
  }
  const page1 = readPage1(db)
  console.log('salt:', page1.subarray(0, 16).toString('hex'))

  let key = flag('--key', '')
  if (!key && has('--scan')) {
    console.log('扫描 QQ.exe 内存…')
    const cands = scanAscii('QQ', 12, 32)
    console.log('候选:', cands.length)
    for (const c of cands) {
      if (validate(page1, c)) {
        key = c
        break
      }
    }
    if (!key) {
      console.log('未命中。可直接用外部工具（tools/qqkey）取 key 后 --key 传入。')
      process.exit(3)
    }
  }

  if (!key) {
    console.error('需要 --key 或 --scan')
    process.exit(2)
  }
  const mode = validate(page1, key)
  console.log('校验:', mode || '失败')
  if (!mode) process.exit(4)
  console.log(JSON.stringify({ qq: flag('--qq', '1816388260'), key, db_path: db }))
}

main()
