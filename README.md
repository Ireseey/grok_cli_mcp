# grok-cli-mcp

把 Grok CLI（`grok` / `grok-legacy`）封装成 MCP 服务（stdio 与 Streamable HTTP）、OpenAI 兼容 HTTP 桥，以及管理页 `/ui`。

镜像：`ghcr.io/ireseey/grok-cli-mcp:latest`

- 默认模型：`grok-4.7`（`GROK_MCP_DEFAULT_MODEL`）
- 默认 effort：`high`（`GROK_MCP_DEFAULT_EFFORT`）
- 默认传输：`stdio`（HTTP 须设 `GROK_MCP_TRANSPORT=http`）
- HTTP 默认监听：`0.0.0.0:8080`（`GROK_MCP_HOST` / `GROK_MCP_PORT`；以日志里的 `http ready http://...` 为准）
- MCP：`/mcp`（POST / GET / DELETE）
- OpenAI 桥：`/v1/models`、`/v1/chat/completions`、`/v1/responses`
- 健康检查：`/healthz`
- 管理页：`/ui`
- 单轮超时：`600000` ms（`GROK_MCP_TIMEOUT_MS`）

## 两条 CLI 通道

用 `GROK_MCP_CLI` 选择。登录文件都在 `/root/.grok/auth.json`，键不同，计费池也不同。

### unified（默认）

| 项 | 值 |
| --- | --- |
| 二进制 | `/usr/local/bin/grok`（2.x `[unified]`，Cursor agent harness） |
| 凭证 | `cursor::session`（也认 `$XDG_CONFIG_HOME/cursor/auth.json`；容器内 `XDG_CONFIG_HOME=/root/.grok/xdg`，并兼容 `~/.config/cursor`、`~/.cursor`） |
| 用量 | cursor.com included usage |
| effort | `none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`，以账号套餐实际开放的档位为准。免费档没有 effort 档位 |

这是 Cursor 的统一终端 CLI，不是 Cursor 桌面编辑器。镜像不包含、也不启动 Agents Window GUI。用量与 grok.com SuperGrok 周池分开；要合并账号，到 cursor.com/unify 或 accounts.x.ai/unify。要走 SuperGrok 周池，必须把 `GROK_MCP_CLI` 设为 `legacy`。

在容器里登录并核对身份（容器名与下面的 `docker run --name` 一致）：

```bash
docker exec -it -e NO_OPEN_BROWSER=1 GrokMCP /usr/local/bin/grok --no-leader login --device-auth
docker exec -it GrokMCP /usr/local/bin/grok --no-leader whoami --format json
```

### legacy

`GROK_MCP_CLI=legacy`，别名 `supergrok`、`stable`。

| 项 | 值 |
| --- | --- |
| 二进制 | `/usr/local/bin/grok-legacy`（1.0.106 稳定版包装脚本，自动探测 `127.0.0.1:7890` 本地代理） |
| 凭证 | `https://auth.x.ai::` |
| 用量 | grok.com SuperGrok 周池 |
| 模型 | `grok-legacy models` 的默认星号是 `grok-4.7`，另有 `grok-4.7-build-fast`、`grok-4.6`、`grok-4.5` |
| effort | 仅 `low`、`medium`、`high`、`xhigh` |

老 CLI 不接受 `none`、`minimal`、`max`。传入这三档时进程 rc=1 退出，并提示只用 `xhigh, high, medium, low`。MCP schema 仍列出七档，那是给 unified 2.x 留的；走 legacy 时只能传 `low` / `medium` / `high` / `xhigh`。

容器里直连 `auth.x.ai` 超时时，在宿主机用同版本 `grok 1.0.106` 登录：把 `GROK_HOME` 指到即将挂进容器的目录，并确认写出的文件属主在容器内可读。`1.0.106` 的 `usage --json` 不读账号，这是该版本的正常行为（`grok_usage` 同样如此）。

### 不要设置空的 `XAI_API_KEY`

不要设置 `XAI_API_KEY`。设成空字符串也会覆盖已经挂载的登录态。

## 启动

把宿主机登录目录挂到 `/root/.grok`，把仓库挂到 `/workspace`（镜像内 `GROK_MCP_CWD=/workspace`）。HTTP 模式必须加上 `GROK_MCP_TRANSPORT=http`，否则进程按默认 `stdio` 占用标准输入输出，不会监听端口。

两种网络方式二选一。

**`--net=host`**：容器与宿主机共用网络栈，服务直接出现在宿主机的 `0.0.0.0:8080`。legacy 包装脚本探测的 `127.0.0.1:7890` 就是宿主机上的代理。

```bash
export BRIDGE_ADMIN_KEY="$(openssl rand -hex 32)"
export BRIDGE_API_KEY="gcm-$(openssl rand -hex 24)"

docker run -d --name GrokMCP \
  --net=host \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -e BRIDGE_ADMIN_KEY \
  -e BRIDGE_API_KEY \
  -e GROK_MCP_TRANSPORT=http \
  -e GROK_MCP_CLI=unified \
  ghcr.io/ireseey/grok-cli-mcp:latest
```

池密钥也可以用 `gsb-` 前缀，与 `gcm-` 一样作为 `BRIDGE_API_KEY`。

**`-p 127.0.0.1:8080:8080`**：只把容器的 8080 发布到宿主机回环，局域网访问不到。容器自己的 `127.0.0.1` 不是宿主机，legacy 对 `127.0.0.1:7890` 的探测到不了宿主机代理。需要该代理时用 `--net=host`。

```bash
docker run -d --name GrokMCP \
  -p 127.0.0.1:8080:8080 \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -e BRIDGE_ADMIN_KEY \
  -e BRIDGE_API_KEY \
  -e GROK_MCP_TRANSPORT=http \
  -e GROK_MCP_CLI=unified \
  ghcr.io/ireseey/grok-cli-mcp:latest
```

就绪地址以日志为准：

```bash
docker logs GrokMCP 2>&1 | grep 'http ready'
```

**stdio**（默认传输，不走 HTTP 鉴权，不需要两把桥密钥）：

```bash
docker run --rm -i \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -e GROK_MCP_CLI=unified \
  ghcr.io/ireseey/grok-cli-mcp:latest
```

走 SuperGrok 时把 `GROK_MCP_CLI` 换成 `legacy`。

## 鉴权

| 范围 | 规则 |
| --- | --- |
| `BRIDGE_API_KEY` 已设置 | `/mcp`（POST / GET / DELETE）和全部 `/v1/*` 只接受 `Authorization: Bearer <BRIDGE_API_KEY>`。此时 `BRIDGE_ADMIN_KEY` 不能调用 `/mcp` 或 `/v1/*` |
| 未设置池密钥 | `/mcp` 与 `/v1/*` 改认 `Authorization: Bearer <BRIDGE_ADMIN_KEY>` |
| 两把都空 | `/mcp` 与 `/v1/*` 返回 503 |
| `BRIDGE_ADMIN_KEY` | 只负责管理页。`/ui` 页面入口公开；`/ui/api/*` 校验这把管理密钥 |
| `/healthz` | 公开，返回 200，响应里没有密钥 |
| stdio | 不走 HTTP 鉴权 |

```bash
curl -sS http://127.0.0.1:8080/healthz
```

管理页：`http://127.0.0.1:8080/ui`（端口以 `http ready` 那一行为准）。

## OpenAI 兼容桥

桥把消息交给本机 Grok CLI 执行，请求不去 `api.x.ai`。权限上限与 MCP 相同（`GROK_MCP_PERMISSION_CEILING`）。

| 路径 | 方法 |
| --- | --- |
| `/v1/models` | GET、POST |
| `/v1/chat/completions` | POST |
| `/v1/responses` | POST |

- `model` 以 `grok` 或 `composer` 开头时原样传给 `-m`，其余回落 `GROK_MCP_DEFAULT_MODEL`（默认 `grok-4.7`）。
- `reasoning_effort` 与 `effort` 都映射到 `--effort`。未传时用 `GROK_MCP_DEFAULT_EFFORT`（默认 `high`）。legacy 只接受 `low` / `medium` / `high` / `xhigh`；`none` / `minimal` / `max` 会报错退出。
- 桥无状态。`messages` 或 `input` 被拼成一条 `-p` 文本，服务端不保存会话。多轮由客户端每次带上完整上下文。
- `stream: true` 时，这一轮 CLI 结束后一次性输出 SSE，不是逐 token 推送。客户端超时不要短于 `GROK_MCP_TIMEOUT_MS`（默认 600000）。

```bash
curl -sS http://127.0.0.1:8080/v1/chat/completions \
  -H "Authorization: Bearer $BRIDGE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "grok-4.7",
    "reasoning_effort": "high",
    "messages": [
      {"role": "user", "content": "用三句话说明这个仓库的入口在哪里"}
    ]
  }'
```

prompt 文本的首字符不要是 `-`，原因见下一节。

## 在 Antigravity（反重力）里接入

全局配置：`~/.gemini/config/mcp_config.json`。

单仓库配置：`<仓库>/.agents/mcp_config.json`。该路径已在 `.gitignore` 中。仍然不要把密钥提交进 git，也不要强制加入跟踪。

HTTP 用字段 `serverUrl`。配置里不要写 `httpUrl`。`Authorization` 必须带 `Bearer ` 前缀。端口以 `docker logs` 里的 `http ready` 为准。

```json
{
  "mcpServers": {
    "grok": {
      "serverUrl": "http://127.0.0.1:8080/mcp",
      "headers": {
        "Authorization": "Bearer gcm-换成你的BRIDGE_API_KEY"
      },
      "timeoutSeconds": 600
    }
  }
}
```

stdio 示例：

```json
{
  "mcpServers": {
    "grok": {
      "command": "docker",
      "args": [
        "run", "--rm", "-i",
        "-v", "/绝对路径/.grok:/root/.grok",
        "-v", "/绝对路径/仓库:/workspace",
        "-e", "GROK_MCP_CLI=unified",
        "ghcr.io/ireseey/grok-cli-mcp:latest"
      ],
      "timeoutSeconds": 600
    }
  }
}
```

## MCP 工具、工作区与提问

`src/server.ts` 注册 7 个工具。每次真正调用 CLI 时，由 `src/argv.ts` 的 `buildHeadlessArgs` 组装参数，经 `spawn` 直接传 argv（不经 shell）：

```text
--no-leader --no-auto-update --no-alt-screen
--output-format <format>
-m <model> --effort <effort> -p <prompt>
```

按需追加 `--cwd`、`--resume`、`--continue`、`--session-id`、`--no-plan`，以及权限与沙箱参数。

把仓库挂到容器内 `/workspace`。工具的 `cwd` 传给 `--cwd`，应落在 `/workspace` 下（默认即 `GROK_MCP_CWD`）。多轮会话按 `session_id` 与 `cwd` 隔离。

| 工具 | 作用 |
| --- | --- |
| `grok_query` | 单次提问。prompt 传给 `-p`，可带 `model`（默认 `grok-4.7`）、`effort`（默认 `high`）、`cwd` |
| `grok_continue` | 在同一 `cwd` 下延续最近一次会话，对应 `--continue` |
| `grok_resume` | 用 `sessionId` 恢复指定会话，对应 `--resume`。长任务续跑用它，并保持与上一轮相同的 `cwd` |
| `grok_models` | 列出当前 CLI 通道可见的模型 |
| `grok_usage` | 查询用量。legacy 1.0.106 的 `usage --json` 不读账号，这是正常行为 |
| `grok_sessions` | 列出已有会话，便于取出 `sessionId` 再交给 `grok_resume` |
| `grok_review` | 只读审查。审查代码时用它，不要改成会写工作区的普通提问 |

提问时遵守这几条：

- prompt 不要以 `-` 开头。`-p` 的定义是 `-p, --single [<PROMPT>]`，下一个参数若以 `-` 开头，clap 会把它当成选项，报 `error: unexpected argument`。Markdown 列表不要放在整段 prompt 的第一行；先写一句普通文字，再写 `-` 列表。
- 长任务拆成多轮：用 `grok_sessions` 或上一轮返回的 `sessionId`，再调用 `grok_resume`（同一 `cwd`）。接着最近一轮也可以用 `grok_continue`。
- 只读看代码、做审查时用 `grok_review`。
- legacy 的 effort 只传 `low`、`medium`、`high`、`xhigh`。`none`、`minimal`、`max` 会报错；这三档只在 unified 且套餐开放时可用。

参数细节以会话里的 `tools/list` 为准。

## 权限上限与沙箱

`GROK_MCP_PERMISSION_CEILING` 默认 `default`。工具请求的权限不会高于这个上限。OpenAI 桥使用同一上限。

`read-only` 在没有 user namespace 的 Docker 里无法真正套上沙箱，会退回工具许可，并记录 `sandboxEnforced=false`。

容器不要为了放宽权限而加 `--privileged`。开启 `--privileged` 时，`read-only` 的 bwrap 沙箱可能锁住 `/root/.grok`，CLI 报 `Couldn't create session: Permission denied`。

## 环境变量

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `GROK_MCP_TRANSPORT` | `stdio` | `stdio` 走标准输入输出；设为 `http` 时才监听端口 |
| `GROK_MCP_HOST` | `0.0.0.0` | HTTP 监听地址 |
| `GROK_MCP_PORT` | `8080` | HTTP 监听端口。对外地址以日志 `http ready http://...` 为准 |
| `GROK_MCP_DEFAULT_MODEL` | `grok-4.7` | 未指定或无法传给 `-m` 时使用的模型 |
| `GROK_MCP_DEFAULT_EFFORT` | `high` | 未指定 effort 时传给 `--effort`。legacy 仅 `low` / `medium` / `high` / `xhigh` |
| `GROK_MCP_TIMEOUT_MS` | `600000` | 单轮 CLI 超时（毫秒） |
| `GROK_MCP_CWD` | 镜像内为 `/workspace` | 默认工作目录，传给 `--cwd` |
| `GROK_MCP_PERMISSION_CEILING` | `default` | 权限上限。`read-only` 在无 user namespace 时退回工具许可，并记录 `sandboxEnforced=false` |
| `GROK_MCP_CLI` | `unified` | `unified`，或 `legacy` / `supergrok` / `stable` |
| `BRIDGE_API_KEY` | 空 | 池密钥，形如 `gcm-...` 或 `gsb-...`。设置后 `/mcp` 与 `/v1/*` 只认它 |
| `BRIDGE_ADMIN_KEY` | 空 | 管理密钥。校验 `/ui/api/*`；未设池密钥时兼作 `/mcp` 与 `/v1/*` 的退路。两把都空时这两类路由返回 503 |
| `GROK_HOME` | CLI 默认位置 | 宿主机用 grok 1.0.106 登录时，指向挂进容器的配置目录 |
| `XDG_CONFIG_HOME` | 容器内 `/root/.grok/xdg` | 兼容 Cursor `auth.json` |
| `NO_OPEN_BROWSER` | 未设 | 设备码登录时设为 `1` |
| `XAI_API_KEY` | 不要设置 | 不要设置。空字符串也会覆盖已挂载的登录态 |

## 本地运行与构建

```bash
npm ci
npm test
npm run build
```

stdio（默认）：

```bash
node dist/index.js
```

HTTP：

```bash
export BRIDGE_ADMIN_KEY="$(openssl rand -hex 32)"
export BRIDGE_API_KEY="gcm-$(openssl rand -hex 24)"
GROK_MCP_TRANSPORT=http node dist/index.js
```

镜像：

```bash
docker build -t grok-cli-mcp .
```

本地镜像的运行方式与上文 `docker run` 相同，把镜像名换成 `grok-cli-mcp` 即可。进程在 HTTP 模式下打印 `http ready http://...` 后，再用该地址访问 `/healthz`、`/ui`、`/mcp` 或 `/v1/*`。
