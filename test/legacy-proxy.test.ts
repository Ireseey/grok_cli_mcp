import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const script = path.resolve("scripts/grok-legacy-wrapper.sh");

function run(extra: Record<string, string | undefined>, args: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), "legacy-proxy-"));
  const bin = path.join(dir, "grok-legacy.bin");
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      "printf 'http_proxy=%s\\n' \"${http_proxy-}\"",
      "printf 'https_proxy=%s\\n' \"${https_proxy-}\"",
      "printf 'HTTP_PROXY=%s\\n' \"${HTTP_PROXY-}\"",
      "printf 'HTTPS_PROXY=%s\\n' \"${HTTPS_PROXY-}\"",
      "printf 'no_proxy=%s\\n' \"${no_proxy-}\"",
      "printf 'xai=%s\\n' \"${XAI_API_KEY-unset}\"",
      "printf 'args:'",
      "for a in \"$@\"; do printf ' [%s]' \"$a\"; done",
      "printf '\\n'",
      "",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  const env: NodeJS.ProcessEnv = { ...process.env, GROK_LEGACY_BIN: bin };
  for (const key of ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY", "no_proxy", "NO_PROXY"]) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync("sh", [script, ...args], { env, encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

const headless = [
  "--leader-socket",
  "/tmp/grok-mcp-leader.sock",
  "-m",
  "grok-4.7",
  "--effort",
  "high",
  "-p",
  "只回复 pong",
  "--output-format",
  "json",
];

test("open local proxy is exported and -m grok-4.7 is unchanged", () => {
  const out = run({ GROK_LEGACY_PROXY_UP: "1" }, headless);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^http_proxy=http:\/\/127\.0\.0\.1:7890$/m);
  assert.match(out.stdout, /^https_proxy=http:\/\/127\.0\.0\.1:7890$/m);
  assert.match(out.stdout, /^HTTP_PROXY=http:\/\/127\.0\.0\.1:7890$/m);
  assert.match(out.stdout, /^HTTPS_PROXY=http:\/\/127\.0\.0\.1:7890$/m);
  assert.match(out.stdout, /^xai=unset$/m);
  assert.match(out.stdout, /\[-m\] \[grok-4\.7\]/);
  assert.doesNotMatch(out.stdout, /--no-leader/);
  assert.doesNotMatch(out.stdout, /grok-4\.6/);
  assert.doesNotMatch(out.stdout, /grok-4\.7-build\]/);
});

test("closed proxy leaves the environment without a proxy", () => {
  const out = run({ GROK_LEGACY_PROXY_UP: "0" }, ["--version"]);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^http_proxy=$/m);
  assert.match(out.stdout, /^https_proxy=$/m);
  assert.match(out.stdout, /^HTTP_PROXY=$/m);
  assert.match(out.stdout, /^HTTPS_PROXY=$/m);
  assert.match(out.stdout, /^xai=unset$/m);
  assert.match(out.stdout, /\[--version\]/);
});

test("an existing proxy is not replaced", () => {
  const out = run(
    { GROK_LEGACY_PROXY_UP: "1", https_proxy: "http://10.1.2.3:8888", HTTPS_PROXY: "http://10.1.2.3:8888" },
    ["models"],
  );
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^https_proxy=http:\/\/10\.1\.2\.3:8888$/m);
  assert.match(out.stdout, /^http_proxy=$/m);
  assert.match(out.stdout, /\[models\]/);
});

test("blank proxy variables are treated as unset", () => {
  const out = run(
    {
      GROK_LEGACY_PROXY_UP: "1",
      http_proxy: "   ",
      https_proxy: "",
      HTTP_PROXY: " ",
      HTTPS_PROXY: "",
    },
    ["-m", "grok-4.7"],
  );
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^https_proxy=http:\/\/127\.0\.0\.1:7890$/m);
  assert.match(out.stdout, /\[-m\] \[grok-4\.7\]/);
});
