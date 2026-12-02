import { createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { openSync, readSync, closeSync, existsSync, statSync, writeSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const HEADER = 1024
const PAGE = 4096
const TAIL = 48
const MAGIC = Buffer.from('SQLite format 3\u0000', 'binary')

export function decryptTo(srcPath, outPath, keyStr) {
  const size = statSync(srcPath).size
  const pages = Math.floor((size - HEADER) / PAGE)
  mkdirSync(dirname(outPath), { recursive: true })
  const fdIn = openSync(srcPath, 'r')
  const fdOut = openSync(outPath, 'w')
  try {
    const first = Buffer.alloc(PAGE)
    readSync(fdIn, first, 0, PAGE, HEADER)
    const salt = first.subarray(0, 16)
    const enc = pbkdf2Sync(Buffer.from(keyStr, 'utf8'), salt, 4000, 32, 'sha512')
    const write = (buf, isFirst) => {
      const iv = buf.subarray(PAGE - TAIL, PAGE - TAIL + 16)
      const ct = isFirst ? buf.subarray(16, PAGE - TAIL) : buf.subarray(0, PAGE - TAIL)
      const d = createDecipheriv('aes-256-cbc', enc, iv)
      d.setAutoPadding(false)
      const plain = Buffer.concat([d.update(ct), d.final()])
      return isFirst ? Buffer.concat([MAGIC, plain, Buffer.alloc(TAIL)]) : Buffer.concat([plain, Buffer.alloc(TAIL)])
    }
    writeSync(fdOut, write(first, true))
    const pageBuf = Buffer.alloc(PAGE)
    for (let i = 1; i < pages; i++) {
      const n = readSync(fdIn, pageBuf, 0, PAGE, HEADER + i * PAGE)
      if (n < PAGE) break
      writeSync(fdOut, write(pageBuf, false))
    }
    return pages
  } finally {
    closeSync(fdIn)
    closeSync(fdOut)
  }
}
