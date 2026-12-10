# Chat Collector · ChatLab 本地聊天数据源

> 把微信 / QQ 的本地聊天记录，变成 **ChatLab 可以直接订阅、AI 可分析的数据源**。
> 两个 HTTP 端点接进 ChatLab，增量同步、头像昵称、链接正文都由本项目补齐。

```
微信 ──► 本地阅读服务 :5036 ─┐
                             ├─► bridge :5034 / :5035 ──► ChatLab
QQ   ──► 本地索引服务 :5037 ─┤        （远程数据源）
         └► qqdirect 直读补全 ┘
```

- 不需要导出成文件再手工导入
- 不需要改 ChatLab：它按“远程数据源”协议来拉
- 微信、QQ 各自一个端点，可单独启停

实测规模：微信 667 会话 / 23 万+ 条；QQ 106 个群 / 142 万+ 条。

---

## 组成

| 组件 | 作用 | 端口 |
|---|---|---|
| **bridge** | ChatLab 远程数据源实现：`/sessions`、`/sessions/:id/messages` | 5034 微信 / 5035 QQ |
| **qqdirect** | 直读 QQ 本地库，补全上游索引的截断 | — |
| **collector** | Windows 桌面采集器（托盘常驻，一键启停与取密钥） | — |
| 微信阅读服务 | 直读微信本地库，提供标准 API | 5036 |
| QQ 索引服务 | 索引 QQ 本地库，提供同样的 API | 5037 |

---

## 快速开始

### 前置

- Windows 10/11 x64，Node.js ≥ 22（使用内置 `node:sqlite`）
- 微信 4.x / QQ NT
- ChatLab 0.37+

### 启动

```powershell
tools\weflow-server\weflow-server.exe --port 5036
tools\qqflow\qqflow-server.exe      --port 5037
node bridge\bridge.mjs --platform wechat --port 5034
node bridge\bridge.mjs --platform qq     --port 5035
```

或直接运行采集器（会自动拉起上面四个服务）：

```
collector\ChatCollector.exe            # 显示窗口
collector\ChatCollector.exe --silent   # 静默驻留托盘
```

开箱即用的 exe 见 [Release](https://github.com/sly-aaron/chat-collector/releases)。

### 接进 ChatLab

设置 → **数据源** → 添加，加两次：

| 字段 | 微信 | QQ |
|---|---|---|
| 名称 | 微信归档 | QQ 归档 |
| 服务器地址 | `http://127.0.0.1:5034/api/v1` | `http://127.0.0.1:5035/api/v1` |
| 访问令牌 | 任意（如 `1`） | 任意（如 `1`） |
| 拉取间隔 | 5–15 分钟 | 5–15 分钟 |
| 每次拉取 | 1000 | 1000 |

保存后进入「管理订阅」，勾选会话。首次全量（QQ 单会话首批 2 万条），之后按 `since` 增量。

### 配置

```
archive/
├── tokens.json     # 上游 token、账号、库路径
├── app.json        # { "weflowPort": 5036, "qqflowPort": 5037 }
└── keys/           # 密钥（自动写入）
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

## 资源占用

实测（QQ 144 万条 / 微信 23 万条）：

| 项 | 数值 |
|---|---|
| QQ 索引服务常驻内存 | ~802 MB（全部消息驻留内存） |
| 桥接（QQ） | 88 MB 常驻（头像走磁盘缓存，不再每次下载） |
| 微信索引服务 | 52 MB |
| 磁盘（QQ 索引缓存） | ~1.8 GB，可删可重建 |
| QQ 全量建索引 | 17–25 s |
| QQ 增量（10 天窗口） | 3–5 s |

QQ 侧只需要**一个**索引服务：解析、群名、成员名册、头像都由它提供；
`qqdirect` 只负责补历史空洞与生成 uid→QQ 号映射表。

## 开发

```powershell
node qqdirect\qqbuildscan.mjs   # 双向扫描（约 10 分钟）
node qqdirect\qqfinalize.mjs    # 生成索引
node qqdirect\auto.mjs          # 增量
```

索引落在 `.cache/qq/v2/`，可随时删除重建。

---

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 数据流与端口
- [docs/CHATLAB.md](docs/CHATLAB.md) — 数据源协议与接入细节
- [docs/build.md](docs/build.md) — 运行与配置
