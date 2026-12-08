import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { toolJson, tempHome, withStdioServer } from "./helpers.js";

const REAL = process.env.GROK_REAL_BIN || "/tmp/grok-bin/grok";

test("real grok models reports a usable auth error when logged out", async (t) => {
  if (!existsSync(REAL)) {
    t.skip(`real grok binary not found at ${REAL}`);
    return;
  }
  const home = tempHome();
  await withStdioServer(
    {
      GROK_BINARY: REAL,
      HOME: home,
    },
    async (client) => {
      const result = await client.callTool({ name: "grok_models", arguments: {} });
      const body = toolJson(result);
      const text = `${body.text ?? ""}\n${body.stderr ?? ""}`;
      assert.deepEqual(body.argv, ["models"]);
      assert.match(text, /authenticated|model|error|login/i);
      if (/not authenticated/i.test(String(body.text ?? ""))) {
        assert.equal(result.isError, true);
        assert.equal(body.unauthenticated, true);
      }
    },
  );
});
