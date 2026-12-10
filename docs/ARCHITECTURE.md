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

## 5. 桥接的取数策略

**QQ 只有一个数据源：qqflow。** 索引侧的缺口（坏页截断、群名、名册、头像）都在 qqflow 内部修好了，
桥接不再与本地索引取并集，只做三件事：消息归一、头像内联、补会话名与 ownerId。

```
GET /sessions
  ├─ qq:    qqflow /chatlab/sessions（5 分钟缓存）
  └─ 微信:  代理 weflow /chatlab/sessions

GET /sessions/:id/messages?since=
  ├─ qq:    qqflow /chatlab/sessions/:id/messages
  │           · 正文归一（裸 uid → 空；空 → [无文本内容]）
  │           · 头像：远程 URL → 磁盘缓存 → data URI（未命中先返回空，后台预热）
  │           · 会话名：上游 name → 纯名称后备表（只读 index.json 的 name 字段）
  ├─ 微信:  代理 weflow，再补本地头像与链接正文
  └─ meta.ownerId 保证是成员 platformId（u_xxx）
```

`qqdirect` 仍然保留，但只在离线的索引维护脚本里用来补历史空洞和生成 uid→QQ 号映射表，
**不在请求路径上**。

## 7. 生命周期

- 采集器启动：拉起 5036/5037/5034/5035 → 自动注册已保存的 key
- 每 5 分钟：`weflow/qqflow /sync` → `qqdirect auto.mjs` → 桥接自愈
- 采集器退出：子进程随之结束（桥接断开后 ChatLab 会报 `ECONNREFUSED`，重启采集器即恢复）
