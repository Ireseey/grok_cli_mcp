# grok-cli-mcp

把官方 [Grok CLI](https://docs.x.ai/build/overview)（Grok Build）包成 MCP server，用 Docker 跑。宿主已经 `grok login` 之后，**把 `~/.grok` 挂进容器**即可，不必再传 API key。

```bash
docker pull ghcr.io/ireseey/grok-cli-mcp:latest
```

未指定 `model` 的调用一律带 `-m grok-4.7`，未指定 `effort` 一律带 `--effort high`。这就是 CLI 右下角的 **Grok 4.7 (high)**。

## 目录

- [登录（先看这个）](#登录先看这个)
- [未登录排查](#未登录排查)
- [启动](#启动)
- [和 CLI 界面的对应关系](#和-cli-界面的对应关系)
- [反重力（Antigravity）](#反重力antigravity)
- [工具](#工具)
- [环境变量](#环境变量)
- [健康检查、超时、权限上限](#健康检查超时权限上限)
- [本地运行（无 Docker）](#本地运行无-docker)
- [镜像里的 CLI](#镜像里的-cli)
- [测试](#测试)
- [发布](#发布)
- [开发布局](#开发布局)

## 登录（先看这个）

容器里没有你的账号。**默认、也是推荐的方式**是挂载宿主机已经登录好的目录：

```bash
# 宿主机登录一次。凭证写在 ~/.grok（含 auth.json、会话、config.toml）
curl -fsSL https://x.ai/cli/unified/install.sh | bash
grok login
test -f "$HOME/.grok/auth.json" && echo "login ok"
```

之后每次启动都加上这一卷，容器内路径固定是 `/root/.grok`：

```bash
-v "$HOME/.grok:/root/.grok"
```

镜像把 `HOME=/root`、`GROK_HOME=/root/.grok`。CLI 只认容器里的这个目录，不会去读宿主机路径。

只有不想挂目录、改用无头 key 时才传 key，而且值必须是真的、非空的：

```bash
-e XAI_API_KEY="xai-你的key"
```

> **不要同时传入空的或未设置的 `XAI_API_KEY`。**
> `-e XAI_API_KEY`（没有等号）、Compose 里的 `XAI_API_KEY: ${XAI_API_KEY}`，在变量为空时会把空字符串送进容器。CLI 看到「变量已设置」就改走 API key 登录，**盖掉**挂载的 `~/.grok`，于是 `grok_models` 返回 `You are not authenticated`。
> 用挂载登录时，命令行和 `mcp_config.json` 里都不要出现 `XAI_API_KEY`。

两种方式二选一。挂载和一把**非空** key 可以并存（会话令牌优先于 key），但空 key 不行。

## 未登录排查

`grok_models` / `grok_query` 出现 `You are not authenticated` 时，按下面顺序看。

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 宿主机 `grok` 已登录，容器里没有 | 没挂 `~/.grok`，或挂错路径 | 使用下面的启动命令，确认有 `-v "$HOME/.grok:/root/.grok"` |
| 挂了目录仍然是 `You are not authenticated`，且 CLI 日志里有 `expected struct StoredLogin` / `can't read the login store` | `auth.json` 还是旧 CLI 的格式。统一 CLI（镜像现在装的这个）不认 | 宿主机执行 `grok login`（`https://x.ai/cli/unified/install.sh`），让它重写 `~/.grok/auth.json`，然后重启容器。`docker run` 不用改 |
| `auth.json` 不存在 | 宿主机其实没写成文件（只开过 TUI、或登录在另一个用户下） | 在**同一用户**下执行 `grok login`，再 `ls -la "$HOME/.grok/auth.json"` |
| Docker 新建了一个空目录 | 宿主机路径当时不存在，Docker 会造一个空的挂载点 | 先 `mkdir -p "$HOME/.grok"` 并完成登录，删掉空容器后重跑 |
| 启动日志里 `GROK_HOME` 是宿主机路径 | 把 `/Users/you/.grok` 之类传进了容器，容器里没有这个路径 | 容器内必须是 `GROK_HOME=/root/.grok`。不要把宿主机的 `GROK_HOME` 原样 `-e` 进去 |
| 只有 key、没有挂载 | key 空、过期、或多了空格 | 换一把非空 key，或改回挂载 |

容器启动时会在 **stderr** 打一行（不会进 MCP 的 stdout）：

```text
grok-cli-mcp: HOME=/root GROK_HOME=/root/.grok auth.json=yes XAI_API_KEY=unset
```

`auth.json=no` 且 `XAI_API_KEY=unset` 就是未登录。空的 key 会被丢掉，并多一行 `ignored empty XAI_API_KEY`。

先不经 MCP，直接在容器里问 CLI：

```bash
docker run --rm \
  -v "$HOME/.grok:/root/.grok" \
  -e HOME=/root \
  -e GROK_HOME=/root/.grok \
  --entrypoint grok \
  ghcr.io/ireseey/grok-cli-mcp:latest models
```

这里不要加 `XAI_API_KEY`。输出里不应再出现 `You are not authenticated`。

## 启动

`cwd` 是**容器内**路径。仓库挂到 `/workspace` 之后，工具参数用 `"/workspace"` 或它的子目录，不要传宿主机路径。不要加 `-t`，MCP stdio 不能是 TTY。

### stdio

给 Claude Desktop、Cursor、反重力当本地进程拉起。默认模型 `grok-4.7`、effort `high`、权限上限 `default`（不额外加旗标，沿用 `~/.grok/config.toml`）。

```bash
docker run --rm -i \
  -e HOME=/root \
  -e GROK_HOME=/root/.grok \
  -e GROK_MCP_DEFAULT_MODEL=grok-4.7 \
  -e GROK_MCP_DEFAULT_EFFORT=high \
  -e GROK_MCP_PERMISSION_CEILING=default \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -w /workspace \
  ghcr.io/ireseey/grok-cli-mcp:latest
```

只读沙箱把最后那个权限变量改成 `read-only`。要 CLI 状态栏的 always-approve，改成 `yolo` 或 `always-approve`。

### HTTP

Streamable HTTP。MCP 端点是 `/mcp`，健康检查是 `/healthz`。

```bash
docker run -d --name grok-mcp \
  -p 127.0.0.1:8080:8080 \
  -e HOME=/root \
  -e GROK_HOME=/root/.grok \
  -e GROK_MCP_TRANSPORT=http \
  -e GROK_MCP_DEFAULT_MODEL=grok-4.7 \
  -e GROK_MCP_DEFAULT_EFFORT=high \
  -e GROK_MCP_PERMISSION_CEILING=default \
  -e GROK_MCP_TIMEOUT_MS=600000 \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -w /workspace \
  ghcr.io/ireseey/grok-cli-mcp:latest

curl -s http://127.0.0.1:8080/healthz
# MCP: http://127.0.0.1:8080/mcp
```

`healthz` 里 `authJson: true` 表示容器看见了 `/root/.grok/auth.json`。`apiKey` 应为 `false`，除非你故意传了非空 key。

### Compose

登录目录仍然是那一卷。文件里**没有** `XAI_API_KEY`。容器内 `GROK_HOME` 固定为 `/root/.grok`；要换宿主机目录用 `GROK_HOME_HOST`（旧的 `GROK_HOME` 仍表示宿主机路径，不要把它设成 `/root/.grok`）。

```bash
# 已发布镜像。不要用默认的 local 标签，也不要 --build
GROK_MCP_IMAGE_OWNER=ireseey docker compose run --rm -i --no-build grok-mcp
GROK_MCP_IMAGE_OWNER=ireseey docker compose --profile http up --no-build grok-mcp-http
```

自定义登录目录：

```bash
GROK_HOME_HOST="$HOME/.grok" GROK_MCP_IMAGE_OWNER=ireseey docker compose run --rm -i --no-build grok-mcp
```

## 和 CLI 界面的对应关系

TUI 用 `Shift+Tab` 轮换会话模式。状态栏上的 **auto-review**、**always-approve**、**plan** 和右下角的 **Grok 4.7 (high)** 对应到下面这些旋钮。工具参数不能超过环境变量设的权限上限。

### 模型与 effort（右下角）

| CLI 上看到的 | 环境变量（省略时的默认） | 工具参数 | 实际 argv |
| --- | --- | --- | --- |
| `Grok 4.7` | `GROK_MCP_DEFAULT_MODEL=grok-4.7` | `model` | `-m grok-4.7` |
| `(low)` / `(medium)` / `(high)` / `(xhigh)` | `GROK_MCP_DEFAULT_EFFORT` 同名 | `effort` 同名 | `--effort <level>` |
| 另外还有 `none`、`minimal`、`max` | 同上 | 同上 | CLI 2.0 接受的全部档位是 `none` `minimal` `low` `medium` `high` `xhigh` `max` |

`none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` 都是当前 Grok Build（`grok 2.0`，`--effort`，别名 `--reasoning-effort`）会接受的值。右下角括号里的 `high` 只是这一档，不是模型名的一部分。默认仍是 `high`。

### 权限与状态栏模式

这些名字和当前 Grok Build（`grok 2.0`，`--help`）一致。调用任一工具时，参数说明和返回里的 `hint` 都会再列一遍。

| 传入的值 | CLI 旗标 |
| --- | --- |
| `permission_mode: default` | 不追加（沿用 `~/.grok/config.toml`） |
| `acceptEdits` | `--permission-mode acceptEdits` |
| `auto`（别名 `auto-review`） | `--permission-mode auto` |
| `dontAsk` | `--permission-mode dontAsk` |
| `bypassPermissions` | `--permission-mode bypassPermissions` |
| `plan` | `--permission-mode plan` |
| `always-approve`（别名 `yolo`）或 `always_approve: true` | `--always-approve` |
| `read-only` | `--sandbox read-only --permission-mode dontAsk` |
| `sandbox`: `strict` / `read-only` / `workspace` / `enabled` / `disabled` | `--sandbox <profile>` |
| `no_plan: true` | `--no-plan`（不能和 `plan` 一起用） |
| `effort` | `--effort`：`none` `minimal` `low` `medium` `high` `xhigh` `max` |
| `output_format` | `plain` `json` `streaming-json` `streaming-messages-json` `stream-json` |

单次调用可以更严，不能更松。上限是 `read-only` 时再传 `always-approve` 或 `bypassPermissions` 会直接报错，报错里带上面这张表。`grok_review` 无视上限，始终是 `--sandbox read-only --permission-mode dontAsk`。

单次调用可以更严，不能更松。上限是 `read-only` 时再传 `always-approve` 会直接报错，不会偷偷放开。`grok_review` 无视上限，始终是只读沙箱。

`read-only` 和 `grok_review` 依赖 Linux 上的 bubblewrap（`bwrap`）。镜像里已经装了。没有 `bwrap` 时 CLI 会拒绝启动沙箱，这是预期失败，不会静默放开。

`yolo` / `always-approve` 会自动批准工具执行，只对可信仓库使用。

## 反重力（Antigravity）

反重力不在 MCP 商店里提供这个镜像，要自己写 `mcp_config.json`。App、IDE、CLI 读的是同一份结构。

| 范围 | 文件 |
| --- | --- |
| 所有项目 | `~/.gemini/config/mcp_config.json` |
| 仅当前工作区 | `<工作区>/.agents/mcp_config.json` |
| Windows | `%USERPROFILE%\.gemini\config\mcp_config.json` |

IDE：智能体侧边栏顶部 **…** → **MCP 服务器** → **管理 MCP 服务器** → **查看原始配置**。保存后重开一次反重力。列表里应出现服务器 `grok`，以及 `grok_query`、`grok_continue`、`grok_resume`、`grok_models`、`grok_sessions`、`grok_review`。

### 推荐：stdio + 挂载登录态

把两个路径换成自己的家目录和仓库。**不要**写 `XAI_API_KEY`。`high` 经常超过反重力默认的 180 秒工具超时，所以 `timeoutSeconds` 设成 600，和服务器的 `GROK_MCP_TIMEOUT_MS=600000` 对齐。

```json
{
  "mcpServers": {
    "grok": {
      "command": "docker",
      "args": [
        "run", "--rm", "-i",
        "-e", "HOME=/root",
        "-e", "GROK_HOME=/root/.grok",
        "-e", "GROK_MCP_DEFAULT_MODEL=grok-4.7",
        "-e", "GROK_MCP_DEFAULT_EFFORT=high",
        "-e", "GROK_MCP_PERMISSION_CEILING=default",
        "-e", "GROK_MCP_TIMEOUT_MS=600000",
        "-v", "/home/you/.grok:/root/.grok",
        "-v", "/home/you/src/repo:/workspace",
        "-w", "/workspace",
        "ghcr.io/ireseey/grok-cli-mcp:latest"
      ],
      "timeoutSeconds": 600
    }
  }
}
```

Windows 的卷写成 `C:\\Users\\you\\.grok:/root/.grok` 这种 Docker 认的形式。工作区配置不要提交密钥。

想要状态栏那种 always-approve，把 `GROK_MCP_PERMISSION_CEILING=default` 换成 `always-approve`。想要 auto-review，换成 `auto-review`。只读审查换成 `read-only`。

### 可选：只在 HTTP 已经跑起来时连地址

先用上面的 [HTTP](#http) 命令起容器（同样要挂 `~/.grok`），反重力不再写 `command`：

```json
{
  "mcpServers": {
    "grok": {
      "serverUrl": "http://127.0.0.1:8080/mcp",
      "timeoutSeconds": 600
    }
  }
}
```

### 可选：用 API key，不用登录目录

只有在不挂 `~/.grok` 时才加 key，而且必须非空。key 放用户级配置，不要写进会提交的 `.agents/mcp_config.json`。

```json
{
  "mcpServers": {
    "grok": {
      "command": "docker",
      "args": [
        "run", "--rm", "-i",
        "-e", "XAI_API_KEY",
        "-e", "GROK_MCP_DEFAULT_MODEL=grok-4.7",
        "-e", "GROK_MCP_DEFAULT_EFFORT=high",
        "-e", "GROK_MCP_PERMISSION_CEILING=read-only",
        "-v", "/home/you/src/repo:/workspace",
        "-w", "/workspace",
        "ghcr.io/ireseey/grok-cli-mcp:latest"
      ],
      "env": {
        "XAI_API_KEY": "xai-你的key"
      },
      "timeoutSeconds": 600
    }
  }
}
```

`-e XAI_API_KEY` 没有等号，是把反重力注入给 `docker` 的同名变量再传进容器。变量为空时不要用这段配置，改回挂载。

## 工具

在对话里**直接点名工具名称**即可调用，例如：「用 `grok_query`，effort 用 high，看这个仓库的认证流程。」

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `grok_query` | 单轮提问。不传 `session_id` 就是新会话 | `prompt`（必填）、`model`、`effort`、`permission_mode`、`no_plan`、`session_id`、`continue`、`new_session`、`cwd`、`output_format` |
| `grok_continue` | `--continue`，继续当前目录最近一次会话 | `prompt`、`model`、`effort`、`permission_mode`、`no_plan`、`cwd` |
| `grok_resume` | `--resume <session_id>` | `session_id`（必填）、`prompt`、`model`、`effort`、`permission_mode`、`no_plan`、`cwd` |
| `grok_models` | `grok models`。未登录时 CLI 仍可能打印 fallback 列表，本服务把它标成错误 | 无 |
| `grok_sessions` | `grok sessions list` 或 `search`。会话在挂载的 `~/.grok` 里 | `query`、`limit`、`all`、`cwd` |
| `grok_review` | 对 git 工作区做结构化评审。**始终**只读沙箱，即使上限是 `yolo` | `focus`、`model`、`effort`、`cwd` |

会话语义跟 CLI 一致：

- 不传 `session_id` / `continue`：新会话，结果里的 `sessionId` 留给下次 `grok_resume`
- `session_id`：`--resume`（可以是 id 或标题）
- `continue: true`：`--continue`，不能和 `session_id` 一起用
- `new_session: true`：`--session-id <uuid>`。不给 id 时由服务生成 UUID

点名示例：

- 「用 `grok_query`，effort 用 `xhigh`，`permission_mode` 用 `auto-review`，先说明这个仓库怎么认证。」
- 「用 `grok_review` 看当前 git diff。」评审始终只读。
- 「用 `grok_resume`，session_id 用上一轮返回的 sessionId，继续改。」
- 「用 `grok_models` 列出当前账号可用的模型。」未登录时工具以错误返回，并带上挂载提示。
- 「用 `grok_sessions` 列出这个仓库最近的会话。」

stdout 优先按 JSON 解析（`text`、`sessionId`、`type:error`）。解析失败时回退为纯文本。`output_format` 可以是 `json`（默认）、`streaming-json`、`plain`。

参数通过 `spawn` 的 argv 传递，prompt 不会进 shell。

## 环境变量

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `GROK_MCP_DEFAULT_MODEL` | `grok-4.7` | 未传 `model` 时的 `-m`。非法值回退到 `grok-4.7` |
| `GROK_MCP_DEFAULT_EFFORT` | `high` | 未传 `effort` 时的 `--effort`：`none` `minimal` `low` `medium` `high` `xhigh` `max` |
| `GROK_MCP_PERMISSION_CEILING` | `default` | `read-only` / `default` / `plan` / `yolo` / `auto-review`。别名：`always-approve`→`yolo`，`auto`→`auto-review` |
| `GROK_MCP_TIMEOUT_MS` | `600000` | 单次 CLI 超时（毫秒）。到点先 SIGTERM，约 1 秒后 SIGKILL |
| `GROK_MCP_MAX_STDOUT_BYTES` | `16777216` | 单次 stdout 上限，超出则杀掉进程 |
| `GROK_BINARY` | `grok`（镜像里是 `/usr/local/bin/grok`） | CLI 可执行文件 |
| `GROK_MCP_TRANSPORT` | `stdio` | `stdio` 或 `http` |
| `GROK_MCP_HOST` / `GROK_MCP_PORT` | `0.0.0.0` / `8080` | HTTP 监听地址。也认 `PORT` |
| `GROK_MCP_CWD` | 进程 cwd | 默认工作目录 |
| `GROK_MCP_HTTP_JSON` | 未设置 | 设为 `1` 时 HTTP 返回 JSON 而不是 SSE |
| `HOME` | 镜像里 `/root` | CLI 把登录态放在 `$HOME/.grok` |
| `GROK_HOME` | 镜像里 `/root/.grok` | 配置、凭证、会话的目录。容器里指挂载点，不是宿主机路径 |
| `XAI_API_KEY` | 不设置 | 仅在**不**使用挂载登录时传入非空 key。空字符串会被丢掉 |

Compose 额外认这些**宿主机**变量（不会原样进容器）：`GROK_HOME_HOST`（登录目录，优先）、`GROK_HOME`（旧的宿主机登录目录）、`GROK_WORKDIR`、`GROK_MCP_IMAGE_OWNER`、`GROK_MCP_TAG`、`GROK_MCP_HTTP_PORT`。

## 健康检查、超时、权限上限

**健康检查。** HTTP 模式：

```bash
curl -s http://127.0.0.1:8080/healthz
```

```json
{
  "ok": true,
  "transport": "streamable-http",
  "sse": true,
  "model": "grok-4.7",
  "effort": "high",
  "ceiling": "default",
  "timeoutMs": 600000,
  "grokHome": "/root/.grok",
  "authJson": true,
  "apiKey": false
}
```

`authJson: false` 且 `apiKey: false` 时，下一次 `grok_models` 会未登录。Compose 的 `grok-mcp-http` 用同一条 `/healthz` 做 healthcheck（10 秒间隔，启动宽限 5 秒）。

**超时。** 服务器等待 CLI 的时间是 `GROK_MCP_TIMEOUT_MS`（默认 10 分钟）。反重力、Cursor 还有自己的工具超时，要单独加大（反重力用 `timeoutSeconds: 600`）。两边取更小的那个。超时后本次工具调用返回 `timedOut: true`，进程会被杀掉，不会一直占着。

**权限上限。** `GROK_MCP_PERMISSION_CEILING` 是整次进程的帽。单次 `permission_mode` 只能更严或同级：

- `read-only` 只允许 `read-only`
- `default` 与 `auto-review` 同级，允许这两档和 `read-only`，不允许 `yolo`
- `yolo` 允许全部

`grok_review` 不看这个参数，永远 `--sandbox read-only --permission-mode dontAsk`。

## 本地运行（无 Docker）

要求 Node.js 22+，并且 `grok` 已在 `PATH` 上（或设置 `GROK_BINARY`）。本机登录过就不需要挂载；同样不要在环境里留一个空的 `XAI_API_KEY`。

```bash
curl -fsSL https://x.ai/cli/unified/install.sh | bash
grok login
cd grok-cli-mcp
npm ci
npm run build
npm test
node dist/index.js
```

Claude Desktop / Cursor 的 stdio 配置：

```json
{
  "mcpServers": {
    "grok": {
      "command": "node",
      "args": ["/absolute/path/grok-cli-mcp/dist/index.js"],
      "env": {
        "GROK_MCP_DEFAULT_MODEL": "grok-4.7",
        "GROK_MCP_DEFAULT_EFFORT": "high",
        "GROK_MCP_PERMISSION_CEILING": "default"
      }
    }
  }
}
```

HTTP：

```bash
GROK_MCP_TRANSPORT=http node dist/index.js
curl -s http://127.0.0.1:8080/healthz
```

## 镜像里的 CLI

镜像安装的是 **Grok Build 统一包**（`https://x.ai/cli/unified/install.sh`），和 TUI 里显示 `Grok 4.7 (high)` 的是同一个程序。

不要改回 `https://x.ai/cli/install.sh`。那是旧 CLI：就算 `grok.com` 已经登录，`grok models` 也只打印 `grok-4.6` 和 `grok-4.5`，列表里没有 `grok-4.7`。右下角的 `Grok 4.7` 是统一 CLI 当前会话选中的模型；`(high)` 是 effort，不是模型 id。`grok models` 里带星号的 “default” 是目录默认行，可以和 TUI 当前会话不是同一个（用 API key 时统一 CLI 仍可能把星号打在 `grok-4.6` 上，同时列出 `grok-4.7`）。本服务在没传 `model` 时仍然强制 `-m grok-4.7`。

安装脚本会把 `grok` 链到 `~/.grok/downloads/agent-host-*`（大约 310MB）。构建时把这一份拷到 `/usr/local/bin/grok`，然后删掉镜像里的 `/root/.grok`，避免同一文件打进镜像两次。运行时再把宿主机 `~/.grok` 挂到 `/root/.grok`，登录态和会话来自挂载，二进制用镜像里那份，这样也不会被挂载盖住。

要固定 CLI 版本，构建时传 `--build-arg GROK_CLI_VERSION=2.0.15`。

### 为什么 `docker pull` 每次都很大

Docker 本机存储已经是 overlayfs。它不会让仓库少传数据。少拉取靠的是**层摘要不变**：没改过的层本地已经有了，pull 就跳过。

以前每次发布都在没有缓存的 GitHub runner 上从头 `RUN curl | bash`，Grok 二进制那一层的摘要每次都变，于是 `docker pull` 把 node 基础镜像、apt、310MB 的 CLI 全部再下一次。

[`.github/workflows/main.yml`](.github/workflows/main.yml) 和 [`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml) 现在用 Buildx 的 `cache-from` / `cache-to: type=gha,mode=max`。CLI 安装那一层没改 Dockerfile 时会复用，之后的 pull 通常只下有变化的应用层（`dist/`、entrypoint）。第一次 pull、或者改了安装脚本 / `GROK_CLI_VERSION`，仍然要下那 310MB，这是 CLI 本体，不是 overlay 能消掉的。

## 测试

```bash
bash scripts/test.sh
```

脚本会：

1. `npm run typecheck` 与 `npm test`（命令拼接、默认模型、effort、session、权限上限、auto-review / always-approve、空 `XAI_API_KEY`、JSON 回退、stdio 与 HTTP）
2. 用编译后的 `dist/index.js` 打一次 mock CLI，确认 `-m grok-4.7`
3. 若本机有 Docker（发布 workflow 里 `REQUIRE_DOCKER=1`，没有就失败）：构建镜像、`grok --version`、容器内 mock 参数断言、容器内未登录 `grok_models`

没有 Docker 时本地脚本跳过第 3 步。GitHub Actions 不允许跳过。

## 发布

工作流：[`.github/workflows/main.yml`](.github/workflows/main.yml)

当前公开镜像是 [ghcr.io/ireseey/grok-cli-mcp](https://github.com/Ireseey/grok_cli_mcp/pkgs/container/grok-cli-mcp)，标签 `latest` 指向最新一次手动发布或 `v*` tag。

- pull request、推送到 `main` / `master`：只跑测试，不推镜像
- 打 `v*` tag，或手动 `workflow_dispatch`：测试成功后才构建并推送
- 镜像名是 `ghcr.io/<owner>/grok-cli-mcp`（owner 会转成小写）
- tag 推送：`latest`、`1.2.3`、`1.2`、`sha-<commit>`
- 手动触发：`latest` 和 `sha-<commit>`

仓库的 Actions 需要 `packages: write`（workflow 里已经声明）。

```bash
git tag v0.1.0
git push origin v0.1.0
```

## 开发布局

```text
src/index.ts      stdio（默认）或 --http / GROK_MCP_TRANSPORT=http
src/server.ts     MCP 工具
src/argv.ts       grok 参数拼接（无 shell）
src/config.ts     模型、effort、权限上限
src/runner.ts     spawn grok；丢掉空的 XAI_API_KEY
src/parse.ts      JSON / streaming-json / 纯文本
src/http.ts       /mcp 与 /healthz
Dockerfile
docker-entrypoint.sh
docker-compose.yml
scripts/test.sh
scripts/mock-grok.mjs
```
