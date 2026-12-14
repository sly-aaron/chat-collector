# 运行与配置

## 依赖

- Node.js ≥ 22（使用内置 `node:sqlite`）
- 微信 / QQ 的本地阅读服务（`weflow-server` :5036、`qqflow-server` :5037）

## 启动

```powershell
node bridge/bridge.mjs --platform wechat --port 5034
node bridge/bridge.mjs --platform qq     --port 5035
```

## QQ 索引

```powershell
node qqdirect/qqmembers.mjs       # uid → 昵称/QQ 号
node qqdirect/qqbuildscan.mjs     # 双向扫描（约 10 分钟）
node qqdirect/qqfinalize.mjs      # 生成 index.json + 每个会话的 jsonl
node qqdirect/auto.mjs            # 之后每 5 分钟跑一次增量
```

## 配置

`archive/tokens.json` 提供上游 token 与库路径；`archive/app.json` 记录端口。
也可用环境变量覆盖：

| 变量 | 含义 |
|---|---|
| `QQ_DB_PATH` | QQ 主库路径（`nt_msg.db`） |
| `QQ_DB_KEY` | QQ 密钥（16 字节） |
| `QQ_UIN` | 自己的 QQ 号（用于头像/ownerId） |

优先级：环境变量 > `archive/` 下的文件。

---

## 维护提示（发版时）

GitHub Release 正文如果用 PowerShell 的 `Invoke-RestMethod` 上传，必须显式用 UTF-8 字节，否则中文会变成 `?`：

```powershell
$json  = @{ body = $notes } | ConvertTo-Json
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
Invoke-RestMethod -Method Patch -Uri $api -Headers @{
  Authorization = "token $env:GH_TOKEN"
  'Content-Type' = 'application/json; charset=utf-8'
} -Body $bytes
```

仓库里的 `.md` 走 git 推送，不受影响。
