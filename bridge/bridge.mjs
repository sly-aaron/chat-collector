// ChatLab 远程数据源桥（每个平台一个实例，实时代理采集器）
//   微信: node tools/bridge.mjs --platform wechat --port 5034
//   QQ:   node tools/bridge.mjs --platform qq     --port 5035
import { createServer } from 'node:http'
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recentOverlay } from '../qqdirect/qqrecent.mjs'
import { loadIndexV2, messagesV2 } from '../qqdirect/qqrebuild.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const archive = join(here, '..', 'archive')
const readJsonSafe = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const tokens = readJsonSafe(join(archive, 'tokens.json'))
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

const enrichSession = async (sid, pages = 400) => {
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
        if (!(t === 49 || t === 7 || t === 25)) continue
        const text = describeAppMsg(r)
        if (text) c.map[id] = text.slice(0, 800)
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



/** 从 appmsg 的 rawContent 里取出「标题 / 描述 / 链接 / 文件名」，拼成可读文本 */
function describeAppMsg(r) {
  const raw = String(r.rawContent || '')
  const tag = (name) => {
    const m = raw.match(new RegExp('<' + name + '>([\\s\\S]{1,400}?)</' + name + '>'))
    return m ? unescapeXml(m[1]).trim() : ''
  }
  const title = tag('title')
  const des = tag('des')
  const url = tag('url')
  const appType = tag('type') || String(r.appmsgSubtype || '')
  const isFile = appType === '6' || /<fileext>|<totallen>/.test(raw)

  if (isFile) {
    const name = title || tag('filename')
    if (name && url) return '[文件] ' + name + ' ' + url
    if (name) return '[文件] ' + name
  }
  if (title && url) return title + ' — ' + url
  if (title && des) return title + ' — ' + des.slice(0, 200)
  if (title) return title
  if (url) return url
  const pc = unescapeXml(String(r.parsedContent || '')).trim()
  return pc || ''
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

/** 元数据源：qqdirect 的 v2 索引（群名/成员/头像）。只读 index.json 与 members.json，不读 msgs。 */
const loadV2Index = () => {
  if (loadV2Index._cache && loadV2Index._mtime === loadV2Index._stat) return loadV2Index._cache
  const p = join(archive, '..', '.cache', 'qq', 'v2', 'index.json')
  try {
    const st = statSync(p)
    if (loadV2Index._cache && loadV2Index._mtime === st.mtimeMs) return loadV2Index._cache
    loadV2Index._cache = JSON.parse(readFileSync(p, 'utf8'))
    loadV2Index._mtime = st.mtimeMs
    return loadV2Index._cache
  } catch { return null }
}
const metaOfSession = (id) => {
  const idx = loadV2Index()
  if (!idx || !idx.sessions) return {}
  return (idx.sessions.find((s) => String(s.chat) === String(id))) || {}
}

/** 正文无效：空串，或只是一个 uid（qqflow 解析失败时会把 sender 回填成正文） */
const isInvalidContent = (text) => {
  const s = String(text || '').trim()
  if (!s) return true
  if (/^u_[A-Za-z0-9_\-]{8,}$/.test(s)) return true
  return false
}

/** 用本地侧的信息补齐一条 qqflow 消息 */
const normalizeQfMessage = (m) => {
  const uid = String(m.sender || '')
  const localName = uid ? qqMemberMap.get(uid) : undefined
  let name = String(m.accountName || '').trim()
  // '锘' 是 BOM 被按 GBK 解码的残渣，不能当昵称用
  if (!name || name === '锘' || /^u_[A-Za-z0-9_\-]{8,}$/.test(name)) name = localName || ''
  let content = String(m.content || '')
  if (isInvalidContent(content)) {
    if (/^u_[A-Za-z0-9_\-]{8,}$/.test(content.trim())) content = ''
  }
  return {
    platformMessageId: String(m.platformMessageId || ''),
    sender: uid,
    accountName: name || uid,
    groupNickname: m.groupNickname === '锘' ? '' : (m.groupNickname || ''),
    timestamp: Number(m.timestamp || 0),
    type: Number(m.type || 0),
    content: tidyContent(content),
  }
}

/** 会话名是否为占位（只有群号 / 只有群号加前缀 / 只有 uid） */
const isGenericName = (name, id) => {
  const s = String(name || '').trim()
  if (!s) return true
  if (id && s === String(id)) return true
  if (/^\d+$/.test(s)) return true
  if (/^QQ(群)? [\du_]/.test(s)) return true
  if (/^u_[A-Za-z0-9_\-]{8,}$/.test(s)) return true
  return false
}

/** 两边的名字取更像真名的一个 */
const pickName = (v2Name, upName, id, prefix = 'QQ群 ') => {
  const a = String(v2Name || '').trim()
  const b = String(upName || '').trim()
  if (!isGenericName(a, id)) return a
  if (!isGenericName(b, id)) return b
  return a || b || prefix + id
}

/** qqflow 的会话列表（5 分钟缓存），用于补名与补齐 v2 缺的会话 */
let qfListCache = { at: 0, list: [] }
const qfSessions = async () => {
  if (Date.now() - qfListCache.at < 300000 && qfListCache.list.length) return qfListCache.list
  try {
    const data = await call('/chatlab/sessions?limit=400')
    qfListCache = { at: Date.now(), list: data.sessions || [] }
  } catch { }
  return qfListCache.list
}

// ---------- 两源合并（qqflow 与 qqdirect 平权） ----------

const MARKER_RE = /\[(图片|文件|链接|拍一拍)\]/
const URL_RE = /https?:\/\/[^\s"'<>\\)]+/

/** 正文质量分：越大越有信息量。-1 表示不可用（空 / 裸 uid） */
const contentScore = (text) => {
  const s = String(text || '').trim()
  if (!s) return -1
  if (/^u_[A-Za-z0-9_\-]{8,}$/.test(s)) return -1
  let sc = 0
  if (MARKER_RE.test(s)) sc += 2
  if (URL_RE.test(s)) sc += 2
  sc += Math.min(s.length, 200) / 200
  return sc
}

/** 拆出「类型标记 / 正文 / URL」三个部分 */
const stripParts = (text) => {
  let s = String(text || '').trim()
  let marker = ''
  const mk = s.match(/^\[(图片|文件|链接|拍一拍)\]/)
  if (mk) {
    marker = mk[1]
    s = s.slice(mk[0].length).trim()
  }
  const url = (s.match(URL_RE) || [])[0] || ''
  if (url) s = s.replace(url, '').trim()
  return { marker, body: s, url }
}

/**
 * 合并两条正文：**正文取信息量大的那条**，类型标记与 URL 只要能拿到就都带上。
 * 典型例子：qqflow 只给标题、qqdirect 只给 `[链接] URL`，合起来才是「[链接] 标题 URL」。
 */
const mergeContent = (a, b) => {
  if (contentScore(a) < 0 && contentScore(b) < 0) return ''
  if (contentScore(a) < 0) return tidyContent(b)
  if (contentScore(b) < 0) return tidyContent(a)
  const A = stripParts(a)
  const B = stripParts(b)
  const body = A.body.length >= B.body.length ? A.body : B.body
  const marker = A.marker || B.marker
  const url = A.url || B.url
  let out = marker ? '[' + marker + ']' : ''
  if (body) out = out ? out + ' ' + body : body
  if (url) out = out ? out + ' ' + url : url
  return tidyContent(out)
}

/** 昵称可用性：非空、不是 BOM 残渣、不是裸 uid、不等于 uid 本身 */
const usableName = (name, uid) => {
  const t = String(name || '').trim()
  if (!t || t === '锘') return false
  if (/^u_[A-Za-z0-9_\-]{8,}$/.test(t)) return false
  if (uid && t === uid) return false
  return true
}

const pickMemberName = (a, b, uid) => {
  if (usableName(a, uid)) return String(a).trim()
  if (usableName(b, uid)) return String(b).trim()
  return ''
}

/**
 * 合并取数：qqflow 与 qqdirect **同一批次窗口内按消息 id 取并集**。
 * 正文按信息量取优并互补（类型标记 / URL），昵称取可用的那个。
 * 两个源各有对方缺的消息，并集比任何单源都全。
 * 返回 null 表示两个源都没有数据，交给调用方兜底。
 */
const qqMergedMessages = async (id, since, limitRaw, skipUpstream = false) => {
  const limit0 = Number(limitRaw || 500)
  const effLimit = since <= 1 ? Math.max(limit0, 20000) : limit0

  let up = null
  if (!skipUpstream) {
    try {
      up = await call(`/chatlab/sessions/${encodeURIComponent(id)}/messages?format=chatlab&since=${since}&limit=${effLimit}`)
    } catch (e) {
      console.error('[bridge:qq] qqflow messages failed:', e.message)
    }
  }

  const sess = metaOfSession(id)
  const hasV2 = Boolean(sess.chat)

  // 两源各取一份；v2 多留一些余量，避免窗口被 qqflow 的页边界裁掉
  let v2rows = []
  if (hasV2) {
    try {
      v2rows = messagesV2(id, since, Math.min(effLimit + 2000, 30000))
    } catch (e) {
      console.error('[bridge:qq] v2 read failed:', e.message)
    }
  }

  const qf = (up && up.messages) || []
  if (!qf.length && !v2rows.length) return null

  // 按 id 归并
  const merged = new Map()
  const put = (id, ts, type, uid, name, content) => {
    const key = String(id)
    const cur = merged.get(key)
    if (!cur) {
      merged.set(key, {
        platformMessageId: key,
        timestamp: Number(ts || 0),
        type: Number(type || 0),
        sender: uid || '',
        accountName: name || '',
        content: content || '',
      })
      return
    }
    if (!cur.sender && uid) cur.sender = uid
    cur.accountName = pickMemberName(cur.accountName, name, cur.sender || uid)
    cur.content = mergeContent(cur.content, content)
    if (!cur.timestamp) cur.timestamp = Number(ts || 0)
  }

  for (const m of qf) {
    const n = normalizeQfMessage(m)
    put(n.platformMessageId, n.timestamp, n.type, n.sender, n.accountName, n.content)
  }
  for (const r of v2rows) {
    put(r.id, r.ts, r.type, r.s || '', r.n || '', r.t || '')
  }

  // 排序 + 分页（同秒不截断）
  let rows = [...merged.values()].sort((a, b) => a.timestamp - b.timestamp || String(a.platformMessageId).localeCompare(String(b.platformMessageId)))
  if (rows.length > effLimit) {
    const cut = rows[effLimit - 1].timestamp
    let end = effLimit
    while (end < rows.length && rows[end].timestamp === cut) end++
    rows = rows.slice(0, end)
  }

  for (const x of rows) {
    if (!x.accountName) x.accountName = x.sender || ''
    // 两个源都没有正文：本地库里这条消息确实没存内容（空 body 或只有 uid 的系统事件）。
    // 留空会让下游看起来像「解析失败」，标记出来至少保留「这里发生过一条消息」。
    if (!x.content) x.content = '[无文本内容]'
  }
  const page = rows
  const uids = [...new Set(page.map((x) => x.sender).filter(Boolean))].slice(0, 120)
  await Promise.all(uids.map((u) => ensureQqAvatar(u)))

  const memberMap = new Map()
  for (const x of page) {
    const key = x.sender || x.accountName
    if (!key || memberMap.has(key)) continue
    memberMap.set(key, {
      platformId: x.sender || key,
      accountName: x.accountName || key,
      avatar: qqAvatarData.get(x.sender),
    })
  }
  const selfEntry = [...qqUinMap.entries()].find(([, uin]) => String(uin) === String(selfUin))
  const ownerId = selfEntry ? selfEntry[0] : undefined
  if (ownerId && !memberMap.has(ownerId)) {
    memberMap.set(ownerId, { platformId: ownerId, accountName: qqMemberMap.get(ownerId) || '我', avatar: qqAvatarData.get(ownerId) })
  }

  const last = page[page.length - 1]
  const moreByV2 = merged.size > page.length
  return {
    chatlab: {
      version: '0.0.2',
      exportedAt: Math.floor(Date.now() / 1000),
      generator: up ? 'qqflow+qqdirect' : 'qqdirect',
    },
    meta: {
      groupId: id,
      name: pickName(sess.name, up && up.meta && up.meta.name, id, sess.kind === 'private' ? 'QQ ' : 'QQ群 '),
      platform: 'qq',
      type: sess.kind === 'private' ? 'private' : ((up && up.meta && up.meta.type) || 'group'),
      ownerId,
    },
    members: [...memberMap.values()].slice(0, 500),
    messages: page,
    sync: {
      hasMore: moreByV2 || Boolean(up && up.sync && up.sync.hasMore),
      nextSince: last ? last.timestamp : since,
      nextCursor: up && up.sync && up.sync.nextCursor,
    },
  }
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
          const qf = await qfSessions()
          const qfBy = new Map(qf.map((s) => [String(s.id), s]))
          const list = v2.sessions.map((s) => {
            const id = String(s.chat)
            const up = qfBy.get(id)
            return {
              id,
              name: pickName(s.name, up && up.name, id, s.kind === 'private' ? 'QQ ' : 'QQ群 '),
              platform: 'qq',
              type: s.kind === 'private' ? 'private' : 'group',
              // 正文由 qqflow 提供，条数以它为准（缺的会话退回 v2 计数）
              messageCount: up ? Number(up.messageCount || s.count) : s.count,
              lastMessageAt: up ? Math.max(Number(up.lastMessageAt || 0), s.last || 0) : s.last,
            }
          })
          const byId = new Map(list.map((s) => [s.id, s]))
          // qqflow 有、v2 索引没有的会话也补进来
          for (const [id, up] of qfBy) {
            if (byId.has(id)) continue
            byId.set(id, {
              id,
              name: pickName('', up.name, id, up.type === 'private' ? 'QQ ' : 'QQ群 '),
              platform: 'qq',
              type: up.type || 'group',
              messageCount: Number(up.messageCount || 0),
              lastMessageAt: Number(up.lastMessageAt || 0),
            })
          }
          try {
            // qqflow 是实时的，条数已经包含新消息；这里只补两边都没有的会话，
            // 不再把 overlay 的增量加到已有会话上（那会重复计数）。
            const ov = recentOverlay(0)
            for (const o of ov.sessions) {
              const id = String(o.chat)
              if (id === '0' || byId.has(id)) continue
              byId.set(id, { id, name: 'QQ ' + id, platform: 'qq', type: 'group', messageCount: o.count, lastMessageAt: o.last })
            }
          } catch (e) {
            console.error('[bridge:qq] overlay on v2 failed:', e.message)
          }
          return json(res, 200, { sessions: [...byId.values()] })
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
        // 合并取数优先：两源并集，按消息 id 择优合并。
        // 若已知该会话不在 qqflow（列表缓存有效），直接走 qqdirect，省掉一次慢请求。
        const qfIds = new Set(qfListCache.list.map((x) => String(x.id)))
        // 会话列表缓存有效且里面没有这个 id → 跳过上游请求，直接用本地索引
        const skipUpstream = qfIds.size > 0 && !qfIds.has(id)
        const mergedPayload = await qqMergedMessages(id, since, url.searchParams.get('limit'), skipUpstream)
        if (mergedPayload) return json(res, 200, mergedPayload)
      }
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
