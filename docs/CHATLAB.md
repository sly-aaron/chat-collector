# ChatLab 远程数据源接入

ChatLab 0.37+ 支持“远程数据源”：它定时来我们的 HTTP 端点拉数据，写入自己的 `~/.chatlab/data/databases/remote_*.db`。
本项目就是这套协议的实现。

## 1. 两个端点

| 平台 | Base URL | 说明 |
|---|---|---|
| 微信 | `http://127.0.0.1:5034/api/v1` | 代理 weflow，补头像/链接正文 |
| QQ | `http://127.0.0.1:5035/api/v1` | qqflow + qqdirect 合并结果 |

访问令牌：桥接**不校验**，填任意值（如 `1`）即可。只监听 `127.0.0.1`。

> ChatLab 的 `normalizeBaseUrl()` 会自动补 `/api/v1`，所以填 `http://127.0.0.1:5035` 或 `.../api/v1` 都行。

## 2. 协议

### 2.1 会话列表

```http
GET {base}/sessions?format=chatlab&limit=1000
```

```json
{
  "sessions": [
    { "id": "668600249", "name": "LovelyTools 取证交流群2", "platform": "qq",
      "type": "group", "messageCount": 7581, "lastMessageAt": 1796190078 }
  ]
}
```

### 2.2 消息（按 since 增量）

```http
GET {base}/sessions/:id/messages?format=chatlab&since=<unix>&limit=1000
```

```json
{
  "chatlab": { "version": "0.0.2", "generator": "qqflow+qqdirect" },
  "meta":    { "groupId": "668600249", "name": "LovelyTools 取证交流群2",
               "platform": "qq", "type": "group", "ownerId": "u_cDqMHn..." },
  "members": [ { "platformId": "u_xxx", "accountName": "张三", "avatar": "data:image/jpeg;base64,..." } ],
  "messages": [ { "platformMessageId": "123", "sender": "u_xxx", "accountName": "张三",
                  "timestamp": 1796190078, "type": 0, "content": "文本" } ],
  "sync":    { "hasMore": true, "nextSince": 1796190078 }
}
```

| 字段 | 约定 |
|---|---|
| `since` | 只返回 `timestamp > since` 的消息；首次传 0/1 |
| `nextSince` | 本页最后一条的时间戳，作为下一页游标 |
| `hasMore` | 还有没有下一页 |
| `meta.ownerId` | **必须是成员 platformId**（见 §4） |
| `members[].avatar` | ChatLab 不加载远程图片，**必须 data URI** |
| `type` | 0 文本 / 1 图片 / 5 表情 / 7 链接文件 / 25 引用 / 80 系统 |

## 3. 分页的三个坑

### 3.1 同一秒多条消息

ChatLab 用 `since=<最后一条时间>` 翻页。如果第一页正好切在“同一秒的第 2 条”，下一页 `ts > since` 会把这一秒剩下的全部丢掉。
**桥接已处理**：切页时把与末条同秒的记录一起带上。

### 3.2 首页太小

ChatLab 第一次拉取会带 `since=0`（后端实际是 ≤1）。如果只返回 1000 条，它会按 15 分钟一轮慢慢补，用户会觉得“没导入”。
**桥接已处理**：`since<=1` 时单页最多 20000 条（实测 5.1 MB / 300 ms）。

### 3.3 已经跳过的历史不会自己回来

ChatLab 的游标是它自己的最大时间戳。如果它已经拉到 12/02，而 11/26–12/01 当时没在我们的数据里，那么补全索引后它不会重拉。
**处理**：在 ChatLab 里“取消订阅 → 重新订阅”（或删数据源重加），触发全量。

## 4. `meta.ownerId` 为什么重要

ChatLab 生成“话题”前要确定“你自己是谁”（区分你我发言）：

```js
function resolveOwnerMember(db){
  const { owner_id } = db.prepare("SELECT owner_id FROM meta LIMIT 1").get()
  return isValidContactPlatformId(owner_id) ? resolveContactMember(db, owner_id) : null
}
```

- 微信：weflow 给的是 `wxid_xxx`，天然合法
- QQ：早期我们没给 `ownerId`，ChatLab 猜成了昵称（如 `流云`）→ `resolveOwnerMember()` 返回 null → 前端报 `无法开始生成话题 [object Object]`

**现在**：bridge 从 `group_info.db` 里按自己的 QQ 号反查出 `u_xxx`，写进 `meta.ownerId`，并把该成员补进 `members`。

## 5. 头像

| 平台 | 来源 | 处理 |
|---|---|---|
| 微信 | `head_image.db` 解密导出到 `archive/avatars/<wxid>.jpg` | bridge 读文件 → 内联 data URI |
| QQ | `qq-avatars.json` 里的 `qh.qlogo.cn/g?b=qq&ek=...` 链接**会 400** | 改用公有接口 `https://q1.qlogo.cn/g?b=sdk&nk=<uin>&s=100`，内联 data URI |

QQ 号来自 `group_info.db` 的 `group_member3`（95,140 条 uid→昵称/QQ 号）。
没有 QQ 号映射的成员（临时会话/匿名）保持无头像。

## 6. ChatLab 侧的两个行为，容易被误解

1. **关闭窗口 = 驻留后台**（`config.toml` 里 `desktop.close_behavior = "background"`）
2. **重新导入会重建 `segment` 表**，`segment.summary` 全部清空——AI 摘要不是“自己消失”，是被重建覆盖了

## 7. 建议配置

| 项 | 值 | 原因 |
|---|---|---|
| 拉取间隔 | 5–15 分钟 | 与采集器刷新节奏对齐 |
| 每次拉取 | 1000 | 首页由桥接自动放大到 2 万 |
| 模型 `maxTokens` | ≥ 16384 | 否则批量话题会报“达到输出上限” |
| 会话段落 | ≤ 1000 条 | 超过就用 `bridge/chatlab-split.mjs` 拆 |
