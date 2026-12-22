// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { PROJECT_ROOT } from "../../src/constants.js";

test("security observability static scan succeeds on the committed tree", () => {
  const result = spawnSync(process.execPath, [path.join(PROJECT_ROOT, "scripts", "security-observability.js"), "static"], {
    cwd: PROJECT_ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("security observability rejects an unknown command", () => {
  const result = spawnSync(process.execPath, [path.join(PROJECT_ROOT, "scripts", "security-observability.js"), "not-a-command"], {
    cwd: PROJECT_ROOT,
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
});
