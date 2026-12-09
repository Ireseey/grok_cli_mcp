# grok-cli-mcp

把终端里的 [Grok CLI](https://docs.grok.com/build/overview)（Grok Build TUI，`grok` 命令）包成 MCP。给反重力、Claude 或其他 MCP 客户端用。

这不是 Grok Build 桌面编辑器（Agents Window，原 Cursor）。两套分开安装，可以同时留着，需要哪个用哪个。这只镜像只跑终端二进制，不下载、也不启动桌面编辑器。

没传 `model` 时固定 `-m grok-4.7`、`--effort high`。登录进 grok.com 之后，稳定版 `grok-legacy models` 的默认 id 就是 `grok-4.7`，另外还有 `grok-4.7-build-fast`、`grok-4.6`、`grok-4.5`。容器里不带后缀的 `grok models` 是统一版，不要拿它的 `default` 判断这条。不要再把 `grok-4.7` 改成 `grok-4.6`。

## 目录

- [启动](#启动)
- [登录](#登录)
- [这次登录和额度](#这次登录和额度)
- [SuperGrok 兼容](#supergrok-兼容)
- [OpenAI 兼容](#openai-兼容)
- [未登录](#未登录)
- [和 CLI 的对应关系](#和-cli-的对应关系)
- [effort 是怎么传的](#effort-是怎么传的)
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
- `-e GROK_MCP_PERMISSION_CEILING=read-only` **可以删**。删掉之后用镜像默认 `default`：不强制 `--sandbox read-only`，也允许更松的 `permission_mode`。留着它，是为了让 Grok 不能改文件；默认 Docker 里 `bwrap` 建不了 namespace，只读调用会失败或（新镜像）退化成工具许可。见 [只读和 bwrap](#只读和-bwrap)。挂载不用为了删这一行而改。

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

镜像里的 CLI 是终端统一版 Grok Build TUI（`grok --version` 带 `[unified]`，例如 `grok 2.0.15 (…, public 1.0.106) [unified]`）。安装脚本是 `https://x.ai/cli/unified/install.sh`。桌面编辑器是另一份安装包，不在这个镜像里。

宿主机 PATH 上的 `grok` 经常仍是公开版 `1.0.106`，**没有** `[unified]`。那只二进制：

- 不认识 `whoami`。`grok whoami --format json` 会报 `unexpected argument '--format'`，Usage 是 `grok --reasoning-effort <EFFORT> <PROMPT>...`。
- `grok login` 成功也只是把 OIDC 写进 `~/.grok/auth.json` 的 `https://auth.x.ai::…` 槽（字段名是 `key` / `refresh_token`）。

容器里的统一版 `whoami` 只看 `accessToken` / `refreshToken`。公开版写进 `https://auth.x.ai::` 的 OIDC，它不认。所以上面那份 `auth.json` 挂进去之后，它仍然打印：

```json
{"status":"unauthenticated","isAuthenticated":false,"hasAccessToken":false,"hasRefreshToken":false,"message":"Not logged in"}
```

这不是没挂载，也不是空的 `XAI_API_KEY`。不要改现有的 `docker run`。用**容器里的**终端二进制登录。统一版成功后，会话在已挂载的 `auth.json` 顶层键 `cursor::session`（字段名是 `key` / `refresh_token`，不要把值打出来）。这个键名是终端 CLI 的凭证格式，不表示装了桌面编辑器。`$XDG_CONFIG_HOME/cursor/auth.json` 可以没有。登录菜单里的 **Sign in with Grok** 只选择用哪个身份认证，不会把用量改记到 grok.com 的 SuperGrok。见下一节。

```bash
docker exec -it -e NO_OPEN_BROWSER=1 GrokMCP /usr/local/bin/grok --no-leader login --device-auth
docker exec GrokMCP /usr/local/bin/grok --no-leader whoami --format json
docker exec GrokMCP /usr/local/bin/grok --version
```

`whoami` 慢，通常不是 MCP。统一版二进制大约 310MB，冷启动要几秒，并且会刷新终端 CLI 的会话。如果要十几秒以上，多半是挂载进来的 `~/.grok/config.toml` 开了 `[cli] use_leader = true`，CLI 去连宿主机的 `~/.grok/leader.sock`。上面的 `--no-leader` 让它不要等那个 socket。现有镜像不用改 `docker run` 也能这么跑。新镜像会把 `GROK_LEADER_SOCKET` 设成 `/tmp/grok-mcp-leader.sock`，MCP 自己的调用也会带 `--no-leader`。

镜像设了 `NO_OPEN_BROWSER=1`。如果这只二进制没有 `--device-auth`，去掉它再跑，终端会打印链接，在宿主机浏览器打开。登录页可能仍写着 Cursor 或打开 `cursor.com`，那是终端统一版的登录页（`surface=grok-build`、`unified_login=1`），不是去安装桌面编辑器。终端打印 `Signed in`，并且 `whoami` 里 `isAuthenticated` 为 `true`，才算登录成功。MCP 下一次调用就用这份凭证，不用重建容器。用量记在哪一份订阅，不由这个菜单决定。

不要在 Grok 的对话框里执行 `whoami`。那是 Linux 用户名，不是 Grok 账号。

只用 API key、不挂目录时才传非空的 `-e XAI_API_KEY=xai-...`。两种方式不要混着传一个空 key。

## 这次登录和额度

上一节登的是**终端** Grok CLI / Grok Build TUI。容器里的 `grok` 和这个 MCP 用同一份。桌面编辑器可以另外装，这只容器不用它。

| 问题 | 结论 |
| --- | --- |
| 这是桌面编辑器吗 | 不是。镜像只有 `https://x.ai/cli/unified/install.sh` 装上的 `grok`。桌面编辑器（Agents Window，原 Cursor）是另一份安装，官方也写明两套可以同时用在同一批项目上。 |
| 和容器里的 `grok` 一样吗 | 一样。MCP 每次工具调用就是无头跑 `/usr/local/bin/grok`。模型、effort、权限、沙箱、会话 id 都是同一套旗标。 |
| 和宿主机 `grok 1.0.106` 一样吗 | 不一样。宿主机那只公开版没有 `[unified]`。它的 `grok login` 写进 `auth.json` 的 OIDC 槽，统一版 `whoami` 不认。 |
| 工作方式和 TUI 一致吗 | 就是这只 TUI 的无头模式。底下的 agent harness 沿用了原 Cursor 的运行时，所以凭证键名叫 `cursor::session`。MCP 没有对话框，一次工具调用是一轮 `-p`。示例命令写了 `read-only` 时，Grok 不能改文件。删掉那一行后上限是镜像默认 `default`，它可以改 `/workspace`。 |

额度以你这次实测为准，不要靠登录菜单猜测。

选 **Sign in with Grok** 之后，终端 CLI 的用量仍出现在 [cursor.com/dashboard](https://cursor.com/dashboard) 的 included usage，不出现在 grok.com 的 SuperGrok。官方写明：[登录只做认证，不会关联账号、不会合并、也不会改套餐](https://docs.grok.com/x-subscription/sign-in)。账单只有在 [cursor.com/unify](https://cursor.com/unify) 或 [accounts.x.ai/unify](https://accounts.x.ai/unify) 看完方案和付款并结完账之后才会变。dashboard 上那条 “Cursor, Grok Bot, Grok, and X together in one plan” 的 **Get started** 就是这一步。没做完之前，两笔账是分开的。

| 你看到的 | 含义 |
| --- | --- |
| cursor.com included usage，按月重置，旁边是 Upgrade to Premium，上面还有 Get started | 这是 CLI 正在扣的那份。免费档没有可选 effort，所以 CLI 会说 Grok 4.7 has no effort levels |
| grok.com 账户计划是 SuperGrok，X 账户仍是「连接」 | 这是 Chat、Imagine、Voice 的周池。[FAQ 里的 Build](https://docs.grok.com/grok/faq) 是 grok.com 自己的产品分项，不是这只统一版 CLI。X 账户没连上，也不等于 CLI 会去扣 SuperGrok |
| 把 SuperGrok link 到 Cursor | 文档写的是给 **Grok Bot** 发额度，不把 Cursor 免费档换成 SuperGrok，也不让这只 CLI 改扣 grok.com |

所以现在 **统一版 Grok CLI 和 grok.com 的 SuperGrok 不共用**。再选 Sign in with Grok、把 SuperGrok 链到 Grok Bot、或加 `XAI_API_KEY`，都不会让 `/usr/local/bin/grok` 去扣 SuperGrok。

「`grok` 现在就是 Grok Build TUI，所以把 1.0.106 升上去就能共用 SuperGrok」不成立。核对过的是这四条，不是安装脚本的名字：

| 来源 | 实际说的 |
| --- | --- |
| [grok.com FAQ](https://docs.grok.com/grok/faq) | 周池是 **这份 Grok 订阅自己的**。Chat、图像和视频、Voice、Build、API 拆在同一条百分比上。这里的 Build 是 grok.com 里取代 Grok Studio 的产品项。`https://auth.x.ai::` 扣的就是这一池 |
| [新 CLI](https://docs.grok.com/build/whats-new) | 终端界面还是 Grok 的，底下换成 Cursor 的 agent harness。`grok update --channel unified` 只把 1.0.106 换成版本号以 `2.` 开头的那只。设置、会话和登录文件留在磁盘上。全文没有说计量会改到 SuperGrok。团队版还要求管理员先 unify，说明换通道本身不合并套餐 |
| [登录](https://docs.grok.com/x-subscription/sign-in) | 只认证。不关联、不合并、不换套餐、不取消订阅 |
| [合并账号](https://docs.grok.com/x-subscription/unify-accounts) | 要一笔账，得在 cursor.com/unify 或 accounts.x.ai/unify 结完账。结完后旧的 Grok（含 SuperGrok）和旧的 Cursor 订阅会被取消，而且不能撤销。镜像不做这一步 |
| [Link SuperGrok](https://grok.com/help/grok-bot/supergrok) | 给的是 Grok Bot 额度。原文：linking is a usage grant, not a Grok Build plan。不让终端 CLI 改扣 SuperGrok |

镜像里 TUI 已经是 `/usr/local/bin/grok`，默认不动。`/usr/local/bin/grok-legacy` 留着，是因为只有它把登录写进 `https://auth.x.ai::` 并扣 SuperGrok 周池。对它跑 `grok update --channel unified` 会换成 TUI。文件还在，但 TUI 的 `whoami` 认的是 `cursor::session` 里的 accessToken，不把这个槽的 `key` 当成自己的会话，用量仍在 cursor.com 的 included usage。这和共用 SuperGrok 相反。

## SuperGrok 兼容

镜像里 TUI 已经是 `/usr/local/bin/grok`，默认不动，仍然记 cursor.com。`/usr/local/bin/grok-legacy` 是 `https://x.ai/cli/install.sh` 的 stable，当前 `1.0.106`，没有 `[unified]`。只有这只把登录写进 `https://auth.x.ai::`，用量走 grok.com 的 SuperGrok 周池。对它跑 `grok update --channel unified` 会换成 TUI，不把周池交给新二进制。

在现有 `docker run` **只加一行**，挂载和原来的 `-e` 都不用改：

```bash
-e GROK_MCP_CLI=legacy
```

### 稳定版登录

已经验证：容器里 `grok-legacy login --device-auth` 会在 `https://auth.x.ai/oauth2/device/code` 上 `Connect: operation timed out`。宿主机同一只 `grok 1.0.106` 能打出 device code。不要在容器里再登，也不要改成 `/usr/local/bin/grok`。

`GROK_HOME` 必须是 `-v` 左边那个目录。没设的话写进 `~/.grok`，容器挂的不是这份。容器若用 root 写过这个目录，宿主机再写会 `Failed to save credentials: Permission denied (os error 13)`。先改所有者，不要改 `docker run`，也不要 chmod 777：

```bash
sudo chown -R "$(id -u):$(id -g)" "/home/iresee/Partition/Docker/GrokMCP/Grok/.grok"
grok -v
GROK_HOME="/home/iresee/Partition/Docker/GrokMCP/Grok/.grok" \
  NO_OPEN_BROWSER=1 \
  grok --leader-socket /tmp/grok-host-login.sock login
```

`grok -v` 必须是 `1.0.106`，不能带 `[unified]`。浏览器打开终端印出的 device 链接。不要把验证码发给别人。不要 `grok update --channel unified`。

登录成功只看槽，不要把 key 打出来：

```bash
python3 -c 'import json; p="/home/iresee/Partition/Docker/GrokMCP/Grok/.grok/auth.json"; d=json.load(open(p));
[print(k, "has_key", isinstance(v, dict) and bool(str(v.get("key") or "").strip())) for k,v in d.items() if str(k).startswith("https://auth.x.ai::")]'
```

`has_key True` 就是 SuperGrok 那一槽。容器读的是同一份 `/root/.grok/auth.json`。

这只是终端 CLI，不是 `api.x.ai`。`/ui` 和 `/v1/chat/completions` 都是把消息交给 `grok-legacy -p`。页面上发一句有回复，就说明这条 CLI 通路是通的。账和直接调 Grok API 不是同一份。

`grok usage --json` 在 1.0.106 上固定打印 `can't show your plan's usage here yet`，不读账号。不能用它判断通不通。页面不再调用它。

登录后的稳定版列表用 `grok-legacy models`（宿主机 `grok 1.0.106` 的 `grok models` 也是这份）。能传给 `-m` 的 id 默认就是 `grok-4.7`，不是显示名换算出来的：

```text
You are logged in with grok.com.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
  - grok-4.7-build-fast
  - grok-4.6
  - grok-4.5
```

之前报 `Couldn't set model 'grok-4.7': unknown model id`，是那次进程还没用这份 grok.com 目录，冻在二进制自带的 `grok-4.6` / `grok-4.5` 上。登录之后不要再改成 `grok-4.6`。没写 `model` 时 `-m` 就是 `grok-4.7`。`(high)` 仍是 `--effort high`。

会话文件里对得上的是 `summary.json` 的 `current_model_id`、`updates.jsonl` 的 `modelId`、`events.jsonl` 的 `model_id`，都是 `grok-4.7`。`system_prompt_label` 是 `Grok 4.7`。`chat_history.jsonl` 里 assistant 记录的 `model_id` 会写成 `grok-4.7-build`，那是服务端回执，不是 `grok models` 的 id，不要传给 `-m`。可选的快档是 `grok-4.7-build-fast`。`model` 和 `currentModelId` 这两个键没有。

这份目录写在当时那个 `GROK_HOME` 的 `models_cache.json`。宿主机 TUI 若开在 `~`，缓存在 `~/.grok`，容器读的是挂载目录。在挂载目录上再列一次，容器下次才能看到同一份：

```bash
GROK_HOME="/home/iresee/Partition/Docker/GrokMCP/Grok/.grok" \
  grok --leader-socket /tmp/grok-host-models.sock models
```

输出里带星号的应是 `grok-4.7`。不用改 `docker run`。

容器里直连 `cli-chat-proxy.grok.com` 时，IPv4 和 IPv6 都会 `Connect: operation timed out`。这只 1.0.106 已经接受 `-m grok-4.7`。`/usr/local/bin/grok-legacy` 是包装：没有 `http_proxy` / `https_proxy` 时，若 `127.0.0.1:7890` 能连上，就把它设成 HTTP 代理，再执行 `/usr/local/bin/grok-legacy.bin`。已经有代理就不动。不设置 `XAI_API_KEY`，也不换 `/usr/local/bin/grok`。

### 容器里核对 -m

无头进程成功时，命令行是 `/usr/local/bin/grok-legacy.bin`，里面有 `-m grok-4.7`。`model` 和 `currentModelId` 这两个键没有，不要用它们判断失败。

容器里的 `grok` 是 `/usr/local/bin/grok`（统一版）。在会话里如果让它跑 `grok models`，PATH 找到的是这一只，原样输出是：

```text
You are not authenticated.

Default model: default

Available models:
  * default (default)
```

这不是稳定版目录，也不说明 `-m grok-4.7` 失败。列稳定版用 `grok-legacy`，不要把 `/usr/local/bin/grok` 换成它。

在页面或 `/v1` 里这样问：

```text
不要说你是哪一个模型。只做只读检查，不要改文件。
打印当前进程命令行里 -m 的原始值。列模型时只跑：
/usr/local/bin/grok-legacy --leader-socket /tmp/grok-mcp-leader.sock models
不要跑不带 -legacy 的 grok。
在 /root/.grok 的本会话里，按原样输出这些键：
summary.json 的 current_model_id，
updates.jsonl 的 modelId，
events.jsonl 的 model_id，
prompt_context.json 的 system_prompt_label，
chat_history.jsonl 里 assistant 的 model_id。
键 model 和 currentModelId 没有就写“没有”。不要推测。
```

对得上才算这条无头调用成功：`-m`、`current_model_id`、`modelId`、`events.jsonl` 的 `model_id` 都是 `grok-4.7`；`system_prompt_label` 是 `Grok 4.7`；assistant 的 `model_id` 是 `grok-4.7-build`；`grok-legacy models` 的星号是 `grok-4.7`。

底栏 `Shift+Tab` 只有四档，都能对应到同一只 CLI：

| 底栏 | 传给 CLI |
| --- | --- |
| 只有 `Grok 4.7 (high)`，没有后缀 | Normal，也就是现在的上限 `default`。不额外加权限旗标 |
| `· plan` | `--permission-mode plan` |
| `· auto-review` | `--permission-mode auto` |
| `· always-approve` | `--always-approve`。上限是 `default` 时会被拒绝。要开才加 `-e GROK_MCP_PERMISSION_CEILING=always-approve`，不需要就别加 |

页面上的模式下拉就是这四档。always-approve 在上限不够时是灰的。

API key（`XAI_API_KEY`）按 API 价计费，既不是 cursor.com 的 included usage，也不是这份周池。已经挂了 `~/.grok` 就不要再传 key。

## OpenAI 兼容

只在 `GROK_MCP_TRANSPORT=http` 时挂上。在现有 `docker run` 上追加这两行，值自己生成，不要写进仓库：

```bash
-e BRIDGE_ADMIN_KEY="$(openssl rand -hex 24)"
-e BRIDGE_API_KEY="gsb-$(openssl rand -hex 16)"
```

`BRIDGE_ADMIN_KEY` 只开管理页 `http://127.0.0.1:<端口>/ui`。端口是 `GROK_MCP_PORT`，默认 `8080`。`--net=host` 时没有 `-p`，直接开这个地址，填管理密钥。

`BRIDGE_API_KEY` 是池密钥，建议 `gsb-` 开头。调用方拿它访问 `/v1/*`，不要拿去当 `XAI_API_KEY`。两把都设了之后，管理密钥不能再调 `/v1`。没设池密钥时，`/v1` 仍认 `BRIDGE_ADMIN_KEY`，已经在用的客户端不用改。

| 路径 | 作用 |
| --- | --- |
| `GET /ui` | 管理页。Bearer 或页面里填 `BRIDGE_ADMIN_KEY`。看登录槽、选 `grok models` 里的模型、发一句给 CLI。不调用 `grok usage` |
| `POST /v1/chat/completions` | OpenAI Chat Completions。`messages` 收成一轮 `grok -p` |
| `POST /v1/responses` | OpenAI Responses。`input` 是字符串或消息数组 |
| `GET /v1/models` | 只列出服务器默认模型 |

请求头 `Authorization: Bearer <BRIDGE_API_KEY>`。`model` 以 `grok` 或 `composer` 开头才传给 `-m`，别的名字用服务器默认模型。登录后的默认是 `grok-4.7`，不会改成 `grok-4.6`。`reasoning_effort` 或 `effort` 会变成 `--effort`。`stream: true` 仍是等这一轮 CLI 结束后一次吐出全文，不是逐 token。权限跟 MCP 同一个上限，调用方不能把它抬高。这不是 `api.x.ai`。

```bash
curl -s http://127.0.0.1:8080/v1/chat/completions \
  -H "Authorization: Bearer $BRIDGE_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"grok-4.7","messages":[{"role":"user","content":"ping"}]}'
```

空的 `BRIDGE_ADMIN_KEY` 和空的 `BRIDGE_API_KEY` 都会被丢掉。两把都空着时 `/v1/*` 返回 503，`/ui` 进不去。不要把这两个值和 `XAI_API_KEY` 混用。

## 未登录

`grok_models` 返回 `You are not authenticated` 和 `Default model: default` 时，按顺序看。返回里的 `whoami`、`version`、`authFile`、`cursorAuth` 就是容器里这两条命令的结果，不必再猜。会话壳里的 `grok models` 打出同样两行时，先看 `command -v grok`。若是 `/usr/local/bin/grok`，那是统一版二进制，不是这条 MCP。稳定版用 `grok-legacy models`。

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

稳定版目录不要用上面的 `/usr/local/bin/grok models`：

```bash
docker exec GrokMCP /usr/local/bin/grok-legacy --leader-socket /tmp/grok-mcp-leader.sock models
docker exec GrokMCP /usr/local/bin/grok-legacy --version
```

`grok-legacy --version` 是 `1.0.106`，不带 `[unified]`。星号应是 `grok-4.7`。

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

统一版和稳定版登录 grok.com 之后，右下角的 **Grok 4.7** 都对应 `-m grok-4.7`。见「稳定版登录」。

`-e GROK_MCP_PERMISSION_CEILING=read-only` 可以不写。写了的话，不传 `permission_mode` 就是只读；`default`、`acceptEdits`、`auto`、`dontAsk`、`bypassPermissions`、`plan`、`always-approve` 都比上限松，会直接报错；`sandbox` 这时只能是 `strict` 或 `read-only`。删掉这一行之后上限是镜像默认 `default`，这些更松的模式就不再被拒绝。想让 Grok 改文件，就删掉它并重建容器。挂载不用跟着改。

## effort 是怎么传的

MCP 没传 `effort` 时固定 `--effort high`（`GROK_MCP_DEFAULT_EFFORT`）。传了 `xhigh` 就原样变成 `--effort xhigh`。实现就这一段：`buildHeadlessArgs` 永远在 argv 里放 `--effort` 和那个名字，不会因为模型是 4.7 而省略。`--effort` 是 CLI 的 `--reasoning-effort` 别名。CLI 认的名字是 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。

真正生效不由 MCP 决定。CLI 用这个登录账号的模型目录判断该模型有没有可选档。没有的话，它打印下面这句并丢掉旗标，请求继续跑，用账号被固定的那一档。这不是 MCP 漏传。返回文本里如果出现这句，MCP 会附上同一段说明。

```text
Grok 4.7 has no effort levels; ignoring --effort/--reasoning-effort xhigh
```

| 档 | 谁能选 | 含义 |
| --- | --- | --- |
| `low` `medium` `high` `xhigh` | API，以及 Grok Build Premium 或旧的 Pro 及以上。4.7 的菜单就是这四档，默认 `high` | 想得更久。`xhigh` 是 4.6 及以后才有的最高档 |
| 固定 `medium` | Plus，以及旧的 Grok Build Start | 文档写明不能改 effort，也不能开 Fast。目录不给档位，CLI 就说 has no effort levels |
| `none` | 只有 `grok-4.3` | 4.7 不能关推理，传 `none` 会被拒绝或忽略 |
| `minimal` `max` | CLI 枚举里有 | 4.7 的目录通常没有。不要当成比 `xhigh` 更高 |

目录不给档，是因为这次 CLI 登录记在 cursor.com 的免费 included usage 上，不是 grok.com 的 SuperGrok。免费档没有 `low` / `medium` / `high` / `xhigh` 可选。Sign in with Grok 不会把这笔账改过去。两笔要合成一个池，得在 cursor.com/unify 结完账。没结账之前，TUI 里 `/effort` 没有菜单是套餐锁了，不是模型 id 写错，也不要改挂载。

2026-12-08 没有 `grok-4.8`。`grok-4.7` 就是当前旗舰，所以默认模型继续钉它，而不是每次调用先跑 `grok models` 去猜“最新”。星号以前会落在 `grok-4.6` 或字面 `default`。

## 工具

在对话里直接点名工具即可。对反重力怎么说，见下一节。

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `grok_query` | 单轮提问。不传 `session_id` 开新会话 | `prompt`，以及上表里的可选参数，`session_id`，`continue`，`new_session`，`cwd` |
| `grok_continue` | 继续**这个 `cwd`**里最近一次会话（`--continue`） | `prompt` 及上表。要带和上一轮相同的 `cwd` |
| `grok_resume` | `--resume` | `session_id`，`prompt` 及上表 |
| `grok_models` | `grok models`。未登录会报错，并带 `authFile` | 无 |
| `grok_usage` | `grok usage --json`。1.0.106 常直接说 can't show your plan's usage，不读账号。unified 时是 cursor.com | 无 |
| `grok_sessions` | 列出会话或搜索 | `query`，`limit`，`all`，`cwd` |
| `grok_review` | 只读审查这个 `cwd` 的 git diff | `focus`，`model`，`effort`，`cwd` |

`session_id` 用上一次 `grok_query` 返回的 `sessionId`。`continue` 不能和 `session_id` 一起用。追问优先用 `grok_resume` 加上一轮的 `sessionId`：`grok_continue` 续的是该目录最近一次，不一定是你刚才那一轮。

超时默认 600 秒（`GROK_MCP_TIMEOUT_MS`）。effort 为 `high` 时，客户端超时请设到 600 秒以上。反重力单次工具默认大约 180 秒，`high` 以上容易被提前拒断。

## 在反重力里怎么用

反重力连上这个 MCP 之后，直接用自然语言点名工具和参数。下面的说法可以原样说。`docker run` 里如果还留着 `GROK_MCP_PERMISSION_CEILING=read-only`，不要要求 `auto`、`yolo`、`acceptEdits`，那些调用会被上限拒绝。删掉这一行之后，这些模式不再被拒绝，Grok 可以改挂载里的文件。

六个工具，外加 `grok_usage`：

1. `grok_query`：一次无头对话。适合单次提问、读代码、出方案、开新会话。
2. `grok_continue`：继续当前 `cwd` 下最近一次会话。
3. `grok_resume`：用上一次返回的 `sessionId` 恢复指定会话。
4. `grok_review`：审查这个 `cwd` 的 git diff。固定 `--sandbox read-only` 和 `--permission-mode dontAsk`，即使上限更松也不改文件。
5. `grok_sessions`：看这个 `cwd` 的历史会话。`all: true` 才列全部目录。
6. `grok_models`：检查登录和 CLI 认识的模型列表。登录 grok.com 之后星号是 `grok-4.7`。没传 `model` 时 `-m grok-4.7`、`--effort high`。
7. `grok_usage`：看当前这只二进制的订阅用量。`GROK_MCP_CLI=legacy` 时才是 SuperGrok。

可以在话里指定的参数：

| 参数 | 怎么说 |
| --- | --- |
| `model` | 默认 `grok-4.7`。要换才写，例如 `grok-4.6`。 |
| `effort` | `none` `minimal` `low` `medium` `high`（默认）`xhigh` `max`。架构和难查的 bug 可以要求 `xhigh`。账号目录没有档位时 CLI 会忽略，请求仍会完成，见 [effort 是怎么传的](#effort-是怎么传的)。这不受权限上限限制。 |
| `permission_mode` | 不传时：上限是 `read-only` 就只读；上限是 `default`（删掉那一行）就沿用 CLI 配置，通常能改文件。显式写 `read-only` 仍然只读。更松的名字（`default`、`acceptEdits`、`auto` / `auto-review`、`dontAsk`、`bypassPermissions`、`plan`、`always-approve` / `yolo`）只有在上限不低于它们时才放行。 |
| `sandbox` | `strict` `read-only` `workspace` `enabled` `disabled`。上限是 `read-only` 时后三个会被拒绝。删掉上限那一行之后，这些值不再因为上限被拒。默认 Docker 建不了 bwrap namespace 时，`--sandbox` 会被略过（`sandboxEnforced=false`）。 |
| `cwd` | 容器内路径，通常是 `/workspace/项目名`。不要写宿主机路径，也不要写反重力窗口里显示的路径。见 [工作区](#工作区)。 |
| `no_plan` | `true` 时加 `--no-plan`。不要和 `permission_mode: plan` 同时用。上限是 `read-only` 时，`plan` 本身会被拒绝。 |

场景 A，代码审查：

> 用 grok_review 审查当前项目的代码改动，cwd 用 /workspace/项目名，重点看并发和性能。

`grok_review` 只读。这个目录必须是 git 仓库，它看的是这里的 `git diff`，不是反重力自己的改动列表。

场景 B，只读分析：

> 用 grok_query，cwd 是 /workspace/xxx，effort 用 xhigh，permission_mode 用 read-only，分析这里的内存泄漏原因。把返回的 sessionId 留下。

场景 C，接着问：

> 用 grok_resume，session_id 用上一轮的 sessionId，cwd 仍然是 /workspace/xxx，针对第 2 点给出具体重构，只说不要改文件。

场景 D，Grok 出方案，反重力改代码：

> 先用 grok_query，cwd 是 /workspace/xxx，只读，让它设计这个模块的重构方案。方案确认后，你再按方案改文件并跑测试。

这是上限仍为 `read-only` 时的正常分工：Grok 做第二意见，反重力落地。上限已经是 `default` 时，也可以让 `grok_query` 自己改 `/workspace` 里的文件。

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

不在商店里，自己写配置。密钥写进本机的 `mcp_config.json`，不要写进仓库。全局仍是 `~/.gemini/config/mcp_config.json`。只给当前仓库仍是 `<仓库>/.agents/mcp_config.json`。

容器已经在跑时，用 HTTP，不要再 `docker run` 一次。端口以 `docker logs` 里 `http ready http://…` 那一行为准。`--net=host` 且没设 `GROK_MCP_PORT` 时进程听 `0.0.0.0:8080`，反重力就连 `127.0.0.1:8080`，不是 `20133`：

```json
{
  "mcpServers": {
    "grok": {
      "serverUrl": "http://127.0.0.1:8080/mcp",
      "headers": {
        "Authorization": "Bearer <BRIDGE_API_KEY>"
      },
      "timeoutSeconds": 600
    }
  }
}
```

`serverUrl` 用日志里的端口（`url` 也能用，不要写 `httpUrl`）。`Authorization` 的值必须带 `Bearer ` 前缀，只写裸密钥是 401。`Bearer` 的值就是池密钥 `BRIDGE_API_KEY`，和 `curl /v1/chat/completions` 的是同一把，不是 `BRIDGE_ADMIN_KEY`，也不是 `XAI_API_KEY`。每次 `docker run` 都重新生成密钥时，配置里的这把也要跟着换。没带这把头，或密钥不对，`POST` / `GET` / `DELETE /mcp` 都是 401。两把都空则是 503，和 `/v1` 一样。设了池密钥之后，管理密钥开不了 `/mcp`。`/healthz` 仍然公开。stdio 不走这道鉴权，下面那份 `command` 不用加这个头。

端点写这台机器上的 `127.0.0.1`。`--net=host` 时进程直接听宿主机的 `0.0.0.0:<端口>`，没有 `-p` 这一层。全局配置会让每个反重力工作区都连同一只容器；项目之间靠 `cwd` 分开，不靠再起容器。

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

这里不要写 `XAI_API_KEY`。保存后重开一次。在 **Additional Options (…) > MCP Servers** 里应该看到 `grok` 和上面的工具。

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

进程读到的变量都在下面。没写进 `docker run` 的，用这一列的默认。不要把宿主机路径用 `-e GROK_HOME=` 传进容器。

### stdio 和 http

`GROK_MCP_TRANSPORT` 只有这两个值，决定 MCP 消息怎么进出，和模型无关。

- **`stdio`（默认）**：没有端口。客户端用 `command` 自己拉起进程（常见是 `docker run --rm -i`），MCP 的 JSON-RPC 写在这个进程的 stdin 上，回答从 stdout 读出来。容器必须前台、必须 `-i`，不能 `-d`。镜像默认就是这个，所以不写 `-e GROK_MCP_TRANSPORT` 时，`-p 8080` 映射出去也没有 MCP 在听。日志和报错走 stderr，不会和协议混在一起。
- **`http`**：进程在容器里听 `GROK_MCP_HOST:GROK_MCP_PORT`（默认 `0.0.0.0:8080`）。MCP 端点是 `http://<容器地址>/mcp`，健康检查是 `/healthz`。你现在这条命令就是这种：`-d` 放后台，`-e GROK_MCP_TRANSPORT=http`，再 `-p 127.0.0.1:8080:8080`。`-p` 左边是宿主机地址，写成 `127.0.0.1` 表示只有本机连得上；右边 `8080` 必须等于容器里的 `GROK_MCP_PORT`。容器内绑定必须是 `0.0.0.0`。写成 `127.0.0.1` 时，Docker 的端口映射连不进进程。不设或写成别的字符串，都按 `stdio`。

反重力已经有一只在跑的容器时用 HTTP（`serverUrl`）。不想常驻、只给当前目录用，才用 stdio 的 `command: docker`。

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `GROK_MCP_TRANSPORT` | `stdio` | 见上一节。`http` 才听端口；其它值都当 `stdio` |
| `GROK_MCP_HOST` | `0.0.0.0` | 仅 `http`。容器内绑定地址。要保持 `0.0.0.0`，Docker 的 `-p` 才能转进来。写成 `127.0.0.1` 时，宿主机映射连不上 |
| `GROK_MCP_PORT` | `8080` | 仅 `http`。容器内端口，对应 `-p` 右边那个数 |
| `PORT` | 不单独设 | 没写 `GROK_MCP_PORT` 时才用它当端口。有些平台会自己注入 `PORT` |
| `GROK_MCP_HTTP_JSON` | 不设置 | 仅 `http`。不设时 MCP 响应是 SSE。设成 `1` 改成一次性 JSON。反重力用 Streamable HTTP，保持不设。OpenAI 桥的 `stream: true` 不受这个开关影响 |
| `BRIDGE_ADMIN_KEY` | 不设置 | 仅 `http`。管理页 `/ui` 的密钥。生成：`openssl rand -hex 24`。不设或空字符串则页面接口 503。设了 `BRIDGE_API_KEY` 之后，这把密钥不能调 `/v1`。不要当成 `XAI_API_KEY` |
| `BRIDGE_API_KEY` | 不设置 | 仅 `http`。池密钥，建议 `gsb-$(openssl rand -hex 16)`。`/v1/chat/completions`、`/v1/responses`、`/v1/models` 以及 `POST`/`GET`/`DELETE /mcp` 的 Bearer，和反重力 `Authorization`、`curl /v1/chat/completions` 是同一把。设了之后 `BRIDGE_ADMIN_KEY` 不能开 `/mcp`，也不能调 `/v1`。不设时 `/mcp` 和 `/v1` 仍认 `BRIDGE_ADMIN_KEY`。空字符串会被丢掉。不是 `XAI_API_KEY` |
| `GROK_MCP_DEFAULT_MODEL` | `grok-4.7` | 没写 `model` 时的 `-m`。登录后 `grok-legacy models` 的星号就是 `grok-4.7`。容器里的 `grok models` 是统一版。不要改成 `grok-4.6` |
| `GROK_MCP_DEFAULT_EFFORT` | `high` | 调用没写 `effort` 时的 `--effort`。可选 `none` `minimal` `low` `medium` `high` `xhigh` `max`。账号目录不给档位时 CLI 会忽略，见 [effort 是怎么传的](#effort-是怎么传的) |
| `GROK_MCP_PERMISSION_CEILING` | `default` | 权限上限。这一行可以不写，那就是 `default`：不强制沙箱，也允许更松的模式。写成 `read-only` 时，不传 `permission_mode` 也是只读，并拒绝更松的名字。别名 `yolo`=`always-approve`，`auto-review`=`auto` |
| `GROK_MCP_TIMEOUT_MS` | `600000` | 一次 `grok` 子进程最多跑多久，毫秒。到点杀掉。`high` / `xhigh` 时客户端超时不要短于这个数 |
| `GROK_MCP_MAX_STDOUT_BYTES` | `16777216` | 子进程 stdout 超过 16 MiB 就杀掉，避免撑满 MCP |
| `GROK_MCP_CWD` | 进程当前目录；镜像里是 `/workspace` | 工具没写 `cwd` 时用这个目录。必须是容器内路径 |
| `GROK_BINARY` | `/usr/local/bin/grok` | 统一版可执行文件。指到别的路径时，即使 `GROK_MCP_CLI=legacy` 也用这个路径。不要把这一行改成旧版；旧版用 `GROK_MCP_CLI` |
| `GROK_MCP_CLI` | `unified` | `unified`：`/usr/local/bin/grok`，记 cursor.com。`legacy`（别名 `supergrok`、`stable`）：`/usr/local/bin/grok-legacy`，记 grok.com 的 SuperGrok 周池。默认不改。见 [SuperGrok 兼容](#supergrok-兼容) |
| `GROK_LEGACY_BINARY` | `/usr/local/bin/grok-legacy` | 只在 `GROK_MCP_CLI=legacy` 且没有另指 `GROK_BINARY` 时使用 |
| `GROK_HOME` | `/root/.grok` | `auth.json` 和会话。容器里就是挂载点。不要设成宿主机的 `/home/.../.grok` |
| `HOME` | `/root` | 家目录。`~/.grok`、`~/.config` 相对它 |
| `XAI_API_KEY` | 不设置 | 只有不用挂载、改用 API key 时才传非空值。空字符串会挡住 `auth.json`；入口脚本和子进程都会丢掉空值。CLI 若还认 `GROK_CODE_XAI_API_KEY`，同样不要传空的；本服务不设置它 |
| `XDG_CONFIG_HOME` | `/root/.grok/xdg` | 部分构建把 Cursor 文件写在这里，所以放在已挂载的目录下。当前统一版会话多半在 `auth.json` 的 `cursor::session`，这个目录可以是空的 |
| `GROK_LEADER_SOCKET` | `/tmp/grok-mcp-leader.sock` | 不连挂载进来的宿主机 `~/.grok/leader.sock`。`docker exec` 继承镜像里的值。MCP 还会再加 `--no-leader` |
| `GROK_MCP_BWRAP_NAMESPACES` | 入口探测 | `0`：只读不传 `--sandbox`。`1`：照常传。不用自己写；探测失败时 entrypoint 设成 `0` |
| `GROK_MCP_REQUIRE_BWRAP` | 不设置 | `1` 且探测为 `0` 时，只读调用直接报错，不跳过 `--sandbox` |
| `NO_OPEN_BROWSER` | `1` | `grok login` 打印链接，不调用 `xdg-open` |

`docker compose` 里下面这些只参与拼镜像名、宿主机端口和挂载，**进程不读**：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `GROK_MCP_HTTP_PORT` | `8080` | compose 里 `ports` 的宿主机侧。容器内仍是 `GROK_MCP_PORT` |
| `GROK_HOME_HOST` | `$HOME/.grok` | 宿主机登录目录，映射到容器 `/root/.grok` |
| `GROK_WORKDIR` | `.` | 宿主机工作目录，映射到容器 `/workspace` |
| `GROK_MCP_IMAGE_OWNER` | `local` | 镜像名 `ghcr.io/<owner>/grok-cli-mcp` |
| `GROK_MCP_TAG` | `latest` | 镜像标签 |

构建参数 `GROK_CLI_VERSION`（例如 `docker build --build-arg GROK_CLI_VERSION=2.0.15`）只在做镜像时选 CLI 版本，运行时没有这个变量。不设就装安装脚本当时的统一版。

测试脚本才读、不要写进 `docker run`：`GROK_MOCK_MODE`、`GROK_MOCK_UNAUTH`、`GROK_MOCK_SLEEP_MS`、`GROK_REAL_BIN`、`GROK_MCP_TEST_IMAGE`。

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
