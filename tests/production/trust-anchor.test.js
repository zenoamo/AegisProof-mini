// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { BASELINE_REL, ML_DSA_ALGORITHM, ML_DSA_CONTEXT, PROJECT_ROOT } from "../../src/constants.js";
import { generateKeyPair, signDigest, toHex } from "../../src/authenticity/mldsa.js";
import { checkIntegrity } from "../../src/integrity/check.js";
import { trustAnchorDigest } from "../../src/integrity/hash.js";
import { readRegularFile } from "../../src/integrity/safe-read.js";
import { verify } from "../../src/verifier/verify.js";
import { validEnvelope, withTempInstall } from "../helpers.js";

function signedTrust(secretKey, publicKey, digest) {
  return {
    publicKey: {
      algorithm: ML_DSA_ALGORITHM,
      context: ML_DSA_CONTEXT,
      publicKey: toHex(publicKey),
    },
    signature: {
      algorithm: ML_DSA_ALGORITHM,
      context: ML_DSA_CONTEXT,
      digest: toHex(digest),
      signature: toHex(signDigest(secretKey, digest)),
    },
  };
}

describe("production trust anchor", { concurrency: false }, () => {
  test("development verify still accepts a valid proof without a signature", async () => {
    const { envelope } = await validEnvelope();
    assert.equal(await verify(envelope), true);
  });

  test("production verify fails closed without an external signature", async () => {
    const { envelope } = await validEnvelope();
    assert.equal(await verify(envelope, PROJECT_ROOT, { mode: "production" }), false);
  });

  test("production verify accepts a signature over manifest and baseline", async () => {
    const { envelope } = await validEnvelope();
    const integrity = await checkIntegrity();
    const baseline = readRegularFile(path.join(PROJECT_ROOT, BASELINE_REL));
    const { secretKey, publicKey } = generateKeyPair();
    const digest = trustAnchorDigest(integrity.manifestBytes, baseline.bytes);
    const trust = signedTrust(secretKey, publicKey, digest);
    assert.equal(await verify(envelope, PROJECT_ROOT, { mode: "production", trust }), true);
  });

  test("rewriting manifest and baseline together still fails the trusted signature", async () => {
    const { envelope } = await validEnvelope();
    await withTempInstall(async (dir) => {
      fs.copyFileSync(path.join(PROJECT_ROOT, BASELINE_REL), path.join(dir, BASELINE_REL));
      const integrity = await checkIntegrity(dir);
      const baseline = readRegularFile(path.join(dir, BASELINE_REL));
      const { secretKey, publicKey } = generateKeyPair();
      const digest = trustAnchorDigest(integrity.manifestBytes, baseline.bytes);
      const trust = signedTrust(secretKey, publicKey, digest);

      const manifestPath = path.join(dir, "artifacts", "manifest.json");
      const rewritten = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      rewritten.ceremony = { ...rewritten.ceremony, note: "replaced" };
      fs.writeFileSync(manifestPath, `${JSON.stringify(rewritten, null, 2)}\n`);
      const { sha256Bytes } = await import("../../src/integrity/hash.js");
      fs.writeFileSync(
        path.join(dir, "artifacts", "manifest.sha256"),
        `${sha256Bytes(fs.readFileSync(manifestPath))}\n`,
      );
      const baselineJson = JSON.parse(fs.readFileSync(path.join(dir, BASELINE_REL), "utf8"));
      baselineJson.manifestSha256 = sha256Bytes(fs.readFileSync(manifestPath));
      fs.writeFileSync(path.join(dir, BASELINE_REL), `${JSON.stringify(baselineJson, null, 2)}\n`);

      assert.equal(await verify(envelope, dir, { mode: "development" }), true);
      assert.equal(await verify(envelope, dir, { mode: "production", trust }), false);
    });
  });

  test("verifyAuthenticated still works when AEGISPROOF_MODE is production", async () => {
    const { verifyAuthenticated } = await import("../../src/authenticated-verify.js");
    const { envelope } = await validEnvelope();
    const integrity = await checkIntegrity();
    const baseline = readRegularFile(path.join(PROJECT_ROOT, BASELINE_REL));
    const { secretKey, publicKey } = generateKeyPair();
    const digest = trustAnchorDigest(integrity.manifestBytes, baseline.bytes);
    const trust = signedTrust(secretKey, publicKey, digest);
    const previous = process.env.AEGISPROOF_MODE;
    process.env.AEGISPROOF_MODE = "production";
    try {
      assert.equal(await verify(envelope), false);
      assert.equal(await verifyAuthenticated(envelope, trust), true);
    } finally {
      if (previous === undefined) delete process.env.AEGISPROOF_MODE;
      else process.env.AEGISPROOF_MODE = previous;
    }
  });
});
