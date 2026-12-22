// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PROJECT_ROOT } from "../../src/constants.js";
import { writeFileExclusiveAtomic } from "../../src/integrity/safe-write.js";

function run(args, cwd = PROJECT_ROOT) {
  return spawnSync(process.execPath, [path.join(PROJECT_ROOT, "src", "cli", "index.js"), ...args], {
    cwd,
    encoding: "utf8",
  });
}

test("prove --output cannot overwrite repository sources", () => {
  const readme = path.join(PROJECT_ROOT, "README.md");
  const before = fs.readFileSync(readme);
  const dir = mkdtempSync(path.join(tmpdir(), "aegisproof-mini-out-"));
  try {
    const inputPath = path.join(dir, "input.json");
    fs.writeFileSync(inputPath, `${JSON.stringify({ secret: "1", commitment: "1" })}\n`);
    const result = run(["prove", "--input", inputPath, "--output", readme]);
    assert.equal(result.status, 4);
    assert.deepEqual(fs.readFileSync(readme), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prove sources do not replace the process console", async () => {
  const files = [
    "src/prover/prove.js",
    "experimental/mini-0.2.0/src/prover/prove.js",
    "frozencore/src/prove.js",
    "frozencore/src/guest-prove.js",
  ];
  for (const rel of files) {
    const source = fs.readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
    assert.equal(source.includes("console.log ="), false, rel);
    assert.equal(source.includes("console.error ="), false, rel);
  }
});

test("production prove fails closed without an external signature", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "aegisproof-mini-prod-"));
  try {
    const inputPath = path.join(dir, "input.json");
    const outputPath = path.join(dir, "proof.json");
    fs.writeFileSync(inputPath, `${JSON.stringify({ secret: "1", commitment: "1" })}\n`);
    const result = run(["prove", "--input", inputPath, "--output", outputPath, "--production"]);
    assert.equal(result.status, 4);
    assert.equal(fs.existsSync(outputPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sign refuses a secret-key path inside the repository", () => {
  const target = path.join(PROJECT_ROOT, "dev-inside.mldsa.sk");
  const dir = mkdtempSync(path.join(tmpdir(), "aegisproof-mini-sk-"));
  try {
    const result = run([
      "sign",
      "--public-key-out",
      path.join(dir, "public.json"),
      "--signature-out",
      path.join(dir, "signature.json"),
      "--secret-key-out",
      target,
    ]);
    assert.equal(result.status, 4);
    assert.equal(fs.existsSync(target), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    fs.rmSync(target, { force: true });
  }
});

test("safe output creation never overwrites an existing file or follows a symlink", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "aegisproof-mini-safe-write-"));
  try {
    const existing = path.join(dir, "existing.json");
    fs.writeFileSync(existing, "keep");
    assert.throws(() => writeFileExclusiveAtomic(existing, "replace"), { code: "EEXIST" });
    assert.equal(fs.readFileSync(existing, "utf8"), "keep");

    const target = path.join(dir, "target.json");
    const link = path.join(dir, "link.json");
    fs.writeFileSync(target, "target");
    fs.symlinkSync(target, link);
    assert.throws(() => writeFileExclusiveAtomic(link, "through-link"));
    assert.equal(fs.readFileSync(target, "utf8"), "target");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
