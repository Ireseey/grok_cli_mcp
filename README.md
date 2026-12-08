# grok-cli-mcp

把官方 [Grok CLI](https://x.ai/docs/build/overview)（Grok Build）包成一个 MCP server，用 Docker 跑。

已发布镜像：

```bash
docker pull ghcr.io/ireseey/grok-cli-mcp:latest
```

未显式指定 `model` 的调用**一律**带上 `-m grok-4.7`。`effort` 映射到 `--effort`，会话映射到 `--continue` / `--resume` / `--session-id`。headless 调用形态：

```bash
grok --no-auto-update --no-alt-screen -p "<prompt>" -m grok-4.7 --effort high --output-format json
```

stdout 优先按 JSON 解析（`text`、`sessionId`、`type:error`）。解析失败时回退为纯文本。

## 先登录

容器自己不保存账号。两种方式任选一种，不要同时给一个空的 `XAI_API_KEY`（空值会盖掉 `~/.grok` 里的登录态）。

挂载本机已登录的 Grok CLI 目录：

```bash
# 宿主机先装一次 CLI 并登录，生成 ~/.grok
curl -fsSL https://x.ai/cli/install.sh | bash
grok
mkdir -p ~/.grok
```

或只传 API key，不挂载登录目录：

```bash
export XAI_API_KEY=xai-你的key
```

## 直接跑

stdio（给 Claude Desktop、Cursor、反重力当本地进程拉起）：

```bash
docker run --rm -i \
  -e GROK_MCP_DEFAULT_MODEL=grok-4.7 \
  -e GROK_MCP_DEFAULT_EFFORT=high \
  -e GROK_MCP_PERMISSION_CEILING=read-only \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -w /workspace \
  ghcr.io/ireseey/grok-cli-mcp:latest
```

要用 key 时再加 `-e XAI_API_KEY`。不要加 `-t`，MCP 的 stdio 不能是 TTY。

HTTP（Streamable HTTP，反重力也可以用 `serverUrl` 连）：

```bash
docker run -d --name grok-mcp \
  -p 127.0.0.1:8080:8080 \
  -e GROK_MCP_TRANSPORT=http \
  -e GROK_MCP_DEFAULT_MODEL=grok-4.7 \
  -e GROK_MCP_DEFAULT_EFFORT=high \
  -e GROK_MCP_PERMISSION_CEILING=read-only \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -w /workspace \
  ghcr.io/ireseey/grok-cli-mcp:latest

curl -s http://127.0.0.1:8080/healthz
# MCP: http://127.0.0.1:8080/mcp
```

`cwd` 参数是**容器内**路径。仓库挂到 `/workspace` 后，传 `cwd: "/workspace"` 或它的子目录，不要传宿主机路径。

本机用 compose 拉已发布镜像（不要用默认的 `local` 标签）：

```bash
GROK_MCP_IMAGE_OWNER=ireseey docker compose run --rm -i --no-build grok-mcp
GROK_MCP_IMAGE_OWNER=ireseey docker compose --profile http up --no-build grok-mcp-http
```

## 在反重力（Google Antigravity）里调用

反重力不在 MCP 商店里提供这个镜像，要自己写 `mcp_config.json`。App、IDE、CLI 读的是同一份结构。

| 范围 | 文件 |
| --- | --- |
| 所有项目 | `~/.gemini/config/mcp_config.json` |
| 仅当前工作区 | `<工作区>/.agents/mcp_config.json` |
| Windows | `%USERPROFILE%\.gemini\config\mcp_config.json` |

IDE：智能体侧边栏顶部 **…** → **MCP 服务器** → **管理 MCP 服务器** → **查看原始配置**。改完保存，重开一次反重力。MCP 列表里应出现 `grok`，以及 `grok_query`、`grok_continue`、`grok_resume`、`grok_models`、`grok_sessions`、`grok_review`。

推荐 stdio。把两个路径换成自己的家目录和仓库；登录用 `~/.grok` 时删掉 `XAI_API_KEY` 那两处。`high` 经常超过反重力默认的 180 秒工具超时，所以这里设成 600。

```json
{
  "mcpServers": {
    "grok": {
      "command": "docker",
      "args": [
        "run", "--rm", "-i",
        "-e", "GROK_MCP_DEFAULT_MODEL=grok-4.7",
        "-e", "GROK_MCP_DEFAULT_EFFORT=high",
        "-e", "GROK_MCP_PERMISSION_CEILING=read-only",
        "-e", "XAI_API_KEY",
        "-v", "/home/you/.grok:/root/.grok",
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

`-e XAI_API_KEY` 没有等号时，会把反重力注入给 `docker` 进程的同名环境变量再传进容器。key 不要写进会被提交的 `.agents/mcp_config.json`。

如果已经用上面的 `docker run -d` 起了 HTTP，反重力改连地址，不要再配 `command`：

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

对话里直接点名工具即可，例如：

- 「用 grok 的 `grok_query`，effort 用 high，审查这个仓库的认证流程。」
- 「用 `grok_review` 看当前 git diff。」评审始终是只读沙箱。
- 「用 `grok_resume`，session_id 用上一轮返回的 sessionId，继续改。」
- 「用 `grok_models` 列出当前账号可用的模型。」

未登录时 `grok_models` 不会把进程打崩，工具以错误返回 `You are not authenticated.`。

## 工具

| 工具 | 作用 |
| --- | --- |
| `grok_query` | 单轮提问。`prompt` 必填。可选 `model`、`effort`、`session_id`、`continue`、`new_session`、`cwd`、`output_format` |
| `grok_continue` | `--continue`，继续当前目录最近一次会话 |
| `grok_resume` | `--resume <session_id>` |
| `grok_models` | `grok models`。未登录时 CLI 仍会打印 fallback 列表，本服务把它标成错误 |
| `grok_sessions` | `grok sessions list` 或 `search`。可选 `query`、`limit`、`all`、`cwd` |
| `grok_review` | 对 git 工作区做结构化评审。**始终** `--sandbox read-only`，即使 ceiling 是 `yolo` |

会话语义跟 CLI 一致：

- 不传 `session_id` / `continue`：新会话，结果里的 `sessionId` 留给下次 `grok_resume`
- `session_id`：`--resume`（可以是 id 或标题）
- `continue: true`：`--continue`，不能和 `session_id` 一起用
- `new_session: true`：`--session-id <uuid>`，新建而不是恢复。不给 id 时由服务生成 UUID

`effort`：`low` | `medium` | `high` | `xhigh` | `max`。CLI 1.0.x 当前菜单是 `low|medium|high|xhigh`；`max` 会原样传给 `--effort`，旧版 CLI 会立刻返回错误 JSON，不会静默降级。

## 环境变量

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `GROK_MCP_DEFAULT_MODEL` | `grok-4.7` | 未传 `model` 时的 `-m`。非法值会回退到 `grok-4.7` |
| `GROK_MCP_DEFAULT_EFFORT` | `high` | 未传 `effort` 时的 `--effort` |
| `GROK_BINARY` | `grok`（镜像里是 `/usr/local/bin/grok`） | CLI 可执行文件 |
| `GROK_MCP_PERMISSION_CEILING` | `default` | `read-only` / `default` / `yolo` |
| `GROK_MCP_TRANSPORT` | `stdio` | `stdio` 或 `http` |
| `GROK_MCP_HOST` / `GROK_MCP_PORT` | `0.0.0.0` / `8080` | HTTP 监听地址 |
| `GROK_MCP_CWD` | 进程 cwd | 默认工作目录 |
| `GROK_MCP_TIMEOUT_MS` | `600000` | 单次 CLI 超时，超时后 SIGTERM |
| `GROK_MCP_HTTP_JSON` | 未设置 | 设为 `1` 时 HTTP 返回 JSON 而不是 SSE |
| `XAI_API_KEY` | 空 | 传给 CLI 的无头登录方式。也可以挂载 `~/.grok` |

权限上限：

- `default`：不额外加权限旗标，沿用 CLI / `~/.grok/config.toml`
- `read-only`：`--sandbox read-only --permission-mode dontAsk`，并允许 `Read` / `Grep` / `Glob`
- `yolo`：`--always-approve`（自动批准工具调用）

`read-only` 和 `grok_review` 依赖 Linux 上的 bubblewrap（`bwrap`）。镜像里已经安装。没有 `bwrap` 时 CLI 会拒绝启动沙箱，这是预期失败，不会静默放开。

`yolo` 会自动批准工具执行。只对可信仓库使用。

## 本地（无 Docker）

要求 Node.js 22+，并且 `grok` 已在 `PATH` 上（或设置 `GROK_BINARY`）。

```bash
curl -fsSL https://x.ai/cli/install.sh | bash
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

镜像在构建时用官方脚本安装 Grok CLI，再把实体二进制拷到 `/usr/local/bin/grok`。安装脚本会把 `/usr/local/bin/grok` 指到 `~/.grok/bin/grok`，构建时先拷到临时文件再覆盖，避免两者是同一文件。这样把宿主机 `~/.grok` 挂到 `/root/.grok` 时，不会把 CLI 本身盖掉。认证、会话（`~/.grok/sessions`）和 `config.toml` 都来自这个挂载。

## 测试

```bash
bash scripts/test.sh
```

脚本会：

1. `npm run typecheck` 与 `npm test`（命令拼接、默认模型、effort、session、权限上限、JSON 回退、stdio 与 HTTP）
2. 用编译后的 `dist/index.js` 打一次 mock CLI，确认 `-m grok-4.7`
3. 若本机有 Docker（发布 workflow 里 `REQUIRE_DOCKER=1`，没有就失败）：构建镜像、`grok --version`、容器内 mock 参数断言、容器内未登录 `grok_models`

没有 Docker 时本地脚本跳过第 3 步。GitHub Actions 不允许跳过。

## 发布到 GHCR

工作流：`.github/workflows/publish.yml`

当前公开镜像是 [ghcr.io/ireseey/grok-cli-mcp](https://github.com/Ireseey/grok_cli_mcp/pkgs/container/grok-cli-mcp)，标签 `latest` 指向最新一次手动发布。

- pull request、推送到 `main`/`master`：只跑测试，不推镜像
- 打 `v*` tag，或手动 `workflow_dispatch`：测试成功后才构建并推送
- 镜像名固定为 `ghcr.io/ireseey/grok-cli-mcp`（owner 会转成小写）
- tag 推送：`latest`、`1.2.3`、`1.2`、`sha-<commit>`
- 手动触发：`latest` 和 `sha-<commit>`

仓库的 Actions 需要 `packages: write`（workflow 里已经声明）。

```bash
git tag v0.1.0
git push origin v0.1.0
```

## 开发布局

```text
src/index.ts     stdio（默认）或 --http / GROK_MCP_TRANSPORT=http
src/server.ts    MCP 工具
src/argv.ts      grok 参数拼接（无 shell）
src/parse.ts     JSON / streaming-json / 纯文本
src/runner.ts    spawn grok
Dockerfile
docker-compose.yml
scripts/test.sh
scripts/mock-grok.mjs
```

参数通过 `spawn` 的 argv 传递，prompt 不会进 shell。
