// 看门狗式全量扫描：子进程卡住就杀掉、后退一段 cursor 重试
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync, rmSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CACHE, V2, SCAN } from './config.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TIMEOUT = 150000
const SKIP = 200000000000000000n // 卡住时后退的 rowid 跨度

const log = (...a) => console.log('[scan]', ...a)

function runOnce(table) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(HERE, 'qqscan.mjs'), table, CKPT, OUT], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let finished = false
    let timer = null
    const arm = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { if (!finished) { finished = true; try { child.kill('SIGKILL') } catch { } ; resolve({ ok: false, timeout: true, out }) } }, TIMEOUT)
    }
    arm()
    child.stdout.on('data', (d) => { out += d.toString(); arm() })
    child.on('exit', (code) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve({ ok: code === 0, timeout: false, out })
    })
    child.on('error', (e) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve({ ok: false, timeout: false, out: e.message })
    })
  })
}

async function main() {
  mkdirSync(SCAN, { recursive: true })
  if (!existsSync(CKPT)) writeFileSync(CKPT, '')
  const gaps = []
  for (let round = 0; round < 200; round++) {
    const before = existsSync(CKPT) ? readFileSync(CKPT, 'utf8').trim() : ''
    if (before === '0') break
    log(`round ${round} from cursor ${before || '(max)'}`)
    const r = await runOnce('group_msg_table')
    const after = existsSync(CKPT) ? readFileSync(CKPT, 'utf8').trim() : ''
    if (r.ok) { log('done'); break }
    log(`stalled/timeout at ${before} -> ${after}, skip back ${SKIP}`)
    gaps.push({ at: after || before, reason: 'timeout' })
    const cur = after && after !== '0' ? BigInt(after) : (before ? BigInt(before) : 0n)
    const next = cur - SKIP
    writeFileSync(CKPT, next > 0n ? next.toString() : '0')
  }
  const size = existsSync(OUT) ? statSync(OUT).size : 0
  log(`scan finished out=${(size / 1048576).toFixed(1)}MB gaps=${gaps.length}`)
  writeFileSync(join(SCAN, 'gaps.json'), JSON.stringify(gaps))
}

await main()
