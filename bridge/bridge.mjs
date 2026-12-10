// ChatLab 远程数据源桥（每个平台一个实例，实时代理采集器）
//   微信: node tools/bridge.mjs --platform wechat --port 5034
//   QQ:   node tools/bridge.mjs --platform qq     --port 5035
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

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
/**
 * 上游给的是远程头像地址；ChatLab 不加载远程图片，需要内联成 data URI。
 *
 * **不能同步下载**：一个 500 人的群意味着 500 次请求，实测把一页 800 条拖到 95 秒，
 * ChatLab 会直接超时。这里的策略是「磁盘缓存 + 后台预热」：
 * 命中就立刻返回；没命中先返回空，后台下载完写盘，下一次请求就有了。
 */
const avatarDir = join(archive, 'qq-avatar-cache')
const avatarInflight = new Set()
try { mkdirSync(avatarDir, { recursive: true }) } catch { }

const avatarKey = (url) => createHash('sha1').update(url).digest('hex')
const avatarPath = (url) => join(avatarDir, avatarKey(url) + '.txt')

function inlineAvatar(url) {
  const u = String(url || '').trim()
  if (!/^https?:/i.test(u)) return undefined
  if (qqAvatarData.has(u)) return qqAvatarData.get(u)
  const p = avatarPath(u)
  try {
    const v = readFileSync(p, 'utf8')
    if (v && v.startsWith('data:')) {
      qqAvatarData.set(u, v)
      return v
    }
  } catch { }
  if (!avatarInflight.has(u)) {
    avatarInflight.add(u)
    fetch(u, { signal: AbortSignal.timeout(10000) })
      .then(async (r) => {
        if (!r.ok) return
        const ct = (r.headers.get('content-type') || 'image/jpeg').split(';')[0]
        const buf = Buffer.from(await r.arrayBuffer())
        if (buf.length <= 64) return
        const uri = `data:${ct};base64,` + buf.toString('base64')
        qqAvatarData.set(u, uri)
        try { writeFileSync(p, uri) } catch { }
      })
      .catch(() => { })
      .finally(() => avatarInflight.delete(u))
  }
  return undefined
}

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

/**
 * 群名后备表：**只读 v2 索引里的 name 字段**（33 KB），不读任何消息数据。
 *
 * qqflow 自己能解析 150/167 个群名，剩下 17 个只有群号 —— 那批名字原先由本地索引
 * 从群信息库与改名消息里得到。合并方案下线后，这张纯名称表留作兜底。
 */
let v2Names = new Map()
try {
  const idx = JSON.parse(readFileSync(join(archive, '..', '.cache', 'qq', 'v2', 'index.json'), 'utf8').replace(/^\uFEFF/, ''))
  for (const it of idx.sessions || []) {
    const name = String(it.name || '').trim()
    if (name && !/^\d+$/.test(name) && !/^QQ群? \d+$/.test(name)) v2Names.set(String(it.chat), name)
  }
  console.error('[bridge:qq] 群名后备表:', v2Names.size)
} catch { }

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
  // 上游与参数都没给出真名时，用纯名称后备表
  const c = v2Names.get(String(id))
  if (c && !isGenericName(c, id)) return c
  return a || b || prefix + id
}

/** qqflow 的会话列表（5 分钟缓存）：QQ 侧唯一来源 */
let qfListCache = { at: 0, list: [] }
const qfSessions = async () => {
  if (Date.now() - qfListCache.at < 300000 && qfListCache.list.length) return qfListCache.list
  try {
    const data = await call('/chatlab/sessions?limit=400')
    qfListCache = { at: Date.now(), list: data.sessions || [] }
  } catch { }
  return qfListCache.list
}

// ---------- 单源取数（qqflow）的内容合并工具 ----------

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
 * 典型例子：解析器只给标题、另一处只给 URL，合起来才是「[链接] 标题 URL」。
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
 * 单一来源：**qqflow 就是 QQ 侧唯一的数据源**。
 *
 * 桥接只做三件事：消息归一（昵称清洗、类型标记本地化）、头像内联成 data URI、
 * 补会话名与 ownerId。索引侧的缺口（坏页截断、群名、名册、头像）已在 qqflow 内修好，
 * 这里不再与本地索引取并集。
 * 返回 null 表示上游没有这个会话，交给调用方继续（微信路径）。
 */
const qqFlowMessages = async (id, since, limitRaw) => {
  const limit0 = Number(limitRaw || 500)
  const effLimit = since <= 1 ? Math.max(limit0, 20000) : limit0
  let up
  try {
    up = await call(`/chatlab/sessions/${encodeURIComponent(id)}/messages?format=chatlab&since=${since}&limit=${effLimit}`)
  } catch (e) {
    if (!/404/.test(String(e.message))) console.error('[bridge:qq] qqflow messages failed:', e.message)
    return null
  }
  const raw = up.messages || []
  if (!raw.length && !up.meta) return null

  const page = raw.map(normalizeQfMessage)
  for (const x of page) {
    if (!x.content) x.content = '[无文本内容]'
  }

  const uids = [...new Set(page.map((x) => x.sender).filter(Boolean))].slice(0, 200)
  await Promise.all(uids.map((u) => ensureQqAvatar(u)))

  // 成员以 qqflow 的名册为准（本页发言人 ∪ 群名册），头像内联
  const memberMap = new Map()
  for (const mem of up.members || []) {
    const pid = String(mem.platformId || '')
    if (!pid) continue
    const name = usableName(mem.accountName, pid) ? mem.accountName : (qqMemberMap.get(pid) || pid)
    memberMap.set(pid, {
      platformId: pid,
      accountName: name,
      groupNickname: mem.groupNickname || '',
      avatar: (mem.avatar && inlineAvatar(mem.avatar)) || qqAvatarData.get(pid),
    })
  }
  for (const x of page) {
    const key = x.sender || x.accountName
    if (!key || memberMap.has(key)) continue
    memberMap.set(key, { platformId: x.sender || key, accountName: x.accountName || key, avatar: qqAvatarData.get(x.sender) })
  }

  const upOwner = up.meta && up.meta.ownerId
  const selfEntry = [...qqUinMap.entries()].find(([, uin]) => String(uin) === String(selfUin))
  const ownerId = (upOwner && /^u_/.test(String(upOwner))) ? upOwner : (selfEntry ? selfEntry[0] : undefined)
  if (ownerId && !memberMap.has(ownerId)) {
    memberMap.set(ownerId, { platformId: ownerId, accountName: qqMemberMap.get(ownerId) || '我', avatar: qqAvatarData.get(ownerId) })
  }

  const last = page[page.length - 1]
  return {
    chatlab: { version: '0.0.2', exportedAt: Math.floor(Date.now() / 1000), generator: 'qqflow' },
    meta: {
      groupId: id,
      name: pickName('', up.meta && up.meta.name, id, 'QQ群 '),
      platform: 'qq',
      type: (up.meta && up.meta.type) || 'group',
      ownerId,
    },
    members: [...memberMap.values()].slice(0, 500),
    messages: page,
    sync: {
      hasMore: Boolean(up.sync && up.sync.hasMore),
      nextSince: last ? last.timestamp : since,
      nextCursor: up.sync && up.sync.nextCursor,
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
        // 会话清单同样只来自 qqflow
        const qf = await qfSessions()
        const sessions = qf.map((x) => ({
          id: String(x.id),
          name: pickName('', x.name, String(x.id), x.type === 'private' ? 'QQ ' : 'QQ群 '),
          platform: 'qq',
          type: x.type || 'group',
          messageCount: Number(x.messageCount || 0),
          lastMessageAt: Number(x.lastMessageAt || 0),
        }))
        return json(res, 200, { sessions })
      }
      const rows = await listAll()
      const sessions = rows.map((s) => ({
        id: String(s.id),
        name: s.name || String(s.id),
        platform: s.platform || platform,
        type: s.type,
        messageCount: Number(s.messageCount || 0),
        lastMessageAt: Number(s.lastMessageAt || 0),
      }))
      return json(res, 200, { sessions })
    }

    const m = p.match(/^\/sessions\/([^/]+)\/messages$/)
    if (m) {
      const id = decodeURIComponent(m[1])
      let since = Number(url.searchParams.get('since') || 0)
      if (!(since > 0)) since = 1
      if (!isWx) {
        const payload = await qqFlowMessages(id, since, url.searchParams.get('limit'))
        if (payload) return json(res, 200, payload)
      }
      const limit = url.searchParams.get('limit') || '500'
      const cursor = url.searchParams.get('cursor') || ''
      const q = `/chatlab/sessions/${encodeURIComponent(id)}/messages?format=chatlab&since=${since}&limit=${encodeURIComponent(limit)}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`
      const data = await call(q)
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
