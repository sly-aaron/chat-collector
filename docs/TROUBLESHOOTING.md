# 踩坑记录（症状 → 根因 → 修法）

> 按“症状”索引。都是本项目真实遇到过并修掉的，按时间倒序。

---

## 1. QQ 增量漏消息（全局水位）

**症状**：QQ 索引里只到 28 号，但 QQ 客户端里 29、30、12/1 都有大量消息；重建后又能对上。

**根因**：`auto.mjs` 用**所有会话里最新的时间戳**当门槛：

```js
const maxKnown = idx.sessions.reduce((m, s) => Math.max(m, s.last || 0), 0)
...
if (!(r.ts > maxKnown)) continue      // ❌
```

只要某个群自己的最新消息落后于全局最大值，它中间那段消息就永远不会被补——形成“会话级空洞”。

**修法**（已合入 `qqdirect/auto.mjs`）：

```js
// 1) 只看最近 10 天窗口，不再用时间水位做“跳过”判断
const since = Math.floor(Date.now() / 1000) - 10 * 86400
if (r.ts < since) { stop = true; continue }

// 2) 按消息 id 与该会话已有文件比对，缺哪条补哪条
const oldLines = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : []
const seen = new Set(oldLines.map((l) => JSON.parse(l).id))
const add = arr.filter((m) => !seen.has(m.id))
```

历史空洞由 `catchup.mjs` 兜底（同样按 id 去重、窗口扫描）。

**验证**：修复后单个群的日分布与库内完全一致（11/27 246 条 ↔ 246 条）。

---

## 2. QQ 消息停在“某个时刻”，今天的一条都进不来

**症状**：`lastMessageAt` 停在上一天；`POST /api/v1/sync` 一直返回 `newMessages: 0`。

**根因**：QQ 用 WAL。新消息先写 `nt_msg.db-wal`，主库只在 checkpoint 时更新；本项目只读主库。

**修法**：

- 正常情况：等 QQ 自己 checkpoint（通常几小时）
- 应急：**完全退出 QQ 一次**，SQLite 立刻 checkpoint，5 分钟内的自动增量就能补上

> 我们也试过直接解密并叠加 WAL 帧，但该库的帧语义与标准不同，叠加后数据反而回到更早的状态，故放弃。

---

## 3. 全量扫描卡死（损坏页）

**症状**：`qqscan.mjs` 跑到某个 rowid 就再也不动，CPU 100%，不报错。

**根因**：`nt_msg.db` 约 1 GB 偏移处 btree 损坏（`2nd reference to page ...`、`page ... never used`），
SQLite 在那一段反复重试或直接 `database disk image is malformed`。

**修法**：`qqbuildscan.mjs` 双向扫描 + 看门狗：

- 下行从 `max(rowid)` 开始，遇错停
- 上行从 `min(rowid)` 开始，补齐另一侧
- 子进程 150 s 无推进就 SIGKILL，游标后退 2e17 重试（`SKIP`）
- 两个方向的 jsonl 合并后按 `(chat,id)` 去重

**效果**：1,419,336 行里覆盖 1,423,849 条（含新增），缺失 < 1%。

---

## 4. 私聊会话（`u_` 开头）全部消失

**症状**：重建后会话数从 174 掉到 106，全是群。

**根因**：`c2c_msg_table` 的根页在部分快照里不可读——连 `SELECT min(rowid)` 都报 malformed。

**修法**：`c2c-salvage.mjs` 分块（2000 行/块）读取，坏块跳过。
若连 bounds 都拿不到，只能等 QQ checkpoint/重启让页结构恢复，或从备份恢复。

---

## 5. ChatLab 报 `fetch failed`

**症状**：添加数据源时红字 `fetch failed`；或同步日志里 `net::ERR_CONNECTION_REFUSED`。

**根因**：桥接进程不在（5034/5035 没监听）。常见于手动结束了 `node.exe`，或采集器没启动。

**修法**：

```powershell
foreach($p in 5034,5035,5036,5037){ "$p -> " + [bool](Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue) }
node bridge\bridge.mjs --platform qq --port 5035
```

采集器现在会在每次刷新时检查并自动拉起桥接（自愈）。

---

## 6. 订阅后只导入 1080 条

**症状**：列表显示 6.9k 条，实际导入 1080 条就停了。

**根因**（两个叠加）：

1. 分页切在同一秒中间，下一页 `ts > since` 把同秒剩下的全丢掉
2. 桥接里有一处 `slice(0, limit0)` 把合并后的结果又截回 1000

**修法**：切页时带上同秒记录；合并后按 `effLimit`（首屏 20000）截断。

---

## 7. 会话名显示成 `pull-import-59ce8438...`

**症状**：导入后的会话名是随机串，不是群名。

**根因**：ChatLab 从响应里的 `meta.name` 取会话名；早期桥接没给 `meta`，它退回用临时文件名。

**修法**：QQ 分支补 `meta`（`groupId/name/platform/type/ownerId`）。

---

## 8. 头像全部破图 / 只显示首字

**症状**：头像位置是破图图标 + 文字缩写。

**根因**（两层）：

1. QQ 头像给的是 `http://qh.qlogo.cn/g?b=qq&ek=...`，这个 `ek` 链接**实测返回 400**
2. 即使链接有效，ChatLab 也不加载远程图片

**修法**：改用公有接口 `https://q1.qlogo.cn/g?b=sdk&nk=<uin>&s=100`，下载后内联成 `data:image/jpeg;base64,...`。
QQ 号从 `group_info.db` 的 `group_member3` 反查（`qqmembers.mjs` 导出 95,140 条映射）。

---

## 9. `无法开始生成话题 [object Object]`

**根因**：`meta.owner_id` 必须是成员 `platformId`。早期 QQ 会话里存的是昵称（如 `流云`），
`resolveOwnerMember()` 返回 null，话题生成直接抛错，前端渲染成 `[object Object]`。

**修法**：bridge 给 QQ `meta` 补 `ownerId`（按自己的 QQ 号查 `u_xxx`），并把该成员放进 `members`。
存量会话可直接改库：

```sql
UPDATE meta SET owner_id = 'u_xxxxx';
```

---

## 10. `话题结果达到模型输出上限，内容可能不完整`

**根因**：模型 `maxTokens` 默认 4096，单个块的总结 JSON 写不完，ChatLab 判定结果不完整并中止。

**修法**：给自定义模型加 `maxTokens`，并指定 `fastModel`：

```json
// ~/.chatlab/ai/custom-models.json
{ "id": "deepseek-flash", "maxTokens": 16384, ... }

// ~/.chatlab/ai/llm-config.json
"fastModel": { "configId": "1794514657767-6r1vlua3", "modelId": "deepseek-flash" }
```

改完重启 ChatLab。之后 30 天 / 171 个块可以一次跑完。

---

## 11. 批量摘要跑一半就停

**根因**：单段落消息数过多（最长 2043 条 > 每次请求 1000 上限）。

**修法**：`bridge/chatlab-split.mjs` 把 >800 条的段落拆成 ≤400 条（自动备份 `.bak-split-*`）：

```powershell
node bridge\chatlab-split.mjs --db "$env:USERPROFILE\.chatlab\data\databases\remote_xxx.db" --max 800 --chunk 400
```

拆分后校验：`messages == message_context == sum(segment.message_count)`。

---

## 12. 已经生成的 AI 摘要“自己没了”

**根因**：不是自动清理。ChatLab 重新导入会：

```js
clearSessionIndexRows(db)   // DELETE FROM message_context; DELETE FROM segment
```

段落 id 全变，挂在 `segment.summary` 上的摘要自然失效。
增量同步只影响“最后一段”，不会全清；**补旧消息**（`minWrittenTs < maxTs`）也会触发全量重建。

**建议**：要重导之前先把 `segment.summary` 导出备份。

---

## 13. 采集器双击打不开 / 托盘没图标

**症状**：双击无反应；或进程在但托盘看不到图标。

**根因**（两个）：

1. 早期版本有单实例互斥，第二实例静默退出且不唤出已有窗口
2. 工作区文件带 **Low 完整性标签**，Windows 会据此把进程降到 Low IL——低完整性进程调 `Shell_NotifyIcon` 返回 `ERROR_ACCESS_DENIED(5)`，图标永远注册不上（顺带连进程枚举都只看得见 62 个）

**修法**：

```powershell
icacls "<项目>\collector" /setintegritylevel "(OI)(CI)Medium"
icacls "<项目>\tools"     /setintegritylevel "(OI)(CI)Medium"
```

修复后：`IL=Medium`、进程枚举正常（439 个）、托盘图标可见。

---

## 14. 自启动启的是旧版

**根因**：`HKCU\...\Run` 里指向旧的 `wscript + 启动采集器.vbs`（PowerShell 版界面）。

**修法**：

```
HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DSHChatCollector
  = "<项目>\collector\ChatCollector.exe" --silent
```

并删除残留的旧 exe，避免误启动。
