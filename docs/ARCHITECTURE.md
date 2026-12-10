# 架构与数据流

## 1. 全景

```
┌─────────────┐  登录期自动取得 key  ┌──────────────────┐
│ Weixin.exe  │◄───────────────────│ 密钥获取模块(本地) │
└─────┬───────┘                    └──────────────────┘
      │ 本地 WCDB (db_storage)
      ▼
┌─────────────────┐  /api/v1/*  /chatlab/*   ┌──────────────────┐
│ weflow-server   │◄────────────────────────►│                  │
│      :5036      │                          │   bridge.mjs     │
└─────────────────┘                          │  :5034 (wechat)  │
                                             │  :5035 (qq)      │
┌─────────────┐   注入/截获 key     ┌───────┐ └────────┬─────────┘
│  QQ.exe     │◄───────────────────│密钥模块│          │ ChatLab 远程数据源协议
│ (wrapper)   │                    └───────┘          ▼
└─────┬───────┘                                   ┌─────────┐
      │ nt_msg.db (1.4GB, 加密)      │ ChatLab │
      ▼                                           └─────────┘
┌─────────────────┐   /api/v1/*   ┌────────────┐
│ qqflow  :5037   │◄─────────────►│ qqdirect   │  ← 自解密 + 分块扫描 + 本地索引
└─────────────────┘               │ .cache/qq  │
                                  └────────────┘
```

## 2. 端口与职责

| 端口 | 进程 | 谁在用 | 说明 |
|---|---|---|---|
| 5034 | `bridge.mjs --platform wechat` | ChatLab | 代理 weflow，补头像/链接正文 |
| 5035 | `bridge.mjs --platform qq` | ChatLab | 合并 qqflow 历史 + qqdirect 补全 |
| 5036 | `weflow-server.exe` | bridge / 采集器 | 微信数据 API，需要 token |
| 5037 | `qqflow-server.exe` | bridge / 采集器 | QQ 数据 API，需要 token |

> 5036/5037 是**内部接口**（需要 token）；ChatLab 只应该连 5034/5035（不校验 token，仅监听 127.0.0.1）。

## 3. 一次数据流的完整路径

1. 用户在微信/QQ 里登录 → 目标进程打开数据库
2. 密钥获取模块命中 → 读到 key → 自校验 → 写入本地 archive/
3. 采集器或脚本把 key 通过 `POST /api/v1/accounts` 注册给 weflow/qqflow
4. weflow/qqflow 建立索引，对外提供 `/api/v1/sessions`、`/chatlab/sessions/:id/messages`
5. bridge 拉取并按 ChatLab 协议重组（`chatlab` / `meta` / `members` / `messages` / `sync`）
6. ChatLab 定时 `since=<last>` 增量拉取，写入它自己的 `remote_*.db`

## 4. QQ 为什么需要 qqdirect

qqflow 的索引在本机会截断：

| 指标 | qqflow | 数据库实际 | qqdirect 重建后 |
|---|---|---|---|
| 群消息总数 | 1,005,178 | 1,419,336 | **1,423,849** |
| 最新消息 | 2026-11-23 22:52 | 持续增长 | 跟随主库 |
| `since` 参数 | 不生效 | — | 生效 |

qqdirect 的做法：

```
nt_msg.db ──decrypt(10s)──► plain.db ──双向 rowid 扫描──► segs/*.jsonl ──finalize──► v2/
                                                                            ├ index.json
                                                                            └ msgs/<chat>.jsonl
```

- **双向扫描**：下行从 max(rowid) 开始，遇到损坏页停；上行从 min(rowid) 开始补齐；合并去重
- **看门狗**：单个子进程超过 150 s 未推进就杀掉，cursor 后退重试
- **增量**：`auto.mjs` 每 5 分钟扫最近 10 天窗口，按消息 id 去重后追加（见 §6 的坑）

## 5. 桥接的合并策略

QQ 的两个源**平权合并**：同一时间窗口内按消息 id 取并集，再按规则择优。

```
GET /sessions
  ├─ qq:  v2 索引打底（会话/群名/私聊）
  │        + qqflow 会话列表补名与补会话（5 分钟缓存）
  │        + recentOverlay 补两边都没有的会话
  └─ wechat: 直接代理 weflow /chatlab/sessions

GET /sessions/:id/messages?since=
  ├─ qq（合并）：
  │    1. 两个源各取同窗口一份：qqflow 分页 + v2 的 jsonl
  │    2. 按 platformMessageId 取并集（两边各有一批对方没有的消息）
  │    3. 逐条合并：
  │         · 正文拆成「类型标记 / 正文 / URL」三段
  │         · 正文取信息量大的那条；标记与 URL 只要能拿到都带上
  │         · 昵称取可用的那个（排除空、BOM 残渣 锘、裸 uid）
  │    4. 排序后按 limit 切页，同秒不截断
  ├─ qq（兜底）：两个源都没有数据时返回 null，走纯 v2 分支
  └─ wechat: 代理 weflow，再补本地头像
```

合并后的每条消息形如 `[链接] 标题 https://…`、`[图片] 说明文字`、`[拍一拍] 某某 拍了拍 某某`。


## 7. 生命周期

- 采集器启动：拉起 5036/5037/5034/5035 → 自动注册已保存的 key
- 每 5 分钟：`weflow/qqflow /sync` → `qqdirect auto.mjs` → 桥接自愈
- 采集器退出：子进程随之结束（桥接断开后 ChatLab 会报 `ECONNREFUSED`，重启采集器即恢复）
