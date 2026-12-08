# grok-cli-mcp

把官方 [Grok CLI](https://x.ai/docs/build/overview)（Grok Build）包成一个 MCP server，用 Docker 跑。

未显式指定 `model` 的调用**一律**带上 `-m grok-4.7`。`effort` 映射到 `--effort`，会话映射到 `--continue` / `--resume` / `--session-id`。headless 调用形态：

```bash
grok --no-auto-update --no-alt-screen -p "<prompt>" -m grok-4.7 --effort high --output-format json
```

stdout 优先按 JSON 解析（`text`、`sessionId`、`type:error`）。解析失败时回退为纯文本。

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

Claude Desktop / Cursor 一类的 stdio MCP 配置：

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

HTTP（Streamable HTTP，GET `/mcp` 为 SSE）：

```bash
GROK_MCP_TRANSPORT=http node dist/index.js
curl -s http://127.0.0.1:8080/healthz
```

## Docker

镜像在构建时用官方脚本安装最新 Grok CLI，再把实体二进制拷到 `/usr/local/bin/grok`。这样把宿主机 `~/.grok` 挂到 `/root/.grok` 时，不会把 CLI 本身盖掉。认证、会话（`~/.grok/sessions`）和 `config.toml` 都来自这个挂载。

```bash
mkdir -p ~/.grok
export GROK_MCP_IMAGE_OWNER=your-github-user   # 用本地 build 时可忽略
docker compose build
docker compose run --rm -i \
  -e XAI_API_KEY \
  grok-mcp
```

等价的 `docker run`（stdio MCP）：

```bash
docker run --rm -i \
  -e GROK_MCP_DEFAULT_MODEL=grok-4.7 \
  -e GROK_MCP_DEFAULT_EFFORT=high \
  -e GROK_MCP_PERMISSION_CEILING=default \
  -e XAI_API_KEY \
  -v "$HOME/.grok:/root/.grok" \
  -v "$PWD:/workspace" \
  -w /workspace \
  ghcr.io/<owner>/grok-cli-mcp:latest
```

MCP 客户端示例：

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
        "ghcr.io/<owner>/grok-cli-mcp:latest"
      ]
    }
  }
}
```

`cwd` 参数是**容器内**路径。把仓库挂到 `/workspace` 后，传 `cwd: "/workspace"` 或子目录。不要传宿主机路径。

HTTP profile：

```bash
docker compose --profile http up grok-mcp-http
# Streamable HTTP: http://127.0.0.1:8080/mcp
# 健康检查:       http://127.0.0.1:8080/healthz
```

未登录时 `grok_models` 不会把进程打崩。CLI 会在 stdout 写 `You are not authenticated.` 并给出内置 fallback 模型列表；MCP 工具以 `isError: true` 返回这段文本。查询类工具则会带回 CLI 的非零退出码和 stderr/JSON 错误。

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

- pull request、推送到 `main`/`master`：只跑测试，不推镜像
- 打 `v*` tag，或手动 `workflow_dispatch`：测试成功后才构建并推送
- 镜像：`ghcr.io/<owner>/grok-cli-mcp`
- tag 推送：`latest`、`1.2.3`、`1.2`、`sha-<commit>`
- 手动触发：`latest` 和 `sha-<commit>`

`<owner>` 会转成小写。仓库的 Actions 需要 `packages: write`（workflow 里已经声明）。第一次推送后，到 GitHub 包设置里把 package 设为 public，否则别人拉不到。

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
