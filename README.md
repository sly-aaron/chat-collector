# Chat Collector · ChatLab 本地聊天数据源

> 把微信 / QQ 的本地聊天记录，变成 **ChatLab 可以直接订阅、AI 可分析的数据源**。
> 两个 HTTP 端点接进 ChatLab，增量同步、头像昵称、链接正文都由本项目补齐。

```
微信 ──► 本地阅读服务 :5036 ─┐
                             ├─► bridge :5034 / :5035 ──► ChatLab
QQ   ──► 本地索引服务 :5037 ─┤        （远程数据源插件）
         └► qqdirect 直读补全 ┘
```

- **不需要**导出成文件再手工导入
- **不需要**改 ChatLab：它按“远程数据源”协议来拉
- 微信、QQ 各自一个端点，可单独启停
- 密钥在登录时自动取得并长期复用

实测规模：微信 667 会话 / 23 万+ 条；QQ 106 个群 / 142 万+ 条。

---

## 1. 组成

| 组件 | 作用 | 端口 | 源码 |
|---|---|---|---|
| **bridge** | ChatLab 远程数据源实现：`/sessions`、`/sessions/:id/messages` | 5034 微信 / 5035 QQ | `bridge/` |
| **qqdirect** | 绕过上游索引截断：自解密 + 分块扫描 + 本地索引 | — | `qqdirect/` |
| **collector** | Windows 桌面采集器（托盘点启停、取密钥、显示端口） | — | `collector/` |
| 微信阅读服务 | 直读微信本地库，提供标准 API | 5036 | 外部二进制 |
| QQ 索引服务 | 索引 QQ 本地库，提供同样的 API | 5037 | 外部二进制 |
| 脚本 | 头像导出、媒体回填、段落拆分 | — | `scripts/` |

> 上层两个服务负责“解析”，本项目负责“取密钥、补全、对接 ChatLab”。

---

## 2. 快速开始

### 2.1 前置

- Windows 10/11 x64，Node.js ≥ 22（用到 `node:sqlite`）
- 微信 4.x / QQ NT（当前验证 4.2.1.8 / 9.9.37）
- ChatLab 0.37+

### 2.2 启动

```powershell
tools\weflow-server\weflow-server.exe --port 5036
tools\qqflow\qqflow-server.exe      --port 5037
node bridge\bridge.mjs --platform wechat --port 5034
node bridge\bridge.mjs --platform qq     --port 5035
```

也可以只跑本项目提供的 `npm run` 脚本（见 `package.json`）。

### 2.3 接进 ChatLab

设置 → **数据源** → 添加，加两次：

| 字段 | 微信 | QQ |
|---|---|---|
| 名称 | 微信归档 | QQ 归档 |
| 服务器地址 | `http://127.0.0.1:5034/api/v1` | `http://127.0.0.1:5035/api/v1` |
| 访问令牌 | 任意（如 `1`） | 任意（如 `1`） |
| 拉取间隔 | 5–15 分钟 | 5–15 分钟 |
| 每次拉取 | 1000 | 1000 |

保存后进入「管理订阅」，勾选会话。首次全量（QQ 单会话首批 2 万条），之后按 `since` 增量。

### 2.4 桌面采集器

`collector/` 是一个托盘常驻的小程序：一键启停四个服务、获取/注册密钥、显示端口状态。

```
collector\ChatCollector.exe            # 显示窗口
collector\ChatCollector.exe --silent   # 静默驻留托盘
```

> 仓库里的 `collector/` 只包含界面部分。编译完整程序还需要密钥模块的三个 C# 文件，
> 它们在私有仓库 `chat-collector-hooks/collector-key/` 中。开箱即用请直接下载 Release 里的 exe。

### 2.4 运行时配置

数据与本机状态都不入库（见 `.gitignore`）：

```
archive/
├── tokens.json     # 上游 token、账号、库路径
├── app.json        # { "weflowPort": 5036, "qqflowPort": 5037 }
└── keys/           # 密钥（自动写入，勿提交）
.cache/qq/          # QQ 直读索引（约 300 MB，可删可重建）
```

`archive/tokens.json`：

```json
{
  "weflow": "<token>",
  "qqflow": "<token>",
  "qq": "1816388260",
  "wechatWxid": "wxid_xxxxxxxx_beff",
  "wechatDbRoot": "D:\\...\\db_storage",
  "qqDb": "D:\\...\\nt_msg.db"
}
```

也可用环境变量覆盖：`QQ_DB_PATH` / `QQ_DB_KEY` / `QQ_UIN`。

---

## 3. 密钥怎么来

数据库是加密的，必须先拿到密钥。密钥在**客户端登录、打开数据库的那一刻**自动取得，并做一次自校验；
成功后写入本地 `archive/`，长期复用，不需要每次手动输入。

取得密钥的模块涉及对目标客户端的运行时分析，属于**个人本地使用**范畴，不在本仓库分发。
若本地没有该模块，也可以在本地服务里手动填入密钥，后续流程完全一致。

---

## 4. 和 qqflow / weflow / QCE 的区别

|  | qqflow | weflow | QCE（离线导出） | **本项目** |
|---|---|---|---|---|
| 定位 | QQ 本地 API 服务 | 微信本地 API 服务 | 导出成文件 | ChatLab 数据源插件 |
| 密钥 | 需要你提供 | 需要你提供 | 导出时自带 | **登录期自动获取** |
| 数据完整性 | 本机截断（100 万 / 142 万） | 准确 | 取决于导出范围 | **qqdirect 补全** |
| `since` 增量 | 不生效 | 生效 | 不支持 | **两者都兼容** |
| 实时性 | 有截断点后不再增长 | 实时 | 静态 | 直读主库 + 定时刷新 |
| ChatLab 接入 | 需自写适配 | 需自写适配 | 导入文件 | **bridge 即插即用** |
| 头像/昵称 | 部分 | 有 | 有 | 补齐（含 data URI） |

完整实测数据见 [docs/COMPARISON.md](docs/COMPARISON.md)。

---

## 5. 目录结构

```
chat-collector/
├── bridge/             ChatLab 数据源实现
│   ├── bridge.mjs      会话/消息、增量合并、头像内联、appmsg 富文本
│   └── chatlab-split.mjs   拆分超大段落（避免批量摘要失败）
├── qqdirect/           QQ 直读索引
│   ├── config.mjs      路径/密钥解析（env > archive）
│   ├── qqdec.mjs       解密本地库
│   ├── qqparse.mjs     消息体解析（文本/发送者/链接/文件名）
│   ├── qqscan.mjs      分块扫描
│   ├── qqbuildscan.mjs 双向扫描 + 看门狗（避开损坏页）
│   ├── qqfinalize.mjs  合并生成索引
│   ├── auto.mjs        定时增量（按会话窗口 + id 去重）
│   ├── catchup.mjs     按会话补齐历史空洞
│   ├── qqmembers.mjs   导出 uid→昵称/QQ 号映射
│   └── c2c-salvage.mjs 私聊表损坏时的抢救式读取
├── collector/          桌面采集器（WinForms，源码含界面，密钥模块见私有仓库）
├── scripts/            头像导出、媒体回填
└── docs/               架构、对比、ChatLab 协议、排障
```

---

## 6. 已知问题与设计取舍

### 6.1 QQ 增量用“全局最新时间”作门槛（已修复）

早期增量逻辑用全局 `maxKnown` 判断：

```js
if (!(r.ts > maxKnown)) continue   // ❌ 会话级空洞
```

某个群自己的最新消息一旦落后于全局最大值，它中间那段就永远不会被补，表现为“索引停在某一天”。
现在改为 **10 天窗口 + 按消息 id 去重**：

```js
const since = Math.floor(Date.now()/1000) - 10*86400
if (r.ts < since) { stop = true; continue }
const seen = new Set(oldLines.map(l => JSON.parse(l).id))
const add = arr.filter(m => !seen.has(m.id))
```

历史空洞由 `catchup.mjs` 兜底。详见 [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)。

### 6.2 上游库的写入延迟

本地库有预写日志，新消息先进日志、后落主库。本项目只读主库，因此最新的几小时可能缺席。
应急：让客户端完全退出一次，日志会合并回主库，5 分钟内自动增量补齐。

### 6.3 损坏页

库内存在少量损坏区域，单向扫描会卡住。`qqbuildscan.mjs` 采用双向扫描 + 看门狗，覆盖 99%+。

### 6.4 私聊表

私聊数据所在的表在部分快照下不可读，此时私聊会话会缺席；`c2c-salvage.mjs` 会分块抢救。

### 6.5 ChatLab 批量摘要 / 话题失败

| 现象 | 根因 | 处理 |
|---|---|---|
| 达到模型输出上限 | `maxTokens` 默认 4096 | 模型配置改 16384 |
| 批量摘要中途停 | 单段落消息过多 | `bridge/chatlab-split.mjs` 拆到 ≤400 |
| 无法开始生成话题 | `meta.owner_id` 必须是成员 id | bridge 已补 `ownerId` |

---

## 7. 开发

```powershell
node qqdirect\qqbuildscan.mjs   # 双向扫描（约 10 分钟）
node qqdirect\qqfinalize.mjs    # 生成索引
node qqdirect\auto.mjs          # 增量
```

索引落在 `.cache/qq/v2/`，可随时删除重建。全部模块 `node --check` 通过。

---

## 8. 入库内容

| 类别 | 入库 | 说明 |
|---|---|---|
| `bridge/` `qqdirect/` `scripts/` | ✅ | Node 源码 |
| `docs/` | ✅ | 架构、对比、协议、排障 |
| `collector/`（界面） | ✅ | Program / Forms / UiKit / 图标 |
| `collector/` 密钥模块、`hooks/` | ❌ | 在私有仓库 `chat-collector-hooks` |
| `*.exe` `*.dll` `*.obj` | ❌ | 构建产物 |
| `archive/` `.cache/` `*.db` `*.jsonl` | ❌ | 数据、索引、密钥 |

---

## 9. 免责声明

只读取**你自己机器上、你自己账号**的本地数据库文件，所有数据与密钥都不离开本机。
请遵守所在地法律与平台服务条款；不要用于获取他人聊天记录。

---

## 10. 相关文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 数据流、端口、模块边界
- [docs/COMPARISON.md](docs/COMPARISON.md) — 与 qqflow / weflow / QCE 的实测对比
- [docs/CHATLAB.md](docs/CHATLAB.md) — 数据源协议与常见坑
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — 踩坑记录
- [docs/build.md](docs/build.md) — 运行与配置
