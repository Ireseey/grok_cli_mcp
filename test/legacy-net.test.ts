import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const script = path.resolve("scripts/legacy-auth-net.sh");

function run(env: Record<string, string>, hosts = ""): { status: number; stderr: string; hosts: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "legacy-net-"));
  const hostsFile = path.join(dir, "hosts");
  writeFileSync(hostsFile, hosts);
  const result = spawnSync("sh", [script], {
    env: {
      ...process.env,
      LEGACY_NET_HOSTS: hostsFile,
      LEGACY_NET_APPLY: "1",
      ...env,
    },
    encoding: "utf8",
  });
  return {
    status: result.status ?? 1,
    stderr: result.stderr ?? "",
    hosts: readFileSync(hostsFile, "utf8"),
  };
}

test("AAAA blackhole pins the working A and does not ask for a proxy", () => {
  const out = run({
    LEGACY_NET_V4_IP: "104.18.19.80",
    LEGACY_NET_V4_OK: "1",
    LEGACY_NET_V6_IP: "2606:4700::6812:1350",
    LEGACY_NET_V6_OK: "0",
  });
  assert.equal(out.status, 0);
  assert.match(out.hosts, /^104\.18\.19\.80 auth\.x\.ai$/m);
  assert.doesNotMatch(out.stderr, /172\.17\.0\.1/);
  assert.doesNotMatch(out.stderr, /HTTPS_PROXY=/);
});

test("fake-ip is not pinned; a reachable public A is", () => {
  const out = run({
    LEGACY_NET_V4_IP: "198.18.0.7",
    LEGACY_NET_V4_OK: "0",
    LEGACY_NET_V6_IP: "",
    LEGACY_NET_V6_OK: "0",
    LEGACY_NET_ALT_IP: "104.18.18.80",
    LEGACY_NET_ALT_OK: "1",
  });
  assert.equal(out.status, 0);
  assert.match(out.hosts, /^104\.18\.18\.80 auth\.x\.ai$/m);
  assert.doesNotMatch(out.hosts, /198\.18\.0\.7/);
  assert.match(out.stderr, /fake-ip/);
  assert.doesNotMatch(out.stderr, /172\.17\.0\.1/);
});

test("fake-ip without a proven A is left alone", () => {
  const out = run(
    {
      LEGACY_NET_V4_IP: "198.19.1.2",
      LEGACY_NET_V4_OK: "0",
      LEGACY_NET_ALT_IP: "",
      LEGACY_NET_ALT_OK: "0",
    },
    "127.0.0.1 localhost\n",
  );
  assert.equal(out.status, 0);
  assert.equal(out.hosts, "127.0.0.1 localhost\n");
  assert.match(out.stderr, /fake-ip/);
  assert.match(out.stderr, /not setting a proxy/i);
});

test("both families down does not pin and does not blame the mount", () => {
  const out = run({
    LEGACY_NET_V4_IP: "104.18.19.80",
    LEGACY_NET_V4_OK: "0",
    LEGACY_NET_V6_IP: "2606:4700::6812:1250",
    LEGACY_NET_V6_OK: "0",
  });
  assert.equal(out.status, 0);
  assert.equal(out.hosts, "");
  assert.match(out.stderr, /not a missing mount/i);
  assert.match(out.stderr, /405/);
});

test("IPv4-mapped address is not treated as an AAAA blackhole", () => {
  const out = run(
    {
      LEGACY_NET_V4_IP: "104.18.18.80",
      LEGACY_NET_V4_OK: "1",
      LEGACY_NET_V6_IP: "::ffff:104.18.18.80",
      LEGACY_NET_V6_OK: "0",
    },
    "127.0.0.1 localhost\n",
  );
  assert.equal(out.status, 0);
  assert.equal(out.hosts, "127.0.0.1 localhost\n");
  assert.match(out.stderr, /IPv4-mapped/);
});

test("working v4 and v6 leaves hosts unchanged", () => {
  const out = run(
    {
      LEGACY_NET_V4_IP: "104.18.19.80",
      LEGACY_NET_V4_OK: "1",
      LEGACY_NET_V6_IP: "2606:4700::6812:1350",
      LEGACY_NET_V6_OK: "1",
    },
    "127.0.0.1 localhost\n",
  );
  assert.equal(out.hosts, "127.0.0.1 localhost\n");
  assert.match(out.stderr, /no \/etc\/hosts pin/);
});
