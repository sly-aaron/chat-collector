// ChatLab 远程数据源桥（每个平台一个实例，实时代理采集器）
//   微信: node tools/bridge.mjs --platform wechat --port 5034
//   QQ:   node tools/bridge.mjs --platform qq     --port 5035
import { createServer } from 'node:http'
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recentOverlay } from '../qqdirect/qqrecent.mjs'
import { loadIndexV2, messagesV2 } from '../qqdirect/qqrebuild.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const archive = join(here, '..', 'archive')
const tokens = JSON.parse(readFileSync(join(archive, 'tokens.json'), 'utf8'))
const appCfg = (() => { try { return JSON.parse(readFileSync(join(archive, 'app.json'), 'utf8')) } catch { return {} } })()

const args = process.argv.slice(2)
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const platform = argOf('--platform', 'wechat')
const isWx = platform === 'wechat'
const port = Number(argOf('--port', isWx ? 5034 : 5035))
const base = (isWx ? 'http://127.0.0.1:' + (appCfg.weflowPort || 5036) : 'http://127.0.0.1:' + (appCfg.qqflowPort || 5037)).replace(/\/+$/, '')
const token = isWx ? tokens.weflow || '' : tokens.qqflow || ''
const selfUin = String(tokens.qq || '')
const host = '127.0.0.1'

// ---------- 本地头像 ----------
let qqAvatarMap = new Map()
try {
  const raw = JSON.parse(readFileSync(join(archive, 'qq-avatars.json'), 'utf8'))
  if (raw && raw.users) for (const [uid, url] of Object.entries(raw.users)) qqAvatarMap.set(uid, url)
  if (raw && raw.groups) for (const [gid, url] of Object.entries(raw.groups)) qqAvatarMap.set('g' + gid, url)
} catch { }
let qqMemberMap = new Map()
let qqUinMap = new Map()
try {
  const m = JSON.parse(readFileSync(join(archive, '..', '.cache', 'qq', 'v2', 'members.json'), 'utf8'))
  for (const [uid, v] of Object.entries(m)) {
    if (typeof v === 'string') { qqMemberMap.set(uid, v); continue }
    if (v && v.n) qqMemberMap.set(uid, v.n)
    if (v && v.uin) qqUinMap.set(uid, String(v.uin))
  }
} catch { }
const avatarMap = new Map()
const avatarData = new Map()
try {
  for (const f of readdirSync(join(archive, 'avatars'))) {
    if (f.startsWith('.')) continue
    const ext = extname(f).toLowerCase()
    if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) continue
    avatarMap.set(f.slice(0, -ext.length).toLowerCase(), join(archive, 'avatars', f))
  }
} catch { }

const avatarOf = (id) => {
  if (!id) return undefined
  const p = avatarMap.get(String(id).toLowerCase())
  if (!p) return undefined
  if (avatarData.has(p)) return avatarData.get(p)
  try {
    const buf = readFileSync(p)
    const ext = extname(p).toLowerCase()
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg'
    const uri = `data:${mime};base64,` + buf.toString('base64')
    avatarData.set(p, uri)
    return uri
  } catch { return undefined }
}

// ---------- 链接/文件正文缓存（聊天记录合并、链接标题、文件名） ----------
const cacheDir = join(archive, 'link-cache')
try { mkdirSync(cacheDir, { recursive: true }) } catch { }
const linkCache = new Map() // sessionId -> { map: {id: text}, scanned: n }
const scanning = new Map()

const loadCache = (sid) => {
  if (linkCache.has(sid)) return linkCache.get(sid)
  let obj = { map: {}, scanned: 0 }
  try {
    const p = join(cacheDir, encodeURIComponent(sid) + '.json')
    if (existsSync(p)) obj = JSON.parse(readFileSync(p, 'utf8'))
  } catch { }
  linkCache.set(sid, obj)
  return obj
}
const saveCache = (sid, obj) => {
  try { writeFileSync(join(cacheDir, encodeURIComponent(sid) + '.json'), JSON.stringify(obj)) } catch { }
}

const enrichSession = async (sid, pages = 100) => {
  if (scanning.has(sid)) return scanning.get(sid)
  const job = (async () => {
    const c = loadCache(sid)
    for (let i = 0; i < pages; i++) {
      const off = c.scanned
      let data
      try {
        data = await call(`/api/v1/messages?talker=${encodeURIComponent(sid)}&limit=500&offset=${off}`)
      } catch { break }
      const rows = data.messages || []
      if (!rows.length) break
      for (const r of rows) {
        const id = String(r.serverId || r.localId || '')
        const t = Number(r.baseType || r.localType || 0)
        if (!id) continue
        if (r.parsedContent && (t === 49 || t === 7 || t === 25)) {
          c.map[id] = unescapeXml(String(r.parsedContent)).slice(0, 800)
        }
      }
      c.scanned = off + rows.length
      saveCache(sid, c)
      if (rows.length < 500) break
    }
    return c
  })()
  scanning.set(sid, job)
  try { return await job } finally { scanning.delete(sid) }
}


const unescapeXml = (s) =>
  String(s)
    .replace(/&#x20;/gi, ' ')
    .replace(/&#x0A;/gi, '\n')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")


// ---------- QQ 头像：把 http(s) 头像转成 data URI（ChatLab 不加载远程图片） ----------
const qqAvatarData = new Map()
async function ensureQqAvatar(uid) {
  if (!uid) return undefined
  if (qqAvatarData.has(uid)) return qqAvatarData.get(uid)
  let url = qqAvatarMap.get(uid) || qqAvatarMap.get('g' + uid)
  const uin = qqUinMap.get(uid)
  if (uin) url = `https://q1.qlogo.cn/g?b=sdk&nk=${uin}&s=100`
  if (!url || !/^https?:/i.test(url)) { qqAvatarData.set(uid, undefined); return undefined }
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) })
    if (!r.ok) throw new Error('http ' + r.status)
    const buf = Buffer.from(await r.arrayBuffer())
    const ct = r.headers.get('content-type') || 'image/jpeg'
    const uri = `data:${ct.split(';')[0]};base64,` + buf.toString('base64')
    qqAvatarData.set(uid, uri)
    return uri
  } catch {
    qqAvatarData.set(uid, undefined)
    return undefined
  }
}

// 把「拍一拍」这类 nudge JSON / 资源链接整理成可读文本
function tidyContent(text) {
  let s = String(text || '')
  if (!s) return s
  const hasNudge = /nudgeMock|nudgeeffect|nudgeMall|"items"\s*:/.test(s)
  if (hasNudge) {
    const action = (s.match(/(拍了拍|戳了戳|舔了舔|抱了抱|摸了摸|点了点|捏了捏|锤了锤)/) || [])[1] || '拍了拍'
    const target = (s.match(/"txt"\s*:\s*"([^"]{1,24})"/) || [])[1] || ''
    let who = (s.match(/^([^\s"{<]{1,24})\s/) || [])[1] || ''
    if (/^\d+$/.test(who)) who = ''
    const parts = [who]
    if (target && target !== action) parts.push(target)
    parts.push(action)
    const body = parts.filter(Boolean).join(' ')
    return ('[拍一拍] ' + body).replace(/\s+/g, ' ').trim()
  }
  // 去掉内嵌的 JSON 片段与 QQ 资源链接
  s = s.replace(/\{[^{}]*"type"\s*:\s*"[^"]*"[^{}]*\}/g, ' ')
  s = s.replace(/https?:\/\/(?:tianquan\.gtimg\.cn|zb\.vip\.qq\.com)\/\S+/g, ' ')
  return s.replace(/\s+/g, ' ').trim()
}

const json = (res, code, body) => {
  const buf = Buffer.from(JSON.stringify(body))
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length })
  res.end(buf)
}

const call = async (path) => {
  const r = await fetch(base + path, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(90000) })
  if (!r.ok) throw new Error('upstream ' + r.status)
  return r.json()
}

const listAll = async () => {
  const out = []
  let cursor = ''
  for (let i = 0; i < 40; i++) {
    const q = `/chatlab/sessions?limit=200${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`
    const data = await call(q)
    const arr = data.sessions || []
    out.push(...arr)
    const page = data.page || {}
    if (!page.hasMore || !page.nextCursor) break
    cursor = page.nextCursor
    if (arr.length === 0) break
  }
  return out
}

const enrichPayload = (data, sid) => {
  if (!data) return data
  const c = loadCache(sid)
  const byId = new Map()
  for (const m of data.members || []) {
    if (!m.avatar) { const a = avatarOf(m.platformId); if (a) m.avatar = a }
    if (m.platformId) byId.set(String(m.platformId), m)
  }
  for (const msg of data.messages || []) {
    if (!msg.avatar) { const a = avatarOf(msg.sender); if (a) msg.avatar = a }
    if (!msg.accountName && msg.sender) {
      const m = byId.get(String(msg.sender))
      if (m && m.accountName) msg.accountName = m.accountName
    }
    const cached = c.map[String(msg.platformMessageId || '')]
    if (cached) msg.content = cached
  }
  return data
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${host}:${port}`)
    let p = url.pathname
    if (p.startsWith('/api/v1')) p = p.slice('/api/v1'.length)
    if (p === '') p = '/'

    if (p === '/health') return json(res, 200, { ok: true, service: 'bridge-' + platform, upstream: base, time: Math.floor(Date.now() / 1000) })

    if (p === '/sessions') {
      if (!isWx) {
        const v2 = loadIndexV2()
        if (v2 && v2.sessions && v2.sessions.length) {
          const list = v2.sessions.map((s) => ({
            id: String(s.chat),
            name: s.name || String(s.chat),
            platform: 'qq',
            type: s.kind === 'private' ? 'private' : 'group',
            messageCount: s.count,
            lastMessageAt: s.last,
          }))
          try {
            const cap = list.reduce((m, s) => Math.max(m, s.lastMessageAt || 0), 0)
            const ov = recentOverlay(cap)
            const byId = new Map(list.map((s) => [s.id, s]))
            for (const o of ov.sessions) {
              const id = String(o.chat)
              if (id === '0') continue
              const cur = byId.get(id)
              if (cur) {
                cur.messageCount += o.count
                cur.lastMessageAt = Math.max(cur.lastMessageAt, o.last)
              } else {
                byId.set(id, { id, name: 'QQ ' + id, platform: 'qq', type: 'group', messageCount: o.count, lastMessageAt: o.last })
              }
            }
            return json(res, 200, { sessions: [...byId.values()] })
          } catch (e) {
            console.error('[bridge:qq] overlay on v2 failed:', e.message)
            return json(res, 200, { sessions: list })
          }
        }
      }
      const rows = await listAll()
      let sessions = rows.map((s) => ({
        id: String(s.id),
        name: s.name || String(s.id),
        platform: s.platform || platform,
        type: s.type,
        messageCount: Number(s.messageCount || 0),
        lastMessageAt: Number(s.lastMessageAt || 0),
      }))
      if (!isWx) {
        try {
          const cap = sessions.reduce((m, s) => Math.max(m, s.lastMessageAt || 0), 0)
          const ov = recentOverlay(cap)
          const byId = new Map(sessions.map((s) => [s.id, s]))
          for (const o of ov.sessions) {
            const id = String(o.chat)
            if (id === '0') continue
            const cur = byId.get(id)
            if (cur) {
              cur.messageCount += o.count
              cur.lastMessageAt = Math.max(cur.lastMessageAt, o.last)
            } else {
              byId.set(id, { id, name: 'QQ ' + id, platform: 'qq', type: 'group', messageCount: o.count, lastMessageAt: o.last })
            }
          }
          sessions = [...byId.values()]
        } catch (e) { console.error('[bridge:qq] overlay sessions failed:', e.message) }
      }
      return json(res, 200, { sessions })
    }

    const m = p.match(/^\/sessions\/([^/]+)\/messages$/)
    if (m) {
      const id = decodeURIComponent(m[1])
      let since = Number(url.searchParams.get('since') || 0)
      if (!(since > 0)) since = 1
      if (!isWx) {
        const v2 = loadIndexV2()
        if (v2 && v2.sessions && v2.sessions.some((s) => String(s.chat) === id)) {
          const limit0 = Number(url.searchParams.get('limit') || 500)
          // 首次拉取（since<=1）多给一些，避免订阅后只导入一页
          const effLimit = since <= 1 ? Math.max(limit0, 20000) : limit0
          let rows = messagesV2(id, since, effLimit + 200)
          try {
            const cap = v2.sessions.reduce((m, s) => Math.max(m, s.last || 0), 0)
            const ov = recentOverlay(cap)
            const have = new Set(rows.map((r) => String(r.id)))
            const extra = ov.msgs
              .filter((m) => String(m.chat) === id && m.ts > since && !have.has(String(m.id)))
              .map((m) => ({ id: m.id, ts: m.ts, type: m.type, s: m.uid, n: m.name, t: m.t }))
            if (extra.length) {
              rows = [...rows, ...extra].sort((a, b) => a.ts - b.ts).slice(0, effLimit)
            }
          } catch { }
          // 同秒消息不截断：把与末条同 ts 的补全
          if (rows.length > effLimit) {
            const cut = rows[effLimit - 1].ts
            let end = effLimit
            while (end < rows.length && rows[end].ts === cut) end++
            rows = rows.slice(0, end)
          }
          const page = rows.map((r) => ({
            platformMessageId: String(r.id),
            sender: r.s || r.n || '',
            accountName: r.n || qqMemberMap.get(r.s) || r.s || '',
            timestamp: r.ts,
            type: r.type,
            content: tidyContent(r.t || ''),
          }))
          // 补头像（最多 40 个发送者，带缓存）
          const uids = [...new Set(page.map((m) => m.sender).filter(Boolean))].slice(0, 120)
          await Promise.all(uids.map((u) => ensureQqAvatar(u)))
          const sessMeta = (v2.sessions || []).find((s) => String(s.chat) === id) || {}
          const memberMap = new Map()
          for (const m of page) {
            const key = m.sender || m.accountName
            if (!key || memberMap.has(key)) continue
            const av = qqAvatarData.get(m.sender)
            memberMap.set(key, { platformId: m.sender || key, accountName: m.accountName || key, avatar: av })
          }
          // ownerId 必须是成员 platformId（u_xxx），否则 ChatLab 话题生成会失败
          const selfEntry = [...qqUinMap.entries()].find(([, uin]) => String(uin) === String(selfUin))
          const ownerId = selfEntry ? selfEntry[0] : undefined
          if (ownerId && !memberMap.has(ownerId)) {
            memberMap.set(ownerId, { platformId: ownerId, accountName: qqMemberMap.get(ownerId) || '我', avatar: qqAvatarData.get(ownerId) })
          }
          return json(res, 200, {
            chatlab: { version: '0.0.2', exportedAt: Math.floor(Date.now() / 1000), generator: 'qqdirect' },
            meta: {
              groupId: id,
              name: sessMeta.name || ('QQ群 ' + id),
              platform: 'qq',
              type: sessMeta.kind === 'private' ? 'private' : 'group',
              ownerId,
            },
            members: [...memberMap.values()].slice(0, 500),
            messages: page,
            sync: { hasMore: rows.length >= effLimit, nextSince: page.length ? page[page.length - 1].timestamp : since },
          })
        }
      }
      const limit = url.searchParams.get('limit') || '500'
      const cursor = url.searchParams.get('cursor') || ''
      const q = `/chatlab/sessions/${encodeURIComponent(id)}/messages?format=chatlab&since=${since}&limit=${encodeURIComponent(limit)}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`
      const data = await call(q)
      if (!isWx) {
        try {
          const ov = recentOverlay(0)
          const extra = ov.msgs.filter((m) => String(m.chat) === String(id) && m.ts > since)
          if (extra.length) {
            const have = new Set((data.messages || []).map((m) => String(m.platformMessageId)))
            const mapped = extra
              .filter((m) => !have.has(String(m.id)))
              .map((m) => ({
                platformMessageId: String(m.id),
                sender: m.uid || '',
                accountName: m.name || m.uid || '',
                timestamp: m.ts,
                type: m.type,
                content: m.t,
              }))
            const merged = [...(data.messages || []), ...mapped].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
            const page = merged.slice(0, Number(limit) || 500)
            data.messages = page
            data.sync = Object.assign({}, data.sync || {}, {
              nextSince: page.length ? page[page.length - 1].timestamp : since,
              hasMore: merged.length > page.length,
            })
          }
        } catch (e) { console.error('[bridge:qq] overlay messages failed:', e.message) }
      }
      // 首次访问该会话时，后台补一次链接/文件正文（不阻塞本次响应）
      if (!linkCache.has(id)) { enrichSession(id).catch(() => {}) }
      return json(res, 200, enrichPayload(data, id))
    }
    return json(res, 404, { error: 'not found' })
  } catch (e) {
    return json(res, 502, { error: String(e?.message || e) })
  }
})

process.on('uncaughtException', (e) => { console.error('[bridge] uncaught:', e && e.stack || e) })
process.on('unhandledRejection', (e) => { console.error('[bridge] unhandled:', e && e.stack || e) })

server.listen(port, host, () => {
  console.log(`[bridge:${platform}] http://${host}:${port}  upstream=${base}`)
})
