// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { ARTIFACTS, BN254_SCALAR_FIELD, PROJECT_ROOT } from "../../src/constants.js";
import { poseidonCommitment } from "../../src/commitment.js";
import { commitmentImages, frozenReuseIdentity, verifyStatement } from "../../src/foundation.js";
import { checkIntegrity } from "../../src/integrity/check.js";
import { parseJsonStrict } from "../../src/json.js";
import { prove } from "../../src/prover/prove.js";
import { readEnvelope, verify, verifyGroth16 } from "../../src/verifier/verify.js";
import { verifyAuthenticated } from "../../src/authenticated-verify.js";
import { generateKeyPair, signDigest, toHex } from "../../src/authenticity/mldsa.js";
import { trustAnchorDigest } from "../../src/integrity/hash.js";
import { readRegularFile } from "../../src/integrity/safe-read.js";
import { BASELINE_REL } from "../../src/constants.js";
import { ML_DSA_ALGORITHM, ML_DSA_CONTEXT } from "../../src/constants.js";
import { prove as proveFrozen } from "../../frozencore/src/prove.js";
import { SAMPLE_PARTS } from "../../frozencore/src/sample.js";
import { statementFromParts as mini020Statement } from "../../experimental/mini-0.2.0/src/statement.js";
import { validEnvelope, withTempInstall } from "../helpers.js";
import { ensureCircom } from "../../scripts/ensure-circom.js";

function runCli(args, cwd = PROJECT_ROOT) {
  return spawnSync(process.execPath, [path.join(PROJECT_ROOT, "src", "cli", "index.js"), ...args], {
    cwd,
    encoding: "utf8",
  });
}

describe("audit fixes", { concurrency: false }, () => {
  test("poseidonCommitment rejects values at or above the scalar field", async () => {
    await assert.rejects(() => poseidonCommitment(BN254_SCALAR_FIELD), TypeError);
    await assert.rejects(() => poseidonCommitment(5n + BN254_SCALAR_FIELD), TypeError);
    await assert.rejects(() => commitmentImages(5n + BN254_SCALAR_FIELD), TypeError);
    const left = await poseidonCommitment(5n);
    assert.equal(typeof left, "string");
  });

  test("proof coordinates must be canonical field strings of exact length", async () => {
    const { envelope } = await validEnvelope();
    const vkey = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, ARTIFACTS["verification_key.json"]), "utf8"));

    const leadingZero = structuredClone(envelope);
    leadingZero.proof.pi_a[0] = `0${leadingZero.proof.pi_a[0]}`;
    assert.equal(readEnvelope(leadingZero), null);
    assert.equal(await verify(leadingZero), false);

    const numeric = structuredClone(envelope);
    numeric.proof.pi_a[0] = 1;
    assert.equal(readEnvelope(numeric), null);

    const shortG2 = structuredClone(envelope);
    shortG2.proof.pi_b[0] = [shortG2.proof.pi_b[0][0]];
    assert.equal(readEnvelope(shortG2), null);

    const extra = structuredClone(envelope);
    extra.proof.pi_a.push("1");
    assert.equal(readEnvelope(extra), null);
    assert.equal(await verifyGroth16(vkey, envelope.publicSignals, extra.proof), false);
  });

  test("prototype-polluting JSON keys are rejected", () => {
    assert.throws(() => parseJsonStrict('{"__proto__": {"admin": true}}'), SyntaxError);
    assert.throws(() => parseJsonStrict('{"constructor": {"prototype": {}}}'), SyntaxError);
    const polluted = JSON.parse('{"version":"aegisproof-mini-0.1.0"}');
    Object.defineProperty(polluted, "__proto__", { value: { admin: true }, enumerable: true });
    assert.equal(readEnvelope(polluted), null);
  });

  test("integrity rejects a verification key replaced by a symlink", async () => {
    await withTempInstall(async (dir) => {
      const target = path.join(dir, ARTIFACTS["verification_key.json"]);
      const link = path.join(dir, "vk-link.json");
      fs.copyFileSync(target, link);
      fs.rmSync(target);
      let created = true;
      try {
        fs.symlinkSync(link, target);
      } catch (error) {
        created = false;
        if (error.code !== "EPERM") throw error;
      }
      if (!created) return;
      await assert.rejects(() => checkIntegrity(dir));
    });
  });

  test("commit refuses --secret on the process command line", () => {
    const rejected = runCli(["commit", "--secret", "42"]);
    assert.equal(rejected.status, 4);
    assert.match(rejected.stderr, /--secret-file/);
    const dir = mkdtempSync(path.join(tmpdir(), "aegisproof-mini-secret-"));
    try {
      const secretFile = path.join(dir, "secret.txt");
      fs.writeFileSync(secretFile, "42\n");
      const accepted = runCli(["commit", "--secret-file", secretFile]);
      assert.equal(accepted.status, 0, accepted.stderr);
      const commitment = accepted.stdout.trim();
      assert.match(commitment, /^[1-9][0-9]*$/);
      assert.notEqual(commitment, "42");
      assert.equal(accepted.stderr.includes("42"), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("verifyAuthenticated fails closed without a valid manifest signature", async () => {
    const { envelope } = await validEnvelope();
    assert.equal(await verify(envelope), true);
    assert.equal(await verifyAuthenticated(envelope), false);

    const integrity = await checkIntegrity();
    const { secretKey, publicKey } = generateKeyPair();
    const baseline = readRegularFile(path.join(PROJECT_ROOT, BASELINE_REL));
    const digest = trustAnchorDigest(integrity.manifestBytes, baseline.bytes);
    const signature = signDigest(secretKey, digest);
    const authenticity = {
      publicKey: {
        algorithm: ML_DSA_ALGORITHM,
        context: ML_DSA_CONTEXT,
        publicKey: toHex(publicKey),
      },
      signature: {
        algorithm: ML_DSA_ALGORITHM,
        context: ML_DSA_CONTEXT,
        digest: toHex(digest),
        signature: toHex(signature),
      },
    };
    assert.equal(await verifyAuthenticated(envelope, authenticity), true);

    const artifactOnly = structuredClone(authenticity);
    artifactOnly.signature.digest = "00".repeat(32);
    assert.equal(await verifyAuthenticated(envelope, artifactOnly), false);
  });

  test("manifest digest changes when ceremony metadata changes", async () => {
    const integrity = await checkIntegrity();
    const baseline = readRegularFile(path.join(PROJECT_ROOT, BASELINE_REL));
    const original = trustAnchorDigest(integrity.manifestBytes, baseline.bytes);
    const rewritten = Buffer.from(integrity.manifestBytes.toString("utf8").replace(
      '"production": false',
      '"production": false, "note": "rewritten"',
    ));
    assert.notEqual(
      Buffer.from(trustAnchorDigest(rewritten, baseline.bytes)).toString("hex"),
      Buffer.from(original).toString("hex"),
    );
  });

  test("circuit source hash is pinned and a source edit fails integrity", async () => {
    await withTempInstall(async (dir) => {
      await checkIntegrity(dir);
      fs.appendFileSync(path.join(dir, "circuit", "main.circom"), "\n// tamper\n");
      await assert.rejects(() => checkIntegrity(dir));
    });
  });

  test("FrozenCore statement verification requires guest proof and trusted roots", { timeout: 180000 }, async () => {
    const statement = await proveFrozen(SAMPLE_PARTS);
    assert.equal(await verifyStatement(statement), false);
    const first = frozenReuseIdentity(statement);
    const secondParts = { ...SAMPLE_PARTS, executionId: "43", outputSecret: "9" };
    const secondStatement = await statementFromPartsSafe(secondParts);
    assert.equal(typeof first, "string");
    assert.equal(first, secondStatement);
  });

  test("mini 0.2.0 commit refuses --secret on the process command line", () => {
    const rejected = spawnSync(process.execPath, [
      path.join(PROJECT_ROOT, "experimental", "mini-0.2.0", "src", "cli", "index.js"),
      "commit",
      "--secret",
      "42",
    ], { encoding: "utf8" });
    assert.equal(rejected.status, 4);
    assert.match(rejected.stderr, /--secret-file/);
  });

  test("learning demos delete witness files after proving", () => {
    for (const name of ["learn-v2.mjs", "learn-v3.mjs", "learn-mpc.mjs"]) {
      const source = fs.readFileSync(path.join(PROJECT_ROOT, "experimental/zero-knowledge-learning", name), "utf8");
      assert.match(source, /rmSync\(wtnsPath/);
    }
  });

  test("mini 0.2.0 rejects policyId and epoch outside the documented range", async () => {
    await assert.rejects(() => mini020Statement({
      secret: 5n,
      context: 9n,
      policyId: 1n << 128n,
      epoch: 1n,
    }));
    await assert.rejects(() => mini020Statement({
      secret: 5n,
      context: 9n,
      policyId: 1n,
      epoch: 1n << 64n,
    }));
  });

  test("learning circuits now constrain features, quotients, packing base, and thresholds", () => {
    const v1 = fs.readFileSync(path.join(PROJECT_ROOT, "experimental/zero-knowledge-learning/circuit.circom"), "utf8");
    const v2 = fs.readFileSync(path.join(PROJECT_ROOT, "experimental/zero-knowledge-learning/circuit-v2.circom"), "utf8");
    const v3 = fs.readFileSync(path.join(PROJECT_ROOT, "experimental/zero-knowledge-learning/circuit-v3.circom"), "utf8");
    const mpc = fs.readFileSync(path.join(PROJECT_ROOT, "experimental/zero-knowledge-learning/circuit-mpc.circom"), "utf8");
    for (const source of [v1, v2, v3, mpc]) {
      assert.match(source, /template FeatureRange/);
      assert.match(source, /LessEqThan/);
    }
    assert.match(v2, /quotientRange/);
    assert.match(v2, /Signed32/);
    assert.match(v2, /mult \*= 9/);
    assert.match(v3, /trainThresholdUpper/);
    assert.match(v3, /testThresholdUpper/);
    assert.match(mpc, /thresholdUpper/);
    assert.match(mpc, /mult \*= 9/);
    const packA = pack([-4, 1, 0, 0, 0, 0, 0, 0], 1, 8);
    const packB = pack([4, 0, 0, 0, 0, 0, 0, 0], 1, 8);
    assert.notEqual(packA, packB);
  });

  test("compiled learning circuits reject the previous unconstrained witnesses", { timeout: 180000 }, async () => {
    const circom = await ensureCircom();
    const dir = mkdtempSync(path.join(tmpdir(), "aegisproof-mini-learn-"));
    try {
      compileCircuit(circom, "circuit.circom", dir);
      compileCircuit(circom, "circuit-mpc.circom", dir);
      const snarkjs = await import("snarkjs");
      const v1Wasm = path.join(dir, "circuit_js", "circuit.wasm");
      await assert.rejects(() => snarkjs.wtns.calculate({
        x: [["9", "1"], ["3", "2"], ["-2", "-1"], ["-1", "-3"]],
        y: ["1", "1", "-1", "-1"],
        wAfter: ["0", "1"],
        dataSalt: "1",
        modelSalt: "2",
        dataCommitment: "3",
        modelCommitment: "4",
      }, v1Wasm, path.join(dir, "v1.wtns")));

      const mpcWasm = path.join(dir, "circuit-mpc_js", "circuit-mpc.wasm");
      const wrapped = (BN254_SCALAR_FIELD - 1n).toString();
      await assert.rejects(() => snarkjs.wtns.calculate({
        x: Array.from({ length: 8 }, () => ["0", "0", "0", "0"]),
        y: Array.from({ length: 8 }, () => "1"),
        w: ["0", "0", "0", "0"],
        absMargin: Array.from({ length: 8 }, () => "1"),
        correctBit: Array.from({ length: 8 }, () => "0"),
        salt: "1",
        dataCommitment: "2",
        modelCommitment: "3",
        threshold: wrapped,
      }, mpcWasm, path.join(dir, "mpc.wtns")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      try {
        const curve = await (await import("snarkjs")).curves.getCurveFromName("bn128");
        await curve.terminate();
      } catch {
        // snarkjs workers are also force-exited by the test runner.
      }
    }
  });
});

function pack(x, y, D) {
  let p = 0n;
  let mult = 1n;
  for (let j = 0; j < D; j++) {
    p += BigInt(x[j] + 4) * mult;
    mult *= 9n;
  }
  return (2n * p + BigInt(y + 1) * mult).toString();
}

function compileCircuit(circom, name, dir) {
  const result = spawnSync(circom, [
    path.join(PROJECT_ROOT, "experimental/zero-knowledge-learning", name),
    "--r1cs",
    "--wasm",
    "-l",
    path.join(PROJECT_ROOT, "node_modules", "circomlib", "circuits"),
    "-o",
    dir,
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

async function statementFromPartsSafe(parts) {
  const { statementFromParts } = await import("../../frozencore/src/statement.js");
  const statement = await statementFromParts(parts);
  return [
    statement.values.subjectCommitment.toString(),
    statement.values.contextHash.toString(),
    statement.values.policyId.toString(),
    statement.values.policyVersion.toString(),
    statement.values.epoch.toString(),
    statement.values.domainSeparator.toString(),
  ].join(":");
}
