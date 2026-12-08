import type { Express, Request, Response } from "express";
import { buildModelsArgs, buildUsageArgs } from "./argv.js";
import type { AppConfig } from "./config.js";
import { cursorAuthKind, describeAuthFile, explainLegacyUsage, oidcSlotFlags, parseModelIds } from "./parse.js";
import { completeTurn, poolKey, poolMode, requireAdminAuth, uiConfigured } from "./openai.js";
import { executeGrok, sanitizeChildEnv } from "./runner.js";

const PAGE = `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>grok-cli-mcp</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #12110e;
    --panel: #1c1a16;
    --ink: #ece6da;
    --muted: #9a9184;
    --line: #343028;
    --accent: #d7b48a;
    --danger: #e08a78;
    --ok: #9cba9a;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 15px/1.5 ui-sans-serif, "Noto Sans SC", "PingFang SC", "Source Han Sans SC", sans-serif;
  }
  main { max-width: 860px; margin: 0 auto; padding: 28px 20px 64px; }
  h1 { font-size: 22px; font-weight: 560; margin: 0 0 4px; }
  h2 { font-size: 13px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0 0 12px; }
  p.lead, .note { color: var(--muted); margin: 0 0 16px; }
  section, details {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 18px 18px 16px;
    margin: 0 0 14px;
  }
  summary { cursor: pointer; color: var(--muted); }
  label { display: block; color: var(--muted); font-size: 13px; margin-bottom: 6px; }
  input, textarea, button, select {
    font: inherit;
    color: var(--ink);
    background: #100f0c;
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  input, textarea, select { width: 100%; padding: 10px 12px; }
  textarea { min-height: 88px; resize: vertical; }
  select { width: auto; min-width: 180px; }
  button {
    background: var(--accent);
    color: #211b14;
    border: 0;
    padding: 8px 14px;
    cursor: pointer;
    font-weight: 600;
  }
  button.ghost { background: transparent; color: var(--ink); border: 1px solid var(--line); }
  button:disabled { opacity: 0.55; cursor: wait; }
  .row { display: flex; gap: 8px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
  .err { color: var(--danger); min-height: 1.4em; margin: 8px 0 0; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
  .stat { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .stat b { display: block; font-weight: 560; word-break: break-all; }
  .stat span { color: var(--muted); font-size: 12px; }
  .ok { color: var(--ok); }
  #log {
    min-height: 180px;
    max-height: 420px;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 12px;
    margin: 0 0 12px;
    background: #100f0c;
  }
  .bubble { margin: 0 0 12px; white-space: pre-wrap; word-break: break-word; }
  .bubble .who { display: block; color: var(--muted); font-size: 12px; margin-bottom: 2px; }
  .bubble.user { color: var(--ink); }
  .bubble.assistant { color: #f3efe6; }
  pre, code { font-family: ui-monospace, "Sarasa Mono SC", "Noto Sans Mono", monospace; font-size: 13px; }
  pre {
    white-space: pre-wrap;
    word-break: break-all;
    background: #100f0c;
    border-radius: 8px;
    padding: 12px;
    margin: 10px 0 0;
    border: 1px solid var(--line);
  }
  .key { font-family: ui-monospace, monospace; font-size: 14px; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <h1>grok-cli-mcp</h1>
  <p class="lead">这一页走的是终端 Grok CLI，不是 api.x.ai。管理页用 BRIDGE_ADMIN_KEY。池密钥是 BRIDGE_API_KEY，只给 /v1。</p>
  <section id="gate">
    <label for="key">管理密钥</label>
    <input id="key" type="password" autocomplete="current-password" spellcheck="false">
    <div class="row">
      <button id="enter" type="button">进入</button>
    </div>
    <p class="err" id="err"></p>
  </section>
  <div id="app" hidden>
    <section>
      <h2>通路</h2>
      <p class="note" id="route"></p>
      <div class="grid" id="stats"></div>
    </section>
    <section>
      <h2>对话</h2>
      <label for="model">模型。grok models 的冷启动目录只有带星号的 grok-4.6 和 grok-4.5。底栏 “Grok 4.7” 是登录后远端目录的显示名，不在二进制里</label>
      <div class="row">
        <select id="model"></select>
        <select id="mode">
          <option value="default">Normal</option>
          <option value="plan">plan</option>
          <option value="auto">auto-review</option>
          <option value="always-approve">always-approve</option>
        </select>
      </div>
      <div id="log"></div>
      <label for="prompt">发给 grok-legacy -p。有回复就说明 CLI 通了，和直接调 API 不是同一条账</label>
      <textarea id="prompt" placeholder="写一句，看 CLI 回不回"></textarea>
      <div class="row">
        <button id="ask" type="button">发送</button>
        <button id="clear" class="ghost" type="button">清空</button>
        <button id="leave" class="ghost" type="button">退出</button>
      </div>
      <p class="note">底栏没有后缀是 Normal。Shift+Tab 的 plan、auto-review 这里也能选。always-approve 只有上限本身是 always-approve 才能用，现在这只容器的上限是 default，所以那一项是灰的。不要改 docker run 去开它，除非你就是要跳过确认。(high) 已经是默认 effort。</p>
      <p class="err" id="work-err"></p>
    </section>
    <details>
      <summary>池密钥</summary>
      <p id="pool-note"></p>
      <div id="pool-box">
        <div class="key" id="pool"></div>
        <div class="row">
          <button id="copy" type="button">复制</button>
          <span id="copied" hidden>已复制</span>
        </div>
      </div>
      <pre id="curl"></pre>
    </details>
  </div>
</main>
<script>
const gate = document.querySelector("#gate");
const app = document.querySelector("#app");
const err = document.querySelector("#err");
const keyEl = document.querySelector("#key");
const store = "grok_mcp_admin";
const turns = [];

function headers(key) {
  return { authorization: "Bearer " + key, "content-type": "application/json" };
}

function currentKey() {
  return sessionStorage.getItem(store) || "";
}

function stat(label, value, ok) {
  const el = document.createElement("div");
  el.className = "stat";
  const span = document.createElement("span");
  span.textContent = label;
  const b = document.createElement("b");
  b.textContent = value;
  if (ok) b.className = "ok";
  el.append(span, b);
  return el;
}

function paintLog() {
  const log = document.querySelector("#log");
  log.replaceChildren();
  if (!turns.length) {
    const empty = document.createElement("p");
    empty.className = "note";
    empty.textContent = "还没有对话。发一句就能确认这只 CLI 能不能用。";
    log.append(empty);
    return;
  }
  for (const turn of turns) {
    const el = document.createElement("div");
    el.className = "bubble " + (turn.role === "assistant" ? "assistant" : "user");
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = turn.role === "assistant" ? "CLI" + (turn.model ? " · " + turn.model : "") : "你";
    const body = document.createElement("div");
    body.textContent = turn.content;
    el.append(who, body);
    log.append(el);
  }
  log.scrollTop = log.scrollHeight;
}

function fillModels(ids, selected, legacy) {
  const select = document.querySelector("#model");
  const values = ids && ids.length ? ids.slice() : [];
  if (legacy && values.indexOf("grok-4.7") < 0) values.push("grok-4.7");
  if (selected && values.indexOf(selected) < 0) values.unshift(selected);
  select.replaceChildren();
  for (const id of values) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = id === "grok-4.7" ? "grok-4.7（底栏 Grok 4.7）" : id;
    select.append(option);
  }
  if (selected) select.value = selected;
}

async function enter() {
  const key = keyEl.value.trim();
  err.textContent = "";
  if (!key) {
    err.textContent = "先填管理密钥。";
    return;
  }
  sessionStorage.setItem(store, key);
  await load();
}

async function load() {
  const key = currentKey();
  if (!key) return;
  const res = await fetch("/ui/api/status", { headers: headers(key) });
  if (res.status === 401) {
    err.textContent = "管理密钥不对。";
    gate.hidden = false;
    app.hidden = true;
    return;
  }
  if (res.status === 503) {
    err.textContent = "管理页没开。BRIDGE_ADMIN_KEY 是空的。";
    gate.hidden = false;
    app.hidden = true;
    return;
  }
  if (!res.ok) {
    err.textContent = "状态请求失败 (" + res.status + ")";
    return;
  }
  gate.hidden = true;
  app.hidden = false;
  const data = await res.json();
  paint(data);
  paintLog();
  const models = await fetch("/ui/api/models", { headers: headers(key) });
  if (models.ok) {
    const listed = await models.json();
    fillModels(listed.ids || [], data.model, data.cli === "legacy");
  } else {
    fillModels([], data.model, data.cli === "legacy");
  }
  const approve = document.querySelector("#mode").querySelector('option[value="always-approve"]');
  if (approve) approve.disabled = data.ceiling !== "always-approve";
}

function paint(data) {
  const legacy = data.cli === "legacy";
  document.querySelector("#route").textContent = legacy
    ? "稳定版 grok-legacy。登录槽是 https://auth.x.ai::，扣的是 SuperGrok，不是 cursor.com，也不是 api.x.ai 的按量账单。"
    : "统一版 /usr/local/bin/grok。这一只记的是 cursor.com，不是 SuperGrok 周池。";
  const stats = document.querySelector("#stats");
  stats.replaceChildren(
    stat("登录", data.signedIn ? "SuperGrok 槽已有 key" : "槽是空的", data.signedIn),
    stat("模型", data.model),
    stat("effort", data.effort),
    stat("CLI", data.cli),
    stat("上限", data.ceiling),
    stat("池", data.pool === "api" ? "BRIDGE_API_KEY" : "仍用管理密钥")
  );
  const note = document.querySelector("#pool-note");
  const box = document.querySelector("#pool-box");
  const curl = document.querySelector("#curl");
  const origin = location.origin;
  const model = data.model;
  if (data.pool === "api" && data.poolKey) {
    note.textContent = "调用方把下面这把密钥放进 Authorization: Bearer。不要把它当成 XAI_API_KEY。/v1 同样是把消息交给这只 CLI。";
    box.hidden = false;
    document.querySelector("#pool").textContent = data.poolKey;
    const body = JSON.stringify({ model: model, messages: [{ role: "user", content: "ping" }] });
    curl.textContent = [
      "curl -s " + origin + "/v1/chat/completions \\\\",
      "  -H " + JSON.stringify("Authorization: Bearer " + data.poolKey) + " \\\\",
      "  -H " + JSON.stringify("content-type: application/json") + " \\\\",
      "  -d " + JSON.stringify(body)
    ].join("\\n");
  } else {
    note.textContent = "还没有 BRIDGE_API_KEY。/v1 暂时仍认管理密钥。加上池密钥并重建容器后，/v1 只认那把 gsb- 密钥。";
    box.hidden = true;
    curl.textContent = origin + "/v1/chat/completions";
  }
}

document.querySelector("#enter").addEventListener("click", function () { void enter(); });
keyEl.addEventListener("keydown", function (event) {
  if (event.key === "Enter") void enter();
});
document.querySelector("#copy").addEventListener("click", async function () {
  const value = document.querySelector("#pool").textContent || "";
  try {
    await navigator.clipboard.writeText(value);
    document.querySelector("#copied").hidden = false;
  } catch (error) {
    document.querySelector("#work-err").textContent = "复制失败，密钥已经显示在上面。";
  }
});
document.querySelector("#ask").addEventListener("click", async function () {
  const promptEl = document.querySelector("#prompt");
  const work = document.querySelector("#work-err");
  const ask = document.querySelector("#ask");
  const text = promptEl.value.trim();
  work.textContent = "";
  if (!text) {
    work.textContent = "先写一句。";
    return;
  }
  turns.push({ role: "user", content: text });
  promptEl.value = "";
  paintLog();
  ask.disabled = true;
  const res = await fetch("/ui/api/chat", {
    method: "POST",
    headers: headers(currentKey()),
    body: JSON.stringify({
      model: document.querySelector("#model").value,
      permission_mode: document.querySelector("#mode").value,
      messages: turns.filter(function (turn) { return turn.role === "user" || turn.role === "assistant"; })
    })
  });
  const body = await res.json().catch(function () { return {}; });
  ask.disabled = false;
  if (!res.ok) {
    turns.pop();
    paintLog();
    work.textContent = body.error || ("失败 " + res.status);
    return;
  }
  turns.push({ role: "assistant", content: body.text || "", model: body.model || "" });
  paintLog();
});
document.querySelector("#clear").addEventListener("click", function () {
  turns.splice(0, turns.length);
  document.querySelector("#work-err").textContent = "";
  paintLog();
});
document.querySelector("#leave").addEventListener("click", function () {
  sessionStorage.removeItem(store);
  location.reload();
});
if (currentKey()) void load();
</script>
</body>
</html>`;

function homeBits(): { grokHome: string; authJson: boolean; cursor: string; signedIn: boolean } {
  const child = sanitizeChildEnv(process.env);
  const grokHome = (child.GROK_HOME ?? "").trim();
  const xdg = (child.XDG_CONFIG_HOME ?? "").trim();
  const home = (child.HOME ?? "").trim() || "/root";
  const cursor = cursorAuthKind({ ...child, HOME: home, XDG_CONFIG_HOME: xdg }, grokHome);
  const report = grokHome ? describeAuthFile(`${grokHome}/auth.json`) : undefined;
  return {
    grokHome,
    authJson: Boolean(report?.exists),
    cursor,
    signedIn: report ? oidcSlotFlags(report).oidcHasKey : false,
  };
}

function chatMessages(body: unknown): { model?: string; permission_mode?: string; messages: { role: string; content: string }[] } {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const model = typeof record.model === "string" ? record.model : undefined;
  const permissionMode = typeof record.permission_mode === "string" ? record.permission_mode : undefined;
  if (Array.isArray(record.messages)) {
    const messages = record.messages.slice(-12).flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const message = item as Record<string, unknown>;
      const role = message.role === "assistant" ? "assistant" : "user";
      const content = typeof message.content === "string" ? message.content.trim().slice(0, 16_000) : "";
      return content ? [{ role, content }] : [];
    });
    if (messages.length) return { model, messages, permission_mode: permissionMode };
  }
  const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
  return { model, messages: prompt ? [{ role: "user", content: prompt }] : [], permission_mode: permissionMode };
}

export function registerUi(app: Express, config: AppConfig): void {
  const page = (_req: Request, res: Response) => {
    res.type("html").send(PAGE);
  };
  app.get("/ui", page);
  app.get("/ui/", page);

  app.get("/ui/api/status", requireAdminAuth, (_req, res) => {
    const home = homeBits();
    const mode = poolMode();
    res.json({
      ok: true,
      ui: uiConfigured(),
      model: config.defaultModel,
      effort: config.defaultEffort,
      cli: config.cliChannel,
      binary: config.grokBinary,
      ceiling: config.permissionCeiling,
      authJson: home.authJson,
      signedIn: home.signedIn,
      cursorAuth: home.cursor,
      pool: mode,
      poolKey: mode === "api" ? poolKey() : null,
    });
  });

  app.get("/ui/api/models", requireAdminAuth, async (_req, res) => {
    try {
      const call = await executeGrok(config, buildModelsArgs(), { format: "plain" });
      const parsed = parseModelIds(`${call.stdout}\n${call.stderr}`);
      const ids = parsed.ids.length ? parsed.ids : [config.defaultModel];
      res.json({ ok: call.ok, ids, starred: parsed.starred ?? null, model: config.defaultModel });
    } catch (error) {
      res.json({ ok: false, ids: [config.defaultModel], starred: null, model: config.defaultModel, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/ui/api/chat", requireAdminAuth, async (req, res) => {
    const body = chatMessages(req.body);
    if (!body.messages.length) {
      res.status(400).json({ ok: false, error: "prompt is empty" });
      return;
    }
    try {
      const turn = await completeTurn(config, body);
      res.json({ ok: true, text: turn.text, model: turn.model });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      res.status(status).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/ui/api/usage", requireAdminAuth, async (_req, res) => {
    if (config.cliChannel === "legacy") {
      res.json({
        ok: true,
        available: false,
        text: explainLegacyUsage("can't show your plan's usage here yet"),
        cli: config.cliChannel,
      });
      return;
    }
    try {
      const call = await executeGrok(config, buildUsageArgs(), { format: "plain" });
      res.status(call.ok ? 200 : 502).json({
        ok: call.ok,
        text: (call.stdout || call.text || call.stderr).trim(),
        cli: config.cliChannel,
      });
    } catch (error) {
      res.status(502).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}
