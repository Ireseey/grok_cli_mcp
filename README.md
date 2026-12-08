# grok-cli-mcp

把本机的 [Grok CLI](https://docs.x.ai/build/overview)（Grok Build）包成 MCP。给 Claude、Cursor、反重力用。

没传 `model` 时固定 `-m grok-4.7`，没传 `effort` 时固定 `--effort high`。这就是 TUI 右下角的 **Grok 4.7 (high)**。

## 目录

- [启动](#启动)
- [登录](#登录)
- [这次登录和额度](#这次登录和额度)
- [未登录](#未登录)
- [和 CLI 的对应关系](#和-cli-的对应关系)
- [工具](#工具)
- [在反重力里怎么用](#在反重力里怎么用)
- [工作区](#工作区)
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
- 第二个 `-v` 是要让 Grok 读写的仓库。一个父目录里放多个项目时，见 [工作区](#工作区)。不用为每个项目改这条命令。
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

这不是没挂载，也不是空的 `XAI_API_KEY`。不要改现有的 `docker run`。用**容器里的**二进制登录。统一版成功后，会话在已挂载的 `auth.json` 顶层键 `cursor::session`（字段名是 `key` / `refresh_token`，不要把值打出来）。`$XDG_CONFIG_HOME/cursor/auth.json` 可以没有。

```bash
docker exec -it -e NO_OPEN_BROWSER=1 GrokMCP /usr/local/bin/grok --no-leader login --device-auth
docker exec GrokMCP /usr/local/bin/grok --no-leader whoami --format json
docker exec GrokMCP /usr/local/bin/grok --version
```

`whoami` 慢，通常不是 MCP。统一版二进制大约 310MB，冷启动要几秒，并且会刷新 Cursor 会话。如果要十几秒以上，多半是挂载进来的 `~/.grok/config.toml` 开了 `[cli] use_leader = true`，CLI 去连宿主机的 `~/.grok/leader.sock`。上面的 `--no-leader` 让它不要等那个 socket。现有镜像不用改 `docker run` 也能这么跑。新镜像会把 `GROK_LEADER_SOCKET` 设成 `/tmp/grok-mcp-leader.sock`，MCP 自己的调用也会带 `--no-leader`。

镜像设了 `NO_OPEN_BROWSER=1`。如果这只二进制没有 `--device-auth`，去掉它再跑，终端会打印链接，在宿主机浏览器打开。浏览器打开 `cursor.com`、页面上写 Cursor，都是统一版的正常登录（`surface=grok-build`、`unified_login=1`）。终端打印 `Signed in`，并且 `whoami` 里 `isAuthenticated` 为 `true`，才算登录成功。MCP 下一次调用就用这份凭证，不用重建容器。

不要在 Grok 的对话框里执行 `whoami`。那是 Linux 用户名，不是 Grok 账号。

只用 API key、不挂目录时才传非空的 `-e XAI_API_KEY=xai-...`。两种方式不要混着传一个空 key。

## 这次登录和额度

上一节的 `grok login --device-auth` 登的是 **Cursor / Grok Build 账号**。容器里的 `grok` 和这个 MCP 用同一份。

| 问题 | 结论 |
| --- | --- |
| 和容器里的 `grok` 一样吗 | 一样。MCP 每次工具调用就是无头跑 `/usr/local/bin/grok`。模型、effort、权限、沙箱、会话 id 都是同一套旗标。 |
| 和宿主机 `grok 1.0.106` 一样吗 | 不一样。宿主机那只公开版没有 `[unified]`。它的 `grok login` 写进 `auth.json` 的 OIDC 槽，统一版 `whoami` 不认。 |
| 工作方式和 TUI 一致吗 | 同一套 harness：Grok Build 2，底下是 Cursor 的 agent，不是旧的 1.x 提示词 CLI。MCP 没有对话框，一次工具调用是一轮 `-p`。当前容器上限是 `read-only`，Grok 不能改文件；方案由它出，改文件由反重力做。 |
| 买了 Grok Pro，CLI 和 Cursor 额度独立吗 | 不按「CLI / 编辑器」拆成两份。看下面的套餐，不要按商品名猜。 |

官方额度（2026-12，以文档为准）：

- **The X Subscription**（Free、Plus、Premium、Super、Ultra）：每周一个池，[Grok Build、Grok Bot、Grok 应用共用](https://docs.grok.com/x-subscription/usage-limits)，不按产品拆开。`grok-4.7` 这类自家模型走这个池。Claude、GPT 等第三方模型不在池子里，从预付费里按 API 价扣。用量在 [grok.com/dashboard](https://grok.com/dashboard) 的 Usage。
- **旧的 Cursor 套餐**（Pro、Pro+、Ultra 等）：按月两个池，自家模型（Grok 4.7 / 4.6 / 4.5、Composer）和第三方模型分开。这次 device-auth 登的是 Cursor 账号，容器里的 CLI 和 Cursor 里的 Agent **共用**这个账号的自家模型池，不是再给 CLI 单独一份。它也不会自动去扣 grok.com 上另一份 SuperGrok 聊天额度，除非这个账号已经并进 The X Subscription。
- 单独的 SuperGrok 只是给关联的 Cursor 账号发 Grok Bot 额度，不取消、也不替换 Cursor Pro。两份订阅都在、又还没合并时，账单各算各的。

没有一份和 Cursor 完全无关、就叫 “Grok Pro” 的现行 CLI 套餐。这次登录花的是这个 Cursor / Grok Build 账号的用量。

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
grok-cli-mcp: HOME=/root GROK_HOME=/root/.grok auth.json=yes cursorAuth=session XDG_CONFIG_HOME=/root/.grok/xdg XAI_API_KEY=unset bwrapNamespaces=0 leaderSocket=/tmp/grok-mcp-leader.sock
```

`cursorAuth` 有三个值：

| 值 | 含义 |
| --- | --- |
| `session` | `auth.json` 里有顶层键 `cursor::session`。这是统一版登录。`whoami` 的 `isAuthenticated: true` 对得上。旧镜像只查 `xdg/cursor/auth.json`，所以同样这份文件会打印 `cursorAuth=no`，那不代表没登录 |
| `file` | 没有 `cursor::session`，但 `xdg/cursor/auth.json`（或 `~/.config/cursor`、`~/.cursor`）存在 |
| `no` | 上面都没有 |

`auth.json=yes` 同时 `cursorAuth=no`，并且容器 `whoami` 仍是 `hasAccessToken: false`，才是公开版登录过、统一版还不认。`whoami` 已经是 `isAuthenticated: true` 时，以 `whoami` 为准。

不经过 MCP，直接看 CLI（加上 `--no-leader`，避免卡在宿主机的 leader socket）：

```bash
docker exec GrokMCP /usr/local/bin/grok --no-leader whoami --format json
docker exec GrokMCP /usr/local/bin/grok --version
docker exec GrokMCP /usr/local/bin/grok --no-leader models
```

容器里这一行必须带 `[unified]`。宿主机 `grok --version` 可以是不带这个标记的 `1.0.106`，那只说明宿主机的登录不能给容器用。

## 和 CLI 的对应关系

名字和 `grok --help` 一致。调用工具时，参数说明和返回里的 `hint` 会再列一遍。不能超过 `GROK_MCP_PERMISSION_CEILING`。

| 传入 | 实际旗标 |
| --- | --- |
| `model` 省略 | `-m grok-4.7` |
| `effort` | `--effort`：`none` `minimal` `low` `medium` `high` `xhigh` `max`。默认 `high` |
| `permission_mode: default` | 不追加，沿用 `~/.grok/config.toml`。上限是 `read-only` 时这个值会被拒绝 |
| `acceptEdits` | `--permission-mode acceptEdits` |
| `auto`（别名 `auto-review`） | `--permission-mode auto` |
| `dontAsk` | `--permission-mode dontAsk` |
| `bypassPermissions` | `--permission-mode bypassPermissions` |
| `plan` | `--permission-mode plan` |
| `always-approve`（别名 `yolo`）或 `always_approve: true` | `--always-approve` |
| `read-only` | 能建 namespace 时：`--sandbox read-only` 加 `--permission-mode dontAsk`。不能建时见下一节，不传 `--sandbox` |
| `sandbox` | `strict` / `read-only` / `workspace` / `enabled` / `disabled`。namespace 不可用时这些 `--sandbox` 会被略过 |
| `no_plan: true` | `--no-plan`。不能和 `plan` 一起用 |
| `output_format` | `plain` `json` `streaming-json` `streaming-messages-json` `stream-json` |

`grok_review` 固定 `--permission-mode dontAsk`。能建 namespace 时再加 `--sandbox read-only`。镜像里已经装了 `bwrap`，但默认 Docker 仍可能不让它建 namespace。

## 只读和 bwrap

`permission_mode: read-only`（以及上限本身是 `read-only` 时不传模式）会让 Grok 跑 `--sandbox read-only`。Linux 上这个沙箱用 `bwrap` 新建 user/mount namespace。默认的 `docker run` **没有** `--privileged`，也没有 `SYS_ADMIN`，于是 CLI 直接退出：

```text
bwrap: Creating new namespace failed: Operation not permitted
```

这不是登录问题，也不是挂载错了。不要为了这个去改现有的 `-v` / `-e`，也不要加空的 `XAI_API_KEY`。

去掉 `-e GROK_MCP_PERMISSION_CEILING=read-only` **不会**让失败消失：调用方仍然传 `permission_mode: read-only` 时，旧镜像还是会加 `--sandbox read-only`。上限变松只是允许更松的模式，没有关掉沙箱。

新镜像在启动时探测一次。探测失败（日志 `bwrapNamespaces=0`）时：

- 不再传 `--sandbox`
- 仍然传 `--permission-mode dontAsk`，以及 `Read` / `Grep` / `Glob`（review 另加只读的 `git diff` / `status` / `log`）
- 返回里 `sandboxEnforced` 为 `false`，并带 `sandboxNote`
- 权限上限没有放宽。`always-approve` 在 `read-only` 上限下照样被拒绝

内存占用可以让它读 `/proc/meminfo`。不要为了绕过 bwrap 把模式改成 `yolo`。

只有确实需要 OS 级沙箱时，才在**原命令之外**追加（不要删已有的挂载和环境变量）：

```bash
--cap-add SYS_ADMIN --security-opt apparmor=unconfined
```

然后可以加 `-e GROK_MCP_BWRAP_NAMESPACES=1`。要在探测失败时直接拒绝而不是跳过 `--sandbox`，再加 `-e GROK_MCP_REQUIRE_BWRAP=1`。

重建容器之后，如果对话里说「没有接入 grok MCP」，看 `docker logs`。有 `http ready` 就是进程在，客户端要重新连 `http://127.0.0.1:8080/mcp`。那不是服务器把工具卸掉了。

右下角的 **Grok 4.7** 是模型 id `grok-4.7`，**(high)** 是 effort。`grok models` 里带星号的 default 可以是另一个 id，本服务没传 `model` 时仍然用 `grok-4.7`。

当前这只容器的上限是 `read-only`。不传 `permission_mode` 就是只读。`default`、`acceptEdits`、`auto`、`dontAsk`、`bypassPermissions`、`plan`、`always-approve` 都比上限松，会直接报错，不会悄悄放宽。`sandbox` 只能是 `strict` 或 `read-only`；`workspace`、`enabled`、`disabled` 同样被拒。想让 Grok 自己改文件，要另外把上限调高并重建容器，这份说明不改现有的 `docker run`。

## 工具

在对话里直接点名工具即可。对反重力怎么说，见下一节。

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `grok_query` | 单轮提问。不传 `session_id` 开新会话 | `prompt`，以及上表里的可选参数，`session_id`，`continue`，`new_session`，`cwd` |
| `grok_continue` | 继续**这个 `cwd`**里最近一次会话（`--continue`） | `prompt` 及上表。要带和上一轮相同的 `cwd` |
| `grok_resume` | `--resume` | `session_id`，`prompt` 及上表 |
| `grok_models` | `grok models`。未登录会报错，并带 `authFile` | 无 |
| `grok_sessions` | 列出会话或搜索 | `query`，`limit`，`all`，`cwd` |
| `grok_review` | 只读审查这个 `cwd` 的 git diff | `focus`，`model`，`effort`，`cwd` |

`session_id` 用上一次 `grok_query` 返回的 `sessionId`。`continue` 不能和 `session_id` 一起用。追问优先用 `grok_resume` 加上一轮的 `sessionId`：`grok_continue` 续的是该目录最近一次，不一定是你刚才那一轮。

超时默认 600 秒（`GROK_MCP_TIMEOUT_MS`）。effort 为 `high` 时，客户端超时请设到 600 秒以上。反重力单次工具默认大约 180 秒，`high` 以上容易被提前拒断。

## 在反重力里怎么用

反重力连上这个 MCP 之后，直接用自然语言点名工具和参数。下面的说法可以原样说。当前容器上限是只读：别要求 `auto`、`yolo`、`acceptEdits`，那些调用会失败。

六个工具：

1. `grok_query`：一次无头对话。适合单次提问、读代码、出方案、开新会话。
2. `grok_continue`：继续当前 `cwd` 下最近一次会话。
3. `grok_resume`：用上一次返回的 `sessionId` 恢复指定会话。
4. `grok_review`：审查这个 `cwd` 的 git diff。固定 `--sandbox read-only` 和 `--permission-mode dontAsk`，即使上限更松也不改文件。
5. `grok_sessions`：看这个 `cwd` 的历史会话。`all: true` 才列全部目录。
6. `grok_models`：检查登录和 CLI 认识的模型列表。星号默认模型可以不是 `grok-4.7`。MCP 没传 `model` 时仍然强制 `-m grok-4.7`、`--effort high`。

可以在话里指定的参数：

| 参数 | 怎么说 |
| --- | --- |
| `model` | 默认 `grok-4.7`。要换才写，例如 `grok-4.6`。 |
| `effort` | `none` `minimal` `low` `medium` `high`（默认）`xhigh` `max`。架构和难查的 bug 可以要求 `xhigh` 或 `max`。这不受只读上限限制。 |
| `permission_mode` | 这只容器只要不传，或明确写 `read-only`。更松的名字（`default`、`acceptEdits`、`auto` / `auto-review`、`dontAsk`、`bypassPermissions`、`plan`、`always-approve` / `yolo`）CLI 认，但会被上限拒绝。 |
| `sandbox` | 这只容器只能 `strict` 或 `read-only`。 |
| `cwd` | 容器内路径，通常是 `/workspace/项目名`。不要写宿主机路径，也不要写反重力窗口里显示的路径。见 [工作区](#工作区)。 |
| `no_plan` | `true` 时加 `--no-plan`。不要和 `permission_mode: plan` 同时用。上限是 `read-only` 时，`plan` 本身也会被拒绝。 |

场景 A，代码审查：

> 用 grok_review 审查当前项目的代码改动，cwd 用 /workspace/项目名，重点看并发和性能。

`grok_review` 只读。这个目录必须是 git 仓库，它看的是这里的 `git diff`，不是反重力自己的改动列表。

场景 B，只读分析：

> 用 grok_query，cwd 是 /workspace/xxx，effort 用 xhigh，permission_mode 用 read-only，分析这里的内存泄漏原因。把返回的 sessionId 留下。

场景 C，接着问：

> 用 grok_resume，session_id 用上一轮的 sessionId，cwd 仍然是 /workspace/xxx，针对第 2 点给出具体重构，只说不要改文件。

场景 D，Grok 出方案，反重力改代码：

> 先用 grok_query，cwd 是 /workspace/xxx，只读，让它设计这个模块的重构方案。方案确认后，你再按方案改文件并跑测试。

这是当前只读上限下的正常分工：Grok 做第二意见，反重力落地。

## 工作区

不是所有文件都算一个工作区。一条挂载是一个父目录，里面每个子目录是一个项目。不传 `cwd` 时，Grok 的工作目录是容器的 `-w`，也就是 `/workspace`，它能读到父目录下的每一个项目。要隔开，每次调用都带 `cwd`。

现有挂载不用改：

```text
-v "/home/iresee/Partition/Docker/GrokMCP:/workspace"
-w /workspace
```

| 宿主机 | 容器里的 `cwd` | 是什么 |
| --- | --- | --- |
| `/home/iresee/Partition/Docker/GrokMCP` | `/workspace` | 默认。不传 `cwd` 时 Grok 看到整个父目录 |
| `.../GrokMCP/app-a` | `/workspace/app-a` | 一个项目 |
| `.../GrokMCP/app-b` | `/workspace/app-b` | 另一个项目，会话不跟 app-a 混 |

这样建项目即可，不用新的 `docker run`：

```bash
mkdir -p "/home/iresee/Partition/Docker/GrokMCP/app-a"
cd "/home/iresee/Partition/Docker/GrokMCP/app-a"
git init
```

然后在反重力里**打开 `app-a` 这个子目录**当工作区，不要打开父目录。对它说的 `cwd` 写 `/workspace/app-a`。

反重力的工作区和容器的 `cwd` 不会自动对上。反重力只知道你打开的宿主机文件夹；Grok 只看得到挂进容器的那一截。对应关系只有一条：反重力打开的目录，必须是挂载目录下的子目录，再把宿主机路径换成 `/workspace/` 后面的相对路径。

例如反重力打开的是 `/home/iresee/Partition/Docker/GrokMCP/app-a`，就说：

> 这个反重力工作区对应容器路径 /workspace/app-a。以后每次 grok_query、grok_resume、grok_review、grok_sessions 都用这个 cwd。

注意：

- 会话按目录分开。`app-a` 的追问如果漏了 `cwd`，`grok_continue` 会去续 `/workspace` 根上的会话。
- `grok_review` 要求该 `cwd` 本身是 git 仓库。父目录不是仓库时，不要对 `/workspace` 做审查。
- 只读上限仍然能**读**到同一挂载里的其他项目。不要把不该该项目看的秘密放在这个父目录里。
- 反重力的项目如果在挂载之外（例如 `~/code/foo`），这只容器看不见。把项目放进 `GrokMCP/` 下面，或者在这个目录里建一个**目标也在这次挂载之内**的链接。指向挂载外的软链接，在容器里是断的。另加一条 `-v` 才能看到外面的路径，那会改 `docker run`，这里不改。

## 反重力

不在商店里，自己写配置。全局：`~/.gemini/config/mcp_config.json`。只给当前仓库：`<仓库>/.agents/mcp_config.json`。

容器已经在跑、端口是 `127.0.0.1:8080` 时，用 HTTP，不要再 `docker run` 一次：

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

`serverUrl` 是反重力的 Streamable HTTP 字段（`url` 也能用，不要写 `httpUrl`）。端点必须是这台机器上的 `127.0.0.1`，因为现有发布只绑了本机。全局配置会让每个反重力工作区都连同一只容器；项目之间靠 `cwd` 分开，不靠再起容器。

不想长驻容器、只给当前目录用 stdio 时：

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

这里不要写 `XAI_API_KEY`。保存后重开一次。在 **Additional Options (…) > MCP Servers** 里应该看到 `grok` 和上面六个工具。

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
| `XDG_CONFIG_HOME` | `/root/.grok/xdg` | 部分构建仍会把 Cursor 文件写到这里，所以放在已挂载的 `~/.grok` 里。统一版当前会话在 `auth.json` 的 `cursor::session` |
| `GROK_LEADER_SOCKET` | `/tmp/grok-mcp-leader.sock` | 不要连挂载进来的宿主机 `~/.grok/leader.sock`。`docker exec` 继承镜像里的这个值 |
| `GROK_MCP_BWRAP_NAMESPACES` | 启动时探测 | `0` 时只读不传 `--sandbox`。不要为了它改 `docker run`，entrypoint 自己会设 |
| `GROK_MCP_REQUIRE_BWRAP` | 不设置 | `1` 时 namespace 不可用就直接拒绝，而不是跳过 `--sandbox` |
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
