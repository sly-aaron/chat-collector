// 通用 protobuf 扫描器：QQ NT 的 40800 消息体是嵌套 protobuf，
// 这里递归解析并把可读文本片段按出现顺序抽出来。
function readVarint(buf, pos) {
  let result = 0
  let shift = 0
  while (pos < buf.length) {
    const b = buf[pos++]
    result += (b & 0x7f) * Math.pow(2, shift)
    if (!(b & 0x80)) return { value: result, pos, ok: true }
    shift += 7
    if (shift > 63) return { value: 0, pos, ok: false }
  }
  return { value: 0, pos, ok: false }
}

function isLikelyUtf8(buf) {
  const s = buf.toString('utf8')
  if (s.includes('\uFFFD')) return null
  return s
}

const UID_RE = /^u_[A-Za-z0-9_-]{10,}$/

function walk(buf, out, depth = 0) {
  if (depth > 6 || buf.length < 2) return
  let pos = 0
  let parsed = false
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    if (!tag.ok) break
    pos = tag.pos
    const field = Math.floor(tag.value / 8)
    const wire = tag.value % 8
    if (field === 0) break
    parsed = true
    if (wire === 0) {
      const v = readVarint(buf, pos)
      if (!v.ok) break
      pos = v.pos
    } else if (wire === 2) {
      const len = readVarint(buf, pos)
      if (!len.ok) break
      pos = len.pos
      if (len.value > buf.length - pos) break
      const sub = buf.subarray(pos, pos + len.value)
      pos += len.value
      const asText = isLikelyUtf8(sub)
      if (asText !== null && sub.length >= 2 && !UID_RE.test(asText)) {
        // 含中文/多数可见字符的当作文本
        const printable = [...asText].filter((c) => c >= ' ' || c === '\n').length
        if (printable / asText.length > 0.9 && !/^[\x00-\x1f]*$/.test(asText)) out.push(asText)
      } else if (sub.length >= 2) {
        walk(sub, out, depth + 1)
      }
    } else if (wire === 5) {
      pos += 4
    } else if (wire === 1) {
      pos += 8
    } else {
      break
    }
    if (pos > buf.length) break
  }
  if (!parsed) {
    const s = isLikelyUtf8(buf)
    if (s !== null && s.length >= 2) out.push(s)
  }
}

export function extractText(bodyBuf) {
  const out = []
  walk(bodyBuf, out, 0)
  // 去掉纯 uid、纯数字、纯英文 id
  const cleaned = []
  for (const s of out) {
    const t = s.trim()
    if (!t) continue
    if (UID_RE.test(t)) continue
    if (/^[A-Za-z0-9_-]{20,}$/.test(t)) continue
    if (/^https?:\/\/\S+$/.test(t)) { cleaned.push(t); continue }
    cleaned.push(t)
  }
  // 合并：去掉明显重复
  const seen = new Set()
  const uniq = []
  for (const c of cleaned) {
    if (seen.has(c)) continue
    seen.add(c)
    uniq.push(c)
  }
  return uniq
}


function cleanText(s) {
  return String(s)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/\b[a-z]+_(str|img_url|url|type)\d*\b/gi, ' ')
    .replace(/\b(nick_str|uin_str|gtip|align|center)\b/gi, ' ')
    .replace(/u_[A-Za-z0-9_-]{6,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 解析一条消息体：返回 { uid, name, text } */

const URL_RE = /https?:\/\/[^\s"'<>()\\]+/g

function pickField(raw, keys) {
  for (const k of keys) {
    const m = raw.match(new RegExp('"' + k + '"\\s*:\\s*"([^"]{1,120})"'))
    if (m && m[1].trim()) return m[1].trim()
    const m2 = raw.match(new RegExp(k + '\\s*=\\s*"([^"]{1,120})"'))
    if (m2 && m2[1].trim()) return m2[1].trim()
  }
  return ''
}

/** 把链接/文件消息补成可读文本；判定从严，避免把普通文本误标成文件 */
function enrichLinkOrFile(text, raw) {
  if (text) return text
  const urls = [...new Set(raw.match(URL_RE) || [])]
  const fileName = pickField(raw, ['fileName', 'filename', 'file_name'])
  const title = pickField(raw, ['title', 'desc'])
  const looksFile = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv|md|apk|exe|iso|bin|img)\b/i

  if (fileName) return urls.length ? `[文件] ${fileName} ${urls[0]}` : `[文件] ${fileName}`
  if (title && looksFile.test(title)) return urls.length ? `[文件] ${title} ${urls[0]}` : `[文件] ${title}`
  if (title && urls.length) return `[链接] ${title} ${urls[0]}`
  if (urls.length) return `[链接] ${urls[0]}`
  if (title && title.length <= 80) return title
  return text
}

export function parseRow(bodyBuf, nameField, type) {
  let parts = []
  let raw = ''
  if (bodyBuf) {
    try { parts = extractText(bodyBuf) } catch { }
    raw = bodyBuf.toString('utf8')
  }
  const uidM = raw.match(/u_[A-Za-z0-9_-]{8,}/)
  let name = String(nameField || '').trim()
  if (!name || /^\d+$/.test(name)) {
    const cand = String(parts[0] || '').trim()
    if (cand && cand.length <= 24 && !/^u_/.test(cand) && !/^\d+$/.test(cand)) name = cand
  }
  let text = cleanText(parts.join(' '))
  if (name && text.startsWith(name)) text = text.slice(name.length).trim()
  text = cleanText(text)
  try { text = enrichLinkOrFile(text, raw) } catch { }
  return { uid: uidM ? uidM[0] : '', name, text }
}
