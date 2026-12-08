# grok-cli-mcp

把本机的 [Grok CLI](https://docs.x.ai/build/overview)（Grok Build）包成 MCP。给 Claude、Cursor、反重力用。

没传 `model` 时固定 `-m grok-4.7`，没传 `effort` 时固定 `--effort high`。这就是 TUI 右下角的 **Grok 4.7 (high)**。

## 目录

- [启动](#启动)
- [登录](#登录)
- [未登录](#未登录)
- [和 CLI 的对应关系](#和-cli-的对应关系)
- [工具](#工具)
- [反重力](#反重力)
- [镜像为什么还会下载](#镜像为什么还会下载)
- [环境变量](#环境变量)
- [本地运行](#本地运行)

## 启动

宿主机先把 `~/.grok` 准备好（目录可以先空着）。统一版的登录要在容器里做，见下一节。然后：

```bash
docker run -d --name GrokMCP \
  -p 127.0.0.1:8080:8080 \
  -e GROK_MCP_TRANSPORT=http \
  -e GROK_MCP_DEFAULT_MODEL=grok-4.7 \
  -e GROK_MCP_DEFAULT_EFFORT=high \
  -e GROK_MCP_PERMISSION_CEILING=read-only \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -w /workspace \
  ghcr.io/ireseey/grok-cli-mcp:latest
```

要点：

- `-v "$HOME/.grok:/root/.grok"` 是登录目录。容器里的路径必须是 `/root/.grok`。
- 第二个 `-v` 是要让 Grok 读写的仓库。
- **不要**加 `-e XAI_API_KEY`，也不要在 Compose 里写 `XAI_API_KEY: ${XAI_API_KEY}`。空字符串会盖掉挂载的登录。
- `read-only` 是权限上限：只读沙箱。更松的模式会被拒绝。

stdio（本机直接起，不经过 HTTP）：

```bash
docker run --rm -i \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -w /workspace \
  ghcr.io/ireseey/grok-cli-mcp:latest
```

健康检查：`curl -s http://127.0.0.1:8080/healthz`。看 `authJson` 是否为 `true`。MCP 端点是 `http://127.0.0.1:8080/mcp`。

## 登录

镜像里的 CLI 是统一版 Grok Build（`grok --version` 带 `[unified]`，例如 `grok 2.0.15 (…, public 1.0.106) [unified]`）。

宿主机 PATH 上的 `grok` 经常仍是公开版 `1.0.106`，**没有** `[unified]`。那只二进制：

- 不认识 `whoami`。`grok whoami --format json` 会报 `unexpected argument '--format'`，Usage 是 `grok --reasoning-effort <EFFORT> <PROMPT>...`。
- `grok login` 成功也只是把 OIDC 写进 `~/.grok/auth.json` 的 `https://auth.x.ai::…` 槽（字段名是 `key` / `refresh_token`）。

容器里的统一版 `whoami` 跟 Cursor 的 `agent status` 一样，只看 `accessToken` / `refreshToken`。所以上面那份 `auth.json` 挂进去之后，它仍然打印：

```json
{"status":"unauthenticated","isAuthenticated":false,"hasAccessToken":false,"hasRefreshToken":false,"message":"Not logged in"}
```

这不是没挂载，也不是空的 `XAI_API_KEY`。不要改现有的 `docker run`。用**容器里的**二进制登录，凭证会写到已经挂上的 `/root/.grok/xdg`（`XDG_CONFIG_HOME`，并链到 `~/.config/cursor` 和 `~/.cursor`）：

```bash
docker exec -it GrokMCP /usr/local/bin/grok login --device-auth
docker exec GrokMCP /usr/local/bin/grok whoami --format json
docker exec GrokMCP /usr/local/bin/grok --version
```

镜像设了 `NO_OPEN_BROWSER=1`。如果这只二进制没有 `--device-auth`，去掉它再跑，终端会打印链接，在宿主机浏览器打开。`isAuthenticated` 为 `true` 才算登录成功。

不要在 Grok 的对话框里执行 `whoami`。那是 Linux 用户名，不是 Grok 账号。

只用 API key、不挂目录时才传非空的 `-e XAI_API_KEY=xai-...`。两种方式不要混着传一个空 key。

## 未登录

`grok_models` 返回 `You are not authenticated` 和 `Default model: default` 时，按顺序看。返回里的 `whoami`、`version`、`authFile`、`cursorAuth` 就是容器里这两条命令的结果，不必再猜。

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 容器日志 `auth.json=no` 且 `cursorAuth=no` | 两处都没有凭证 | 先按上一节在容器里 `grok login`。挂载仍是 `-v "$HOME/.grok:/root/.grok"` |
| `whoami.hasAccessToken` 为 false，但 `authFile` 有 `https://auth.x.ai::` | 公开版 1.0.106 的 OIDC 槽。统一版不把它当 access/refresh | 同上，用容器里的 `/usr/local/bin/grok login`。不要改 docker run |
| 宿主机 `grok whoami --format json` 报 `unexpected argument '--format'` | 宿主机是公开版，不是 `[unified]` | 不要用宿主机这条命令判断登录。看容器里的 `whoami` |
| stderr 里有 `StoredLogin` 或 `can't read the login store` | 旧格式 `auth.json`，统一 CLI 解析不了 | 用统一 CLI 重新 `grok login` |
| 传了空的 `XAI_API_KEY` | 空变量会盖掉挂载 | 删掉这个环境变量 |
| Docker 建了一个空目录 | 宿主机路径当时不存在 | 先登录再启动，删掉空容器重跑 |

`authFile` 和 `cursorAuth` 只含键名、类型和非空字段名，不含令牌。`string:12` 表示那个字段是 12 个字符的字符串。`tokenFields` 列出非空的 `key` / `refresh_token` / `accessToken` / `refreshToken`，仍然不带内容。

容器启动时 stderr 有一行：

```text
grok-cli-mcp: HOME=/root GROK_HOME=/root/.grok auth.json=yes cursorAuth=no XDG_CONFIG_HOME=/root/.grok/xdg XAI_API_KEY=unset
```

`auth.json=yes` 同时 `cursorAuth=no`，就是这次的情况：OIDC 文件在，统一版还没登录。

不经过 MCP，直接看 CLI：

```bash
docker exec GrokMCP /usr/local/bin/grok whoami --format json
docker exec GrokMCP /usr/local/bin/grok --version
docker exec GrokMCP /usr/local/bin/grok models
```

容器里这一行必须带 `[unified]`。宿主机 `grok --version` 可以是不带这个标记的 `1.0.106`，那只说明宿主机的登录不能给容器用。

## 和 CLI 的对应关系

名字和 `grok --help` 一致。调用工具时，参数说明和返回里的 `hint` 会再列一遍。不能超过 `GROK_MCP_PERMISSION_CEILING`。

| 传入 | 实际旗标 |
| --- | --- |
| `model` 省略 | `-m grok-4.7` |
| `effort` | `--effort`：`none` `minimal` `low` `medium` `high` `xhigh` `max`。默认 `high` |
| `permission_mode: default` | 不追加，沿用 `~/.grok/config.toml` |
| `acceptEdits` | `--permission-mode acceptEdits` |
| `auto`（别名 `auto-review`） | `--permission-mode auto` |
| `dontAsk` | `--permission-mode dontAsk` |
| `bypassPermissions` | `--permission-mode bypassPermissions` |
| `plan` | `--permission-mode plan` |
| `always-approve`（别名 `yolo`）或 `always_approve: true` | `--always-approve` |
| `read-only` | `--sandbox read-only` 加 `--permission-mode dontAsk` |
| `sandbox` | `strict` / `read-only` / `workspace` / `enabled` / `disabled` |
| `no_plan: true` | `--no-plan`。不能和 `plan` 一起用 |
| `output_format` | `plain` `json` `streaming-json` `streaming-messages-json` `stream-json` |

`grok_review` 固定只读沙箱，不受上限放松。`read-only` 需要容器里的 `bwrap`（镜像已装）。

右下角的 **Grok 4.7** 是模型 id `grok-4.7`，**(high)** 是 effort。`grok models` 里带星号的 default 可以是另一个 id，本服务没传 `model` 时仍然用 `grok-4.7`。

## 工具

在对话里直接点名工具即可。

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `grok_query` | 单轮提问 | `prompt`，以及上表里的可选参数，`session_id`，`continue`，`new_session`，`cwd` |
| `grok_continue` | 继续当前目录最近一次会话 | `prompt` 及上表 |
| `grok_resume` | `--resume` | `session_id`，`prompt` 及上表 |
| `grok_models` | `grok models`。未登录会报错，并带 `authFile` | 无 |
| `grok_sessions` | 列出会话或搜索 | `query`，`limit`，`all`，`cwd` |
| `grok_review` | 只读审查 git diff | `focus`，`model`，`effort`，`cwd` |

`session_id` 用上一次 `grok_query` 返回的 `sessionId`。`continue` 不能和 `session_id` 一起用。

超时默认 600 秒（`GROK_MCP_TIMEOUT_MS`）。effort 为 `high` 时，客户端超时请设到 600 秒以上。

## 反重力

不在商店里，自己写配置。全局：`~/.gemini/config/mcp_config.json`。只给当前仓库：`<仓库>/.agents/mcp_config.json`。

```json
{
  "mcpServers": {
    "grok": {
      "command": "docker",
      "args": [
        "run", "--rm", "-i",
        "-v", "/home/你/.grok:/root/.grok",
        "-v", "/home/你/仓库:/workspace",
        "-w", "/workspace",
        "-e", "GROK_MCP_PERMISSION_CEILING=read-only",
        "-e", "GROK_MCP_TIMEOUT_MS=600000",
        "ghcr.io/ireseey/grok-cli-mcp:latest"
      ],
      "timeoutSeconds": 600
    }
  }
}
```

这里不要写 `XAI_API_KEY`。保存后重开一次。

## 镜像为什么还会下载

Docker 按层下载。`Already exists` 是本地已经有的层，不会再下。`Pull complete` 才是这次新下的。

层是分开的，从底往上大概是：

1. `node:22-bookworm-slim`
2. apt（bash、bubblewrap、git、zstd）
3. Grok CLI 二进制，大约 310MB。只有安装脚本或 `GROK_CLI_VERSION` 变了才会重新下载
4. npm 生产依赖
5. `dist/` 和 entrypoint。改服务代码通常只动这一层

CLI 一次小升级仍然要重下那一个 310MB 的文件。Docker 不对单个二进制做差量。改 MCP 代码不应该再把 node、apt 和 CLI 一起下回来。发布 workflow 使用 GitHub Actions 缓存，让没改过的层摘要保持不变。

## 环境变量

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `GROK_MCP_TRANSPORT` | `stdio` | `stdio` 或 `http` |
| `GROK_MCP_HOST` / `GROK_MCP_PORT` | `0.0.0.0` / `8080` | 仅 HTTP |
| `GROK_MCP_DEFAULT_MODEL` | `grok-4.7` | 省略 `model` 时的 `-m` |
| `GROK_MCP_DEFAULT_EFFORT` | `high` | 省略 `effort` 时的 `--effort` |
| `GROK_MCP_PERMISSION_CEILING` | `default` | 上表里的权限名。别名 `yolo`、`auto-review` 仍可用 |
| `GROK_MCP_TIMEOUT_MS` | `600000` | 单次 CLI 超时 |
| `GROK_BINARY` | 镜像里 `/usr/local/bin/grok` | CLI 路径 |
| `XAI_API_KEY` | 不设置 | 仅在不用挂载时传入非空 key。空值会被丢掉 |
| `XDG_CONFIG_HOME` | `/root/.grok/xdg` | 统一版 Cursor 凭证目录，落在已挂载的 `~/.grok` 里 |
| `NO_OPEN_BROWSER` | `1` | 容器里 `grok login` 打印链接，不调用 `xdg-open` |

容器内 `GROK_HOME` 固定 `/root/.grok`。不要把宿主机路径用 `-e GROK_HOME=` 传进去。

## 本地运行

需要 Node.js 22+，并且 `grok` 在 `PATH` 上。

```bash
npm ci
npm test
npm run build
node dist/index.js
```

HTTP：`GROK_MCP_TRANSPORT=http node dist/index.js`。

发布镜像时，改服务代码不应让 CLI 那一层失效。要换 CLI 版本：

```bash
docker build --build-arg GROK_CLI_VERSION=2.0.15 -t grok-cli-mcp .
```
